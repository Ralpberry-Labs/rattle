// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

/**
 * Parses what `rattle` (and the Bazel run around it) prints into diagnostics and open goals.
 *
 * The formats come from the compiler's sources:
 *
 * - `rattle/compiler/cli/src/render.rt`: every error is `error: MESSAGE`, then an excerpt
 *   `  --> PATH:LINE:COLUMN`, ` |`, `LINE | TEXT`, ` | ^^^`. Notes are `note: WORDS at PATH:LINE:COLUMN`
 *   with their own excerpt, or `note: you may mean ...`. A report ends with `found N error(s)`.
 *   LINE and COLUMN start at 1, and COLUMN counts Unicode characters (`base/src/source.rt`).
 * - `rattle/compiler/cli/rattle/src/sources.rt` (`diagnostic`): the first line of a message goes above
 *   the excerpt, and each further line goes below it, indented by four spaces. This is how
 *   "`f` has goals that proofs/ doesn't answer" and "... that its tactic doesn't prove" carry their goals.
 * - `rattle/compiler/proving/proof-terms/src/terms/text/known.rt`: the facts, `NAME : TYPE`, each two spaces
 *   in, with deeper lines for the ways of a join; `  -- no longer known: ..` before the facts that a
 *   goal has gained since the one before. `terms/text.rt` `given_text`: `given NAME : TYPE` lines first.
 * - `rattle/compiler/proving/proof-terms/src/terms/text.rt`: each goal is
 *   `goal NAME, line N : CLAIM` (the `, line N` is left out when the statement has no place), followed
 *   by hint lines that start with `  -- `. The facts that a goal may use are printed above it.
 * - `rattle/compiler/proving/prover/src/generated/answers.rt`: after the goals come declarations to
 *   paste, under a line that ends in `like this:`.
 * - `rattle/bazel/dev.bzl`: a passing `NAME.dev` prints `NAME passes its trial...`.
 * - AnTT errors in specs/ and proofs/ use the same renderer, with the .antt file's path.
 * - Bazel's own `ERROR: PATH:LINE:COLUMN: MESSAGE` lines, for BUILD files.
 */

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const ERROR_HEAD = /^error: (.*)$/;
const ARROW = /^\s*--> (.+?):(\d+):(\d+)\s*$/;
const NOTE_AT = /^note: (.*?) at (.+?):(\d+):(\d+)\s*$/;
const NOTE = /^note: (.*)$/;
const EXCERPT_TEXT = /^\s*(\d+) \| ?(.*)$/;
const EXCERPT_BAR = /^\s*\|(?: (.*))?$/;
const FOUND = /^found (\d+) errors?\s*$/;
const PASSES = /^(\S+) passes its trial\b/;
const NO_TESTS = /^(\S+) has no tests to prove\.\s*$/;
const BAZEL_ERROR = /^ERROR: (\/[^:]+|[A-Za-z]:\\[^:]+):(\d+):(\d+): (.*)$/;
const BAZEL_LINE = /^(INFO|ERROR|WARNING|DEBUG|Loading|Analyzing|Target |Use --sandbox|Starting local|Executing tests|INFO:|Running command line|Computing main repo mapping)/;
const GOAL = /^goal (\S+?)(?:, line (\d+))? : (.*)$/;
const GOALS_OF = /^`([^`]+)` has goals that (proofs\/ doesn't answer|its tactic doesn't prove)/;

/** @typedef {{ path: string, line: number, column: number, length: number, lineText?: string }} Place */

/**
 * @typedef {Object} Goal
 * @property {string} name         The goal's name, as `returns` or `overflow_add-result`.
 * @property {number|undefined} line  Its line in the function's file, if the compiler printed one.
 * @property {string} claim        What has to be proved.
 * @property {string[]} hints      The `-- ...` lines under it.
 * @property {string[]} known      The facts printed above it, since the goal before.
 */

/**
 * @typedef {Object} Report
 * @property {'error'|'note'} severity
 * @property {string} message      The first line.
 * @property {string[]} details    The other lines of the message, without the excerpt.
 * @property {Place|undefined} place
 * @property {{ message: string, place: Place|undefined }[]} notes
 * @property {string|undefined} functionName  For a report of goals, the function's name.
 * @property {Goal[]} goals
 * @property {string|undefined} suggestion    The text to paste, under "like this:".
 * @property {'rattle'|'bazel'} source
 */

/**
 * @param {string} text
 * @returns {{ reports: Report[], count: number|undefined, passed: string|undefined }}
 */
function parseOutput(text) {
  const lines = text.replace(ANSI, '').split(/\r?\n/);
  /** @type {Report[]} */
  const reports = [];
  let count;
  let passed;
  /** @type {Report|undefined} */
  let current;
  /** @type {'head'|'excerpt'|'below'|'note'} */
  let state = 'head';
  /** @type {Place|undefined} */
  let excerptOf;

  const finish = () => {
    if (current) {
      finishGoals(current);
      trimEnd(current.details);
      reports.push(current);
    }
    current = undefined;
    excerptOf = undefined;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    let m;

    if ((m = ERROR_HEAD.exec(line))) {
      finish();
      current = newReport(m[1]);
      state = 'head';
      continue;
    }
    if ((m = FOUND.exec(line))) {
      finish();
      count = Number(m[1]);
      continue;
    }
    if ((m = PASSES.exec(line))) {
      finish();
      passed = m[1];
      continue;
    }
    if ((m = NO_TESTS.exec(line))) {
      finish();
      passed = m[1];
      continue;
    }
    if ((m = BAZEL_ERROR.exec(line))) {
      finish();
      const report = newReport(m[4]);
      report.source = 'bazel';
      report.place = { path: m[1], line: Number(m[2]), column: Number(m[3]), length: 0 };
      reports.push(report);
      continue;
    }
    if (BAZEL_LINE.test(line)) {
      finish();
      continue;
    }
    if (!current) {
      continue;
    }

    if ((m = ARROW.exec(line))) {
      if (!current.place) {
        current.place = place(m[1], m[2], m[3]);
        excerptOf = current.place;
      } else {
        excerptOf = place(m[1], m[2], m[3]);
      }
      state = 'excerpt';
      continue;
    }
    if ((m = NOTE_AT.exec(line))) {
      const where = place(m[2], m[3], m[4]);
      current.notes.push({ message: m[1], place: where });
      excerptOf = where;
      state = 'excerpt';
      continue;
    }
    if ((m = NOTE.exec(line))) {
      current.notes.push({ message: m[1], place: undefined });
      state = 'below';
      continue;
    }
    if (state === 'excerpt') {
      if ((m = EXCERPT_TEXT.exec(line))) {
        if (excerptOf && Number(m[1]) === excerptOf.line) {
          excerptOf.lineText = m[2];
        }
        continue;
      }
      if ((m = EXCERPT_BAR.exec(line))) {
        const carets = /\^+/.exec(m[1] || '');
        if (carets && excerptOf) {
          excerptOf.length = carets[0].length;
        }
        continue;
      }
      state = 'below';
    }
    if (state === 'head') {
      // A message without a place, or one whose lines come before its excerpt.
      current.details.push(line);
      continue;
    }
    // Below the excerpt: the lines that sources.rt indents by four spaces.
    current.details.push(line.startsWith('    ') ? line.slice(4) : line);
  }
  finish();
  return { reports, count, passed };
}

function newReport(message) {
  const goalsOf = GOALS_OF.exec(message);
  return {
    severity: 'error',
    message,
    details: [],
    place: undefined,
    notes: [],
    functionName: goalsOf ? goalsOf[1] : undefined,
    goals: [],
    suggestion: undefined,
    source: 'rattle',
  };
}

function place(path, line, column) {
  return { path, line: Number(line), column: Number(column), length: 0 };
}

function trimEnd(lines) {
  while (lines.length && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
}

/** Reads the goals, their facts and hints, and the text to paste, out of a report's details. */
function finishGoals(report) {
  let known = [];
  /** @type {Goal|undefined} */
  let last;
  let pasting;
  for (const line of report.details) {
    if (pasting !== undefined) {
      pasting.push(line);
      continue;
    }
    const m = GOAL.exec(line);
    if (m) {
      last = {
        name: m[1],
        line: m[2] === undefined ? undefined : Number(m[2]),
        claim: m[3],
        hints: [],
        known,
      };
      report.goals.push(last);
      known = [];
      continue;
    }
    if (/like this:\s*$/.test(line)) {
      pasting = [];
      continue;
    }
    // `  -- no longer known: ..` starts the next goal's facts (text/known.rt `changes_text`); any other
    // `  -- ..` right under a goal is its hint (terms/text.rt, generated/answers.rt `goals_left`).
    const hint = /^\s+--\s?(.*)$/.exec(line);
    if (hint && last && known.length === 0 && !hint[1].startsWith('no longer known:')) {
      last.hints.push(hint[1]);
      continue;
    }
    if (line.trim() !== '') {
      // Facts are printed one level in, two spaces for each (text/known.rt `entry_text`).
      known.push(line.replace(/^ {2}/, ''));
    }
  }
  if (pasting !== undefined) {
    trimEnd(pasting);
    report.suggestion = dedent(pasting).join('\n');
  }
}

function dedent(lines) {
  let least = Infinity;
  for (const line of lines) {
    if (line.trim() !== '') {
      least = Math.min(least, line.length - line.trimStart().length);
    }
  }
  if (!Number.isFinite(least)) {
    return lines;
  }
  return lines.map((line) => line.slice(least));
}

/**
 * Converts a column that counts Unicode characters (as the compiler's do) to one that counts UTF-16
 * units (as VS Code's do), both starting at 1. Without the line's text it can't, so it returns it unchanged.
 * @param {string|undefined} lineText
 * @param {number} column
 * @param {number} length  How many characters the underline covers.
 * @returns {{ start: number, end: number }}  0-based UTF-16 offsets.
 */
function utf16Range(lineText, column, length) {
  if (lineText === undefined) {
    return { start: Math.max(0, column - 1), end: Math.max(0, column - 1) + Math.max(1, length) };
  }
  const chars = Array.from(lineText);
  const before = chars.slice(0, Math.max(0, column - 1)).join('').length;
  const covered = chars.slice(Math.max(0, column - 1), Math.max(0, column - 1) + Math.max(1, length)).join('').length;
  return { start: before, end: before + Math.max(1, covered) };
}

module.exports = { parseOutput, utf16Range };
