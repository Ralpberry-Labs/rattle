// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/*
 * Two kinds of samples:
 * - Real compiler output: the expected stderr files of rattle/tests/errors (render.rt's format, the same as
 *   every error of a .dev run).
 * - Goal reports: no file in the repository holds a whole one, so test/fixtures/dev-*.txt are written by
 *   hand from the format strings that the parser cites (proof-terms/src/terms/text.rt, text/known.rt,
 *   prover/src/generated/{answers,skeletons,tactics}.rt, cli/rattle/src/sources.rt `diagnostic`), and use
 *   the very strings that rattle/tests/prover/printing.sh and refusals.sh assert on.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { parseOutput, summarize } from "../src/output.js";
import { FIXTURES, RATTLE } from "./helpers.js";

async function stderrFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await stderrFiles(p)));
    else if (e.name.endsWith(".stderr")) out.push(p);
  }
  return out;
}

test("rattle/tests/errors/bodies.stderr: six errors, places and notes", async () => {
  const text = await fs.readFile(path.join(RATTLE, "tests/errors/bodies.stderr"), "utf8");
  const p = parseOutput(text);
  assert.equal(p.foundErrors, 6);
  assert.equal(p.errors.length, 6);
  assert.deepEqual(p.errors[0].location, { file: "bodies.rt", line: 7, column: 11 });
  assert.equal(p.errors[0].message, "comparisons can't be chained");
  assert.deepEqual(p.errors[1].location, { file: "bodies.rt", line: 11, column: 5 });
  assert.deepEqual(p.errors[3].notes, ["the borrow is at bodies.rt:22:5"]);
  assert.equal(p.errors[3].kind, "other");
});

test("every expected stderr under rattle/tests/errors parses to its own count", async () => {
  const files = await stderrFiles(path.join(RATTLE, "tests/errors"));
  assert.ok(files.length > 200, `only ${files.length} files`);
  let checked = 0;
  for (const f of files) {
    const text = await fs.readFile(f, "utf8");
    const headers = text.split("\n").filter((l) => l.startsWith("error: ")).length;
    const p = parseOutput(text);
    assert.equal(p.errors.length, headers, f);
    const found = /^found (\d+) errors?$/m.exec(text);
    if (found) assert.equal(p.foundErrors, Number(found[1]), f);
    for (const e of p.errors) {
      const arrow = /^\s*--> (.+):(\d+):(\d+)$/m.exec(e.raw);
      if (arrow) assert.deepEqual(e.location, { file: arrow[1], line: Number(arrow[2]), column: Number(arrow[3]) }, f);
    }
    checked++;
  }
  assert.equal(checked, files.length);
});

test("a goal report: facts, ways, dropped facts, hints and the answer to paste", async () => {
  const p = parseOutput(await fs.readFile(path.join(FIXTURES, "dev-goals.txt"), "utf8"));
  assert.equal(p.foundErrors, 2);
  assert.equal(p.errors.length, 2);
  assert.equal(p.bazelSucceeded, true);
  const e = p.errors[0];
  assert.equal(e.kind, "unproved-goals");
  assert.equal(e.function, "find");
  assert.deepEqual(e.location, { file: "sift/src/lib.rt", line: 24, column: 1 });
  assert.deepEqual(e.goals.map((g) => [g.name, g.location?.line]), [
    ["returns-in-Some-clause-hit", 31],
    ["loop-i-preserved", 33],
    ["returns-clause-miss", 35],
  ]);
  const [hit, preserved, miss] = e.goals;
  assert.deepEqual(hit.facts.map((f) => f.name), ["args", "ranges", "loop-i", "loop-i-test", "element-items", "if-items-i-eq-key"]);
  assert.equal(
    hit.facts[5].text,
    "if-items-i-eq-key : { branch :\n| inl way\n    is : element-items.value ≡ args.key\n| way\n    is : element-items.value ≢ args.key\n}",
  );
  assert.deepEqual(preserved.facts.map((f) => f.name), ["args", "ranges", "loop-i", "loop-i-test", "if-items-i-eq-key", "i-2"]);
  assert.equal(miss.hints[0], 'a `usize` may have 32 bits here, unless the crate has #![targets("x86_64-linux")]');
  assert.equal(hit.answerName, "find-returns-in-Some-clause-hit");
  assert.equal(hit.answerType, "needs.find-returns-in-Some-clause-hit-goal");
  assert.equal(hit.location?.file, "sift/src/lib.rt");
  assert.ok(hit.paste);
  assert.equal(hit.paste!.target, "proofs/");
  assert.equal(
    hit.paste!.text.split("\n")[3],
    "pub find-returns-in-Some-clause-hit {𝓁} : find-returns-in-Some-clause-hit-goal {𝓁}",
  );
  assert.equal(hit.paste!.text.split("\n").at(-1), "find-returns-in-Some-clause-hit known = grind_qf");
  assert.ok(e.notes.includes("if a goal is false, fix the code, its contract or an invariant"));
  assert.equal(p.errors[1].message, "expected `u8`, found `bool`");
  assert.equal(p.goals.length, 3);
  assert.match(summarize(p), /goal returns-clause-miss \(line 35\)/);
});

/** What printing.sh's paste_as does: `sed -n "/$1.*like this:/,/ = /s/^      //p"`. */
function pasteAs(words: string, text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let on = false;
  for (const l of lines) {
    if (!on && new RegExp(`${words}.*like this:`).test(l)) on = true;
    else if (!on) continue;
    if (l.startsWith("      ")) out.push(l.slice(6));
    else if (on && !new RegExp(`${words}.*like this:`).test(l)) out.push(l);
    if (/ = /.test(l)) break;
  }
  return out.join("\n");
}

test("givens, given records and both pastes, as printing.sh reads them", async () => {
  const text = await fs.readFile(path.join(FIXTURES, "dev-givens.txt"), "utf8");
  const p = parseOutput(text);
  const e = p.errors[0];
  assert.equal(e.kind, "unanswered-goals");
  assert.deepEqual(e.givens, [{ name: "loop-a", text: "loop-a : (now : f-at-loop-a) → Type 𝓁" }]);
  // printing.sh: "f-loop-a-measure generics is { args : { a : ℕ; }; it : generics.T.Value; a : ℕ; }"
  assert.ok(e.notes.includes("f-loop-a-measure generics is { args : { a : ℕ; }; it : generics.T.Value; a : ℕ; }"));
  assert.deepEqual(e.pastes.map((x) => x.target), ["proofs/Invariants.antt", "proofs/Lib.antt", "proofs/"]);
  // Our paste starts with what the test suite's sed takes.
  assert.ok(e.pastes[0].text.startsWith(pasteAs("give those", text)), e.pastes[0].text);
  assert.equal(e.pastes[1].text, "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic");
  assert.equal(e.goals[0].paste, e.pastes[2]);
  assert.equal(e.goals[0].answerName, "f-loop-a-smaller");
});

test("a passing trial, and a failed bazel build", async () => {
  const pass = parseOutput(await fs.readFile(path.join(FIXTURES, "dev-pass.txt"), "utf8"));
  assert.equal(pass.errors.length, 0);
  assert.equal(pass.trialPassed, "vec passes its trial, given --only push. Only a build checks the rest, and gives a verdict.");

  const fail = parseOutput(await fs.readFile(path.join(FIXTURES, "build-fail.txt"), "utf8"));
  assert.equal(fail.bazelSucceeded, false);
  assert.equal(fail.errors.length, 1);
  assert.equal(fail.errors[0].goals[0].name, "loop-x-init");
  assert.deepEqual(fail.errors[0].goals[0].facts.map((f) => f.name), ["kept-initial"]);
  assert.equal(fail.bazelErrors.length, 2);
  assert.deepEqual(fail.bazelErrors[0].location, { file: "/work/rattle/sift/BUILD.bazel", line: 3, column: 16 });
});

test("names that refusals.sh asserts on parse as goals", () => {
  const text = [
    "error: `f` has goals that its tactic doesn't prove",
    " --> main.rt:1:1",
    "  |",
    "1 | fn f(a: u8) -> u8 { let half = a / 2 + 1; half + a }",
    "  | ^",
    "    goal overflow_add-result, line 1 : half.result + args.a < (2 ^ 8)",
    "    goal next!overflow_add-result : a + 1 < (2 ^ 8)",
    "",
    "found 1 error",
  ].join("\n");
  const p = parseOutput("\x1b[31m" + text + "\x1b[0m");
  assert.deepEqual(p.goals.map((g) => g.name), ["overflow_add-result", "next!overflow_add-result"]);
  assert.equal(p.goals[1].location, undefined);
});
