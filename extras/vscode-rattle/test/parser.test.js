// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Unit tests for src/outputParser.js and src/bazel.js. Fixtures and their origins: test/fixtures/SOURCES.txt.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseOutput, utf16Range } = require('../src/outputParser');
const { ruleNames, locate, buildCommand, resolvePrinted } = require('../src/bazel');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

test('indices.stderr: every error, its place, underline and count', () => {
  const { reports, count } = parseOutput(fixture('indices.stderr'));
  assert.equal(count, 9);
  assert.equal(reports.length, 9);
  const first = reports[0];
  assert.equal(first.message, 'this has no size, so it has to be borrowed');
  assert.deepEqual(
    { path: first.place.path, line: first.place.line, column: first.place.column, length: first.place.length },
    { path: 'indices.rt', line: 26, column: 15, length: 6 },
  );
  assert.equal(first.place.lineText, '    let all = *bytes;');
  assert.equal(reports[2].message, "`&[u8]` can't lend this kind of reference");
  assert.equal(reports[2].place.length, 15);
  for (const report of reports) {
    assert.deepEqual(report.goals, []);
    assert.deepEqual(report.details, []);
  }
});

test('syntax.stderr: one-digit and two-digit margins', () => {
  const { reports, count } = parseOutput(fixture('syntax.stderr'));
  assert.equal(count, 2);
  assert.deepEqual(
    reports.map((r) => [r.message, r.place.line, r.place.column, r.place.length]),
    [
      ['expected `:`', 6, 18, 2],
      ['this brace is never closed', 10, 15, 1],
    ],
  );
});

test('bodies.stderr: notes with their own place', () => {
  const { reports, count } = parseOutput(fixture('bodies.stderr'));
  assert.equal(count, 6);
  const borrowed = reports.find((r) => r.message === "a borrowed value doesn't live long enough");
  assert.ok(borrowed);
  assert.equal(borrowed.place.line, 23);
  assert.equal(borrowed.notes.length, 1);
  assert.equal(borrowed.notes[0].message, 'the borrow is');
  assert.deepEqual(
    [borrowed.notes[0].place.path, borrowed.notes[0].place.line, borrowed.notes[0].place.column, borrowed.notes[0].place.length],
    ['bodies.rt', 22, 5, 6],
  );
  // The note's excerpt doesn't overwrite the error's own line.
  assert.equal(borrowed.place.lineText, '}');
  const lost = reports.find((r) => r.message.startsWith("a value that can't be dropped is lost here"));
  assert.equal(lost.notes[0].message, 'the value is');
  assert.equal(lost.notes[0].place.column, 14);
});

test('unimported.stderr: "note: you may mean" has no place', () => {
  const { reports, count } = parseOutput(fixture('unimported.stderr'));
  assert.equal(count, 4);
  assert.equal(reports[0].notes.length, 1);
  assert.equal(reports[0].notes[0].message, 'you may mean `crate::shapes::Circle`');
  assert.equal(reports[0].notes[0].place, undefined);
  assert.equal(reports[1].notes.length, 0);
  assert.equal(reports[3].notes[0].message, 'you may mean `std::cmp::Ordering` or `std::sync::atomic::Ordering`');
});

test('unanswered.txt: goals, their lines, the facts above them and the text to paste', () => {
  const { reports, count, passed } = parseOutput(fixture('unanswered.txt'));
  assert.equal(count, 1);
  assert.equal(passed, undefined);
  assert.equal(reports.length, 1, 'Bazel INFO lines are not reports');
  const [report] = reports;
  assert.equal(report.functionName, 'f');
  assert.equal(report.place.path, 'tests/prover/app/src/main.rt');
  assert.equal(report.place.line, 1);
  assert.deepEqual(
    report.goals.map((g) => [g.name, g.line, g.claim]),
    [
      ['returns-then-a-eq0', 1, '⟦a < result⟧ where a = args.a, result = 1'],
      ['returns', 2, '⟦a < result⟧ where a = args.a, result = args.a + 1'],
    ],
  );
  assert.deepEqual(report.goals[0].known, [
    'args : { a : ℕ; }',
    'ranges : { a : args.a < (2 ^ 8); }',
    'if-a-eq0 : { is : args.a ≡ 0; }',
  ]);
  assert.deepEqual(report.goals[1].known, [
    '-- no longer known: if-a-eq0',
    'sum : { result : ℕ; is : sum.result ≡ args.a + 1; range : sum.result < (2 ^ 8); }',
  ]);
  assert.equal(
    report.suggestion,
    'pub f-returns-then-a-eq0 {𝓁} : needs.f-returns-then-a-eq0-goal {𝓁}\nf-returns-then-a-eq0 known = ..',
  );
});

test('tactic.txt: hints, a goal with no line, an AnTT error, a placeless error and Bazel', () => {
  const { reports, count } = parseOutput(fixture('tactic.txt'));
  assert.equal(count, 3);
  assert.equal(reports.length, 4);

  const [goals, antt, placeless, bazel] = reports;
  assert.equal(goals.functionName, 'f');
  assert.equal(goals.message, "`f` has goals that its tactic doesn't prove");
  assert.equal(goals.place.line, 12);
  assert.deepEqual(goals.goals.map((g) => [g.name, g.line]), [
    ['overflow_add-result', 12],
    ['returns', undefined],
  ]);
  assert.deepEqual(goals.goals[0].hints, ['grind_qf: the goal does not follow from what it read', 'a = 200, half = 101']);
  assert.deepEqual(goals.goals[1].hints, []);
  assert.equal(goals.goals[1].claim, '⟦result ≡ twin.interpret expr.now⟧');
  assert.match(goals.suggestion, /^pub f-overflow_add-result \{𝓁\}/);

  assert.equal(antt.message, 'expected type ℕ, but this has type ℤ');
  assert.equal(antt.place.path, 'tests/prover/app/proofs/Lib.antt');
  assert.deepEqual([antt.place.line, antt.place.column, antt.place.length], [5, 16, 10]);
  // 𝓁 is one character but two UTF-16 units, so VS Code's column is one further on.
  assert.deepEqual(utf16Range(antt.place.lineText, antt.place.column, antt.place.length), { start: 16, end: 26 });

  assert.equal(placeless.message, 'the program calls no foreign function, so it takes no `--image`');
  assert.equal(placeless.place, undefined);

  assert.equal(bazel.source, 'bazel');
  assert.equal(bazel.place.path, '/home/me/rattle/tests/prover/app/BUILD.bazel');
  assert.equal(bazel.place.line, 3);
});

test('passes.txt: a passing trial', () => {
  const { reports, count, passed } = parseOutput(fixture('passes.txt'));
  assert.equal(passed, 'app');
  assert.equal(count, undefined);
  assert.deepEqual(reports, []);
});

test('ANSI colors and CRLF line ends are ignored', () => {
  const text = '\u001b[31merror\u001b[0m: expected `:`\r\n --> a.rt:6:18\r\n  |\r\n6 | struct Point { x u8 }\r\n  |                  ^^\r\n\r\nfound 1 error';
  const { reports, count } = parseOutput(text);
  assert.equal(count, 1);
  assert.equal(reports[0].place.column, 18);
  assert.equal(reports[0].place.length, 2);
});

test('utf16Range without the line falls back to the printed column', () => {
  assert.deepEqual(utf16Range(undefined, 5, 3), { start: 4, end: 7 });
  assert.deepEqual(utf16Range('ab', 1, 0), { start: 0, end: 1 });
});

test('ruleNames prefers rattle rules, and skips load()', () => {
  const text = [
    'load("@rattle//bazel:rules.bzl", "rattle_library")',
    'genrule(name = "gen", srcs = [], outs = ["x"], cmd = "")',
    'rattle_library(',
    '    name = "sift",',
    '    deps = ["@rattle//library/std"],',
    ')',
    'rattle_test(name = "sift_test", crate = ":sift")',
  ].join('\n');
  assert.deepEqual(ruleNames(text), [
    { rule: 'rattle_library', name: 'sift' },
    { rule: 'rattle_test', name: 'sift_test' },
    { rule: 'genrule', name: 'gen' },
  ]);
});

test('locate and buildCommand on the repository itself', () => {
  const repo = path.resolve(__dirname, '..', '..', '..', 'rattle');
  const file = path.join(repo, 'tests', 'programs', 'vec', 'app', 'src', 'main.rt');
  const found = locate(file);
  assert.equal(found.workspaceRoot, repo);
  assert.equal(found.package, 'tests/programs/vec/app');
  assert.equal(found.crate, 'app');
  assert.equal(buildCommand('bazel run //${package}:${crate}.dev', found), 'bazel run //tests/programs/vec/app:app.dev');
  assert.equal(
    buildCommand('bazel run //${package}:${crate}.dev', { ...found, only: 'push' }),
    'bazel run //tests/programs/vec/app:app.dev -- --only push',
  );
  assert.equal(
    buildCommand('ssh box "cd rattle && bazel run //${package}:${crate}.dev -- --only ${only}"', { ...found, only: "it's" }),
    `ssh box "cd rattle && bazel run //tests/programs/vec/app:app.dev -- --only 'it'\\''s'"`,
  );
  const proofs = path.join(repo, 'tests', 'programs', 'vec', 'app', 'proofs', 'Invariants.antt');
  assert.equal(locate(proofs).package, 'tests/programs/vec/app');
  assert.equal(locate(file, { crate: 'other' }).crate, 'other');
});

test('resolvePrinted finds what the compiler printed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rattle-ext-'));
  try {
    fs.mkdirSync(path.join(dir, 'pkg', 'src'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pkg', 'proofs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pkg', 'src', 'lib.rt'), '');
    fs.writeFileSync(path.join(dir, 'pkg', 'proofs', 'Lib.antt'), '');
    const bases = { workspaceRoot: dir, packageDir: path.join(dir, 'pkg') };
    assert.equal(resolvePrinted('pkg/src/lib.rt', bases), path.join(dir, 'pkg', 'src', 'lib.rt'));
    assert.equal(resolvePrinted('../myrepo+/pkg/src/lib.rt', bases), path.join(dir, 'pkg', 'src', 'lib.rt'));
    assert.equal(resolvePrinted('lib.rt', bases), path.join(dir, 'pkg', 'src', 'lib.rt'));
    assert.equal(resolvePrinted('Lib.antt', bases), path.join(dir, 'pkg', 'proofs', 'Lib.antt'));
    assert.equal(resolvePrinted('missing.rt', bases), undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a join prints its ways deeper, and they stay with the facts of the next goal', () => {
  // Shapes from proof-terms/src/terms/text/known.rt (`entry_text`, `lines_of_ways`, `pattern`) and the
  // fragments that rattle/tests/prover/printing.sh:43-44 checks: "| inl way", "| inr (inl way)", "| inr (inr way)",
  // "as in the way before, through if-a".
  const text = [
    "error: `f` has goals that proofs/ doesn't answer",
    ' --> main.rt:1:1',
    '  |',
    '1 | fn f(a: bool, b: bool, c: bool) -> u8 ensures { result ≡ 2 } { if a && b && c { 0 } else { 1 } }',
    '  | ^',
    '      if-a : { result : ℕ; branch :',
    '      | inl way',
    '          is : args.a ≡ true',
    '      | inr (inl way)',
    '          -- as in the way before, through if-a',
    '          is : args.b ≡ false',
    '      | inr (inr way)',
    '          is : args.c ≡ false',
    '      }',
    '    goal returns, line 1 : ⟦result ≡ 2⟧ where result = if-a.result',
    '',
    'found 1 error',
  ].join('\n');
  const [report] = parseOutput(text).reports;
  assert.equal(report.goals.length, 1);
  assert.deepEqual(report.goals[0].hints, []);
  assert.deepEqual(report.goals[0].known, [
    'if-a : { result : ℕ; branch :',
    '| inl way',
    '    is : args.a ≡ true',
    '| inr (inl way)',
    '    -- as in the way before, through if-a',
    '    is : args.b ≡ false',
    '| inr (inr way)',
    '    is : args.c ≡ false',
    '}',
  ]);
});
