// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Parses what `bazel run //PKG:NAME.dev` and `bazel build` print.
 *
 * The format is read off the compiler's sources (paths under rattle/):
 * - compiler/cli/src/render.rt: `error: MESSAGE`, then ` --> PATH:LINE:COL`, a `|` excerpt with `^`,
 *   `note: WORDS at PATH:LINE:COL`, a blank line after each error, and last `found N error(s)`.
 * - compiler/cli/rattle/src/sources.rt (`diagnostic`): a message's first line is the header, and each
 *   further line comes after the excerpt, indented by four spaces. The goal errors are
 *   "`F` has goals that its tactic doesn't prove" and "`F` has goals that proofs/ doesn't answer".
 * - compiler/proving/proof-terms/src/terms/text.rt: `given NAME : TYPE`, `  -- NAME is RECORD`,
 *   `goal NAME, line N : CLAIM` and the goal's hints as `  -- ...` lines under it.
 * - compiler/proving/proof-terms/src/terms/text/known.rt: the facts above a goal, `  NAME : TYPE`, a join's
 *   ways as `  | inl way` with deeper entries and a closing `  }`, and `  -- no longer known: A, B`.
 * - compiler/proving/prover/src/generated/{answers,skeletons,tactics}.rt: the text to paste, after a line that
 *   ends in `like this:` (or `put this line in proofs/Lib.antt:`), indented by two more spaces.
 * - bazel/dev.bzl: a passing trial prints `NAME passes its trial[, given ARGS]. Only a build checks the rest, and gives a verdict.`
 *   or `NAME has no tests to prove.`
 */

export interface Location {
  file: string;
  line: number;
  column?: number;
}

export interface Fact {
  name: string;
  /** `NAME : TYPE`, with a join's ways on further lines. */
  text: string;
}

export interface Paste {
  /** The line that introduces it, such as `answer each goal in proofs/, like this:` */
  heading: string;
  /** proofs/Invariants.antt, proofs/Lib.antt or proofs/ (any file there). */
  target?: string;
  /** The text to paste, with the compiler's indentation removed. */
  text: string;
}

export interface Goal {
  /** As printed, such as `returns-clause-miss` or `overflow_add-result`. */
  name: string;
  function?: string;
  /** The name of its answer, `F-GOAL`, and the type it has, `needs.F-GOAL-goal`. */
  answerName?: string;
  answerType?: string;
  location?: Location;
  claim: string;
  /** Every fact printed above the goal in its error and not dropped since (`known.NAME`). */
  facts: Fact[];
  hints: string[];
  paste?: Paste;
}

export interface RattleError {
  message: string;
  kind: "unproved-goals" | "unanswered-goals" | "unsupported" | "compiler-bug" | "other";
  function?: string;
  location?: Location;
  notes: string[];
  givens: Fact[];
  goals: Goal[];
  pastes: Paste[];
  /** The whole block as printed. */
  raw: string;
}

export interface BazelError {
  text: string;
  location?: Location;
}

export interface ParsedOutput {
  errors: RattleError[];
  goals: Goal[];
  /** From `found N errors`; a run may print fewer than it found (MAX_PRINTED_ERRORS). */
  foundErrors?: number;
  /** The dev script's own last line, when the trial passed. */
  trialPassed?: string;
  bazelErrors: BazelError[];
  bazelSucceeded?: boolean;
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "").replace(/\r(?!\n)/g, "\n").replace(/\r\n/g, "\n");
}

const BAZEL_LINE = /^(INFO|WARNING|DEBUG|Loading|Analyzing|Computing|Target |Use --sandbox_debug|  bazel-|Starting local Bazel|Extracting Bazel|\(\d\d:\d\d:\d\d\)|\[\d[\d,]* \/ [\d,]+\])/;

export function parseOutput(raw: string): ParsedOutput {
  const text = stripAnsi(raw);
  const lines = text.split("\n");
  const result: ParsedOutput = { errors: [], goals: [], bazelErrors: [] };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("error: ")) {
      const start = i;
      i++;
      while (
        i < lines.length &&
        !lines[i].startsWith("error: ") &&
        !/^found \d+ errors?$/.test(lines[i]) &&
        !lines[i].startsWith("ERROR: ") &&
        !BAZEL_LINE.test(lines[i]) &&
        !(lines[i] === "" && (lines[i + 1] ?? "") !== "" && !/^\s/.test(lines[i + 1]) && !lines[i + 1].startsWith("note:"))
      )
        i++;
      result.errors.push(parseError(lines.slice(start, i)));
      continue;
    }
    const found = /^found (\d+) errors?$/.exec(line);
    if (found) result.foundErrors = Number(found[1]);
    else if (/ passes its trial.*Only a build checks the rest/.test(line) || / has no tests to prove\.$/.test(line))
      result.trialPassed = line.trim();
    else if (line.startsWith("ERROR: ")) {
      if (/^ERROR: Build did NOT complete successfully/.test(line)) result.bazelSucceeded = false;
      const loc = /^ERROR: (\/[^:]+|[^\s:]+):(\d+):(\d+): /.exec(line);
      result.bazelErrors.push({
        text: line.slice(7),
        ...(loc ? { location: { file: loc[1], line: Number(loc[2]), column: Number(loc[3]) } } : {}),
      });
    } else if (/^INFO: Build completed successfully/.test(line)) result.bazelSucceeded = true;
    else if (/^ERROR: Build did NOT complete successfully|^FAILED: Build did NOT complete/.test(line))
      result.bazelSucceeded = false;
    i++;
  }
  for (const e of result.errors) result.goals.push(...e.goals);
  return result;
}

function parseError(block: string[]): RattleError {
  const message = block[0].slice("error: ".length);
  const error: RattleError = {
    message,
    kind: "other",
    notes: [],
    givens: [],
    goals: [],
    pastes: [],
    raw: block.join("\n").replace(/\s+$/, ""),
  };
  const fnName = /^`([^`]+)` has goals that/.exec(message);
  if (fnName) {
    error.function = fnName[1];
    error.kind = message.includes("its tactic doesn't prove") ? "unproved-goals" : "unanswered-goals";
  } else if (message.startsWith("no proof can be generated yet")) error.kind = "unsupported";
  else if (message.startsWith("compiler bug:")) error.kind = "compiler-bug";

  // The excerpt: ` --> PATH:LINE:COL`, then lines of `|`.
  const body: string[] = [];
  let k = 1;
  let sawExcerpt = false;
  let inExcerpt = false;
  for (; k < block.length; k++) {
    const l = block[k];
    const arrow = /^\s*--> (.+):(\d+):(\d+)\s*$/.exec(l);
    if (arrow && !error.location) {
      error.location = { file: arrow[1], line: Number(arrow[2]), column: Number(arrow[3]) };
      sawExcerpt = true;
      inExcerpt = true;
      continue;
    }
    // An excerpt's lines follow its arrow or note: `  |`, `12 | text`, `   | ^^^`.
    if (inExcerpt && /^ *\d* \|( |$)/.test(l)) continue;
    inExcerpt = false;
    const note = /^note: (.*)$/.exec(l);
    if (note) {
      error.notes.push(note[1]);
      inExcerpt = true;
      continue;
    }
    if (l === "" && k === block.length - 1) continue;
    body.push(l);
  }
  // With a place, each further line of the message is indented by four. Without one, it is not.
  const lines = body.map((l) => (sawExcerpt && l.startsWith("    ") ? l.slice(4) : l));
  readGoalText(lines, error);
  return error;
}

function pasteTarget(heading: string): string | undefined {
  const m = /in (proofs\/[A-Za-z_/]*\.antt|proofs\/)/.exec(heading);
  return m?.[1];
}

function readGoalText(lines: string[], error: RattleError) {
  const facts = new Map<string, Fact>();
  let lastKind: "none" | "fact" | "goal" | "hint" | "paste" | "note" = "none";
  let lastFact: Fact | undefined;
  let goal: Goal | undefined;
  let paste: { heading: string; lines: string[] } | undefined;

  const finishPaste = () => {
    if (!paste) return;
    const p: Paste = {
      heading: paste.heading,
      ...(pasteTarget(paste.heading) ? { target: pasteTarget(paste.heading) } : {}),
      text: paste.lines.join("\n"),
    };
    error.pastes.push(p);
    paste = undefined;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (paste) {
      if (line.startsWith("  ")) {
        paste.lines.push(line.slice(2));
        continue;
      }
      if (line === "") {
        paste.lines.push("");
        continue;
      }
      finishPaste();
    }
    if (line === "") continue;
    if (/(like this:|put this line in proofs\/Lib\.antt:)$/.test(line)) {
      paste = { heading: line.replace(/^(or|otherwise) /, ""), lines: [] };
      lastKind = "paste";
      continue;
    }
    const given = /^given (\S+) : (.*)$/.exec(line);
    if (given) {
      error.givens.push({ name: given[1], text: `${given[1]} : ${given[2]}` });
      lastKind = "note";
      continue;
    }
    const g = /^goal (\S+?)(?:, line (\d+))? : (.*)$/.exec(line);
    if (g) {
      goal = {
        name: g[1],
        claim: g[3],
        facts: [...facts.values()].map((f) => ({ ...f })),
        hints: [],
      };
      if (error.function) {
        goal.function = error.function;
        goal.answerName = `${error.function}-${g[1]}`;
        goal.answerType = `needs.${error.function}-${g[1]}-goal`;
      }
      if (g[2]) {
        goal.location = { file: error.location?.file ?? "", line: Number(g[2]) };
      }
      error.goals.push(goal);
      lastKind = "goal";
      continue;
    }
    const lost = /^  -- no longer known: (.*)$/.exec(line);
    if (lost) {
      for (const name of lost[1].split(/,\s*/)) facts.delete(name.trim());
      lastKind = "note";
      continue;
    }
    const hint = /^  -- (.*)$/.exec(line);
    if (hint) {
      if (goal && (lastKind === "goal" || lastKind === "hint")) {
        goal.hints.push(hint[1]);
        lastKind = "hint";
      } else {
        error.notes.push(hint[1]);
        lastKind = "note";
      }
      continue;
    }
    // A join's ways and deeper entries continue the fact above.
    if (lastKind === "fact" && lastFact && (/^  [|}]/.test(line) || /^    /.test(line))) {
      lastFact.text += "\n" + line.slice(2);
      continue;
    }
    const fact = /^  ([^\s|}][^ ]*) : (.*)$/.exec(line);
    if (fact) {
      lastFact = { name: fact[1], text: `${fact[1]} : ${fact[2]}` };
      facts.set(fact[1], lastFact);
      lastKind = "fact";
      continue;
    }
    if (goal && lastKind === "goal" && /^  \S/.test(line)) {
      // A claim that the printer wrapped.
      goal.claim += " " + line.trim();
      continue;
    }
    error.notes.push(line.trim());
    lastKind = "note";
  }
  finishPaste();

  // Each goal's fact entries were copied when it was read; refresh those whose ways came later.
  for (const gl of error.goals)
    gl.facts = gl.facts.map((f) => facts.get(f.name) && facts.get(f.name)!.text.startsWith(f.text) ? { ...facts.get(f.name)! } : f);

  // The answer to paste names its goal: `pub F-GOAL {..} : ..`.
  for (const p of error.pastes) {
    for (const gl of error.goals) {
      if (gl.answerName && new RegExp(`(^|\\n)\\s*pub ${escapeRe(gl.answerName)} `).test(p.text)) gl.paste = p;
    }
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One short line per error and goal, for a model to read first. */
export function summarize(p: ParsedOutput): string {
  const out: string[] = [];
  if (p.trialPassed) out.push(`PASS (trial only): ${p.trialPassed}`);
  for (const e of p.errors) {
    const where = e.location ? `${e.location.file}:${e.location.line}` : "?";
    out.push(`error at ${where}: ${e.message}`);
    for (const g of e.goals)
      out.push(`  goal ${g.name}${g.location ? ` (line ${g.location.line})` : ""} : ${g.claim}${g.answerName ? `  [answer: pub ${g.answerName} {𝓁} : ${g.answerType} {𝓁}]` : ""}`);
  }
  if (p.foundErrors !== undefined) out.push(`found ${p.foundErrors} error(s)`);
  for (const b of p.bazelErrors) out.push(`bazel: ${b.text}`);
  return out.join("\n");
}
