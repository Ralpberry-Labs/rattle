// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { countItems, listContracts, mask, scanSource } from "../src/contracts.js";
import { RATTLE } from "./helpers.js";

test("vec/vec: every method of Vec, with its named clauses", async () => {
  const c = await listContracts(path.join(RATTLE, "tests/programs/vec/vec"));
  assert.deepEqual(countItems(c), { files: 1, fns: 8, types: 1, clauses: 14, invariants: 0 });
  const fns = c.files[0].items.filter((i) => i.kind === "fn");
  assert.deepEqual(fns.map((f) => f.name), ["new", "len", "push", "pop", "at", "at_mut", "clone", "drop"]);
  const pop = fns.find((f) => f.name === "pop")!;
  assert.equal(pop.file, "src/lib.rt");
  assert.equal(pop.line, 57);
  assert.equal(pop.signature, "pub fn pop(&mut self) -> Option<T>");
  assert.deepEqual(pop.attributes, ["#[total]"]);
  assert.equal(pop.container, "impl<T> Vec<T>");
  assert.deepEqual(
    pop.clauses.map((c) => [c.kind, c.name, c.line, c.text]),
    [
      ["ensures", "if_empty", 58, "result ≡ None → (self.old ≡ []) × (self.new ≡ [])"],
      ["ensures", "otherwise_last", 59, "(last : T) → result ≡ Some last → self.old ≡ self.new ++ [ last ]"],
    ],
  );
  const at = fns.find((f) => f.name === "at")!;
  assert.deepEqual(at.clauses.map((c) => c.kind), ["requires", "ensures"]);
  assert.equal(at.clauses[0].text, "index < length self.now");
});

test("vec/app: methods in two impls, and the loop invariant from proofs/Invariants.antt", async () => {
  const c = await listContracts(path.join(RATTLE, "tests/programs/vec/app"));
  assert.deepEqual(countItems(c), { files: 1, fns: 4, types: 1, clauses: 4, invariants: 0 });
  const sum = c.files[0].items.find((i) => i.name === "sum")!;
  assert.equal(sum.container, "impl Node");
  assert.deepEqual(sum.clauses.map((x) => `${x.kind} ${x.text}`), ["requires specs.sum self.now < 256", "ensures result ≡ specs.sum self.now"]);
  const main = c.files[0].items.find((i) => i.name === "main")!;
  assert.equal(main.line, 55);
  assert.equal(main.clauses[0].text, "result ≡ 33");
  assert.equal(
    c.proofInvariants?.["impl-Node-sum"]?.["loop-index"],
    "λ now. now.total + sum_from now.index (children now.self.now) ≡ sum now.self.now",
  );
  assert.equal(c.proofInvariants?.["impl-Node-sum"]?.["loop-index-measure"], "λ now. length (children now.self) - now.index");
});

test("examples/zlib: all 54 files, every fn a line-based grep finds", async () => {
  const c = await listContracts(path.join(RATTLE, "examples/zlib"));
  // 317 is what `grep -E '^\s*(pub )?((const|unsafe) )*fn NAME'` counts over the same files.
  assert.deepEqual(countItems(c), { files: 54, fns: 317, types: 30, clauses: 649, invariants: 28 });

  const header = c.files.find((f) => f.file === "inflate/src/header.rt")!;
  const read = header.items.find((i) => i.name === "read_lengths")!;
  assert.equal(read.line, 49);
  assert.equal(read.signature, "fn read_lengths( input: &[u8], mut bits: Bits, table: &Table, total: usize, lengths: &mut [u8; ROOM], ) -> Option<Bits>");
  assert.deepEqual(read.clauses.map((x) => `${x.kind} ${x.name ?? ""}`), [
    "requires reads",
    "requires table",
    "requires symbols",
    "requires few",
    "requires zeros",
    "ensures ",
  ]);
  assert.equal(read.doc, "Each run writes eight lengths. A longer one is of zeros, which are there already.");
  const runs = header.items.find((i) => i.name === "runs")!;
  assert.deepEqual(runs.attributes, ["#[inline(always)]"]);

  const target = c.files.find((f) => f.file === "common/src/target.rt")!;
  const t = target.items.find((i) => i.kind === "struct" && i.name === "Target")!;
  assert.deepEqual(t.invariants, [
    { name: "inside", text: "used ≤ length room.old", line: 14 },
    { name: "full", text: "0 < length over → used ≡ length room.old", line: 15 },
  ]);
  const model = target.items.filter((i) => i.kind === "ghost").map((i) => i.name);
  assert.deepEqual(model, ["Value", "Target", "any"]);
  assert.deepEqual(
    target.items.filter((i) => i.kind === "fn").map((i) => i.name),
    ["new", "len", "extend", "truncate", "finish"],
  );
});

test("clause forms of rattle/docs/REFERENCE.md and the skill's example", () => {
  const src = `#![targets("x86_64-linux")]

ghost { from native.List use get_elem? as item_at };

/// Finds the key.
#[total]
pub fn find(items: &[u32], key: u32) -> Option<usize>
    ensures hit { (i : ℕ) → result ≡ Some i → item_at items.now i ≡ Some key }
    ensures miss { result ≡ None → (i : ℕ) → item_at items.now i ≢ Some key }
{
    let s = "a } brace in a string"; // and } in a comment
    let c = '}';
    None
}

fn h<level m, level n>() where n >= { m + 1 } {}

fn f<level m, T>(it: &T, a: &u8) -> u8 ghost most: { ℕ } { *a / 2 + 1 }

#[unconfined]
fn g(x: u8) always io { io.log ≡ io.log } requires* { specs.bytes_at x 1 } total_if { ⊤ } panics_only_if { ⊥ } {}

pub trait Score {
    ghost value: { Self → ℕ };
    fn score(&self) -> u8
        ensures { result ≡ value self.now };
}

enum Step { Up { by: u8, ghost rises: { 0 < by } }, Down { by: u8, ghost gentle: { by < 3 } } }

fn outer() {
    fn inner(x: u8) -> u8 requires { x < 9 } { x + 1 }
    inner(1);
}
`;
  const f = scanSource(src, "lib.rt");
  assert.deepEqual(f.crateAttributes, ['#![targets("x86_64-linux")]']);
  assert.deepEqual(f.ghostImports, ["from native.List use get_elem? as item_at"]);
  const by = (n: string) => f.items.find((i) => i.name === n)!;
  assert.equal(by("find").doc, "Finds the key.");
  assert.deepEqual(by("find").clauses.map((c) => c.name), ["hit", "miss"]);
  assert.equal(by("h").clauses.length, 0);
  assert.equal(by("h").signature, "fn h<level m, level n>() where n >= { m + 1 }");
  assert.deepEqual(by("f").clauses.map((c) => [c.kind, c.name, c.text]), [["ghost", "most", "ℕ"]]);
  assert.deepEqual(by("g").clauses.map((c) => [c.kind, c.modifier]), [
    ["always", "io"],
    ["requires", "*"],
    ["total_if", undefined],
    ["panics_only_if", undefined],
  ]);
  assert.equal(by("score").hasBody, false);
  assert.equal(by("score").container, "pub trait Score");
  assert.deepEqual(by("Step").invariants!.map((i) => i.name), ["Up.rises", "Down.gentle"]);
  assert.equal(by("inner").container, "fn outer");
  assert.equal(by("inner").clauses[0].text, "x < 9");
});

test("mask keeps offsets and newlines, and lifetimes", () => {
  const s = "fn a<'a>(x: &'a u8) { \"}\" } // }\n'}'";
  const m = mask(s);
  assert.equal(m.length, s.length);
  assert.ok(m.includes("<'a>"));
  assert.ok(!m.slice(20).includes("}\"") && m.split("\n").length === 2);
});

test("the whole of library/core scans", async () => {
  const c = await listContracts(path.join(RATTLE, "library/core"));
  const n = countItems(c);
  assert.ok(n.files > 400, `files ${n.files}`);
  assert.ok(n.fns > 4000, `fns ${n.fns}`);
  const swap = c.files.find((f) => f.file === "src/slice.rt" || f.file.startsWith("src/slice"))!;
  assert.ok(swap);
});
