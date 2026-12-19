// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, declarationsIn, findIn, moduleOf } from "../src/lemmas.js";
import * as path from "node:path";
import { REPO } from "./helpers.js";

test("declarations", () => {
  const d = declarationsIn(
    "pub ruleset default_tactic = (auto, append-nil)\n  pub below-append : (limit : ℕ) (xs ys : List ℕ) →\n      below limit (xs ++ ys) ≡ below limit xs ++ below limit ys\n  below-append _ [] _ = refl\nabbrev pub below : ℕ → List ℕ → List ℕ\nfrom X use y\n",
    "f.antt",
  );
  assert.deepEqual(d.map((x) => [x.name, x.kind]), [["default_tactic", "ruleset"], ["below-append", "plain"], ["below", "abbrev"]]);
  assert.equal(d[1].statement, ": (limit : ℕ) (xs ys : List ℕ) → below limit (xs ++ ys) ≡ below limit xs ++ below limit ys");
});

test("module names", async () => {
  assert.equal(await moduleOf(path.join(REPO, "antt/lib/native/src/List.antt"), REPO), "native.List");
  assert.equal(await moduleOf(path.join(REPO, "rattle/library/core/specs/Lemmas/Auto.antt"), REPO), "Rattle.core.specs.Lemmas.Auto");
});

test("the names that skills/rattle/SKILL.md cites are found, with their modules", async () => {
  const index = await buildIndex(REPO);
  assert.ok(index.declarations.length > 10000, `${index.declarations.length}`);
  const one = (q: string) => findIn(index, q, { limit: 5 }).results[0];
  const assoc = findIn(index, "append_assoc", { limit: 20 }).results;
  assert.equal(assoc[0].name, "append_assoc");
  assert.ok(assoc.some((d) => d.name === "append_assoc" && d.module?.startsWith("std.List")), JSON.stringify(assoc));
  const at = one("at_set_same");
  assert.equal(at.module, "Rattle.core.specs.Lemmas.Unsafe.Elements");
  const len = findIn(index, "length-append", { limit: 3 }).results[0];
  assert.match(len.statement, /length \(s \+\+ t\) ≡ length s \+ length t/);
  assert.ok(findIn(index, "auto").results.some((d) => d.module === "Rattle.core.specs.Lemmas.Auto"));
  assert.ok(findIn(index, "≡ length s \\+ length t", { regex: true, inStatements: true }).total >= 1);
});
