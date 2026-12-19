// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { check, isCacheArtifact, plan, readHeader, scan, sha256, clean } from "../antt-cache-check.mjs";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "antt-cache-check.mjs");

/** A checked file's head as antt-formats writes it (head.rs `lines`, parts.rs `head_of`), then a binary body. */
function checked({ module, library, source, exports = ["sha256:o", "sha256:w"], imports = [], restsOn = [] }) {
  const lines = [
    "--@ antt-checked 41",
    "--@ kernel test-kernel",
    `--@ module ${module}`,
    `--@ library ${library}`,
    `--@ source ${source}`,
    "--@ content sha256:c",
    `--@ exports ${exports.join(" ")}`,
    "--@ shows 0",
    ...imports.map((i) => `--@ import ${i.module} ${i.tables.join(" ")}`),
    "--@ natives ",
    "--@ holes []",
    "--@ axioms []",
    `--@ rests-on ${JSON.stringify(restsOn)}`,
    "--@ notes []",
    "--@ head sha256:ff",
    "--@ digest sha256:ff",
    "--@ body 4",
  ];
  return Buffer.concat([Buffer.from(lines.join("\n") + "\n"), Buffer.from([0, 1, 2, 3])]);
}

function write(p, content, mtime) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  if (mtime) fs.utimesSync(p, mtime / 1000, mtime / 1000);
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "antt-cache-check-"));
  const old = Date.now() - 3600_000;
  const older = Date.now() - 7200_000;
  const src = {
    Lib: "pub mod A\npub mod B\n",
    A: "pub a : ⊤\na = tt\n",
    B: "pub b : ⊤\nb = tt\n",
  };
  write(path.join(root, "lib/antt-project.json"), JSON.stringify({ name: "demo", axioms: ["Prim.Axiom.lem"] }), older);
  write(path.join(root, "lib/src/Lib.antt"), src.Lib, older);
  write(path.join(root, "lib/src/A.antt"), src.A, older);
  write(path.join(root, "lib/src/B.antt"), src.B + "-- edited after the check\n", older);
  write(path.join(root, "rules/BUILD.bazel"), 'rattle_library(name = "shapes", axioms = ["Prim.Axiom.lem", "Prim.Axiom.ac"])\n', older);

  const step = path.join(root, "bazel-out/k8-fastbuild/bin/app/theorem");
  write(step, "the step's output", old);
  const stale = step + ".cache";
  write(path.join(stale, "demo.A.oantt"), checked({ module: "demo.A", library: "demo", source: sha256(src.A) }), old);
  write(path.join(stale, "demo.B.oantt"), checked({ module: "demo.B", library: "demo", source: sha256(src.B) }), old);
  write(path.join(stale, "demo.Gone.oantt"), checked({ module: "demo.Gone", library: "demo", source: sha256("x") }), old);
  write(path.join(stale, "records/demo.A.decls.oantt"), "--@ records\n", old);
  write(path.join(stale, "demo.A.oantt.tmp.4242.1f"), "half", old);
  write(path.join(stale, "README.txt"), "not antt's", old);

  const fresh = path.join(root, "bazel-out/k8-fastbuild/bin/app/fresh");
  write(fresh, "out", old);
  write(path.join(fresh + ".cache", "demo.A.oantt"), checked({ module: "demo.A", library: "demo", source: sha256(src.A) }), old);
  write(path.join(fresh + ".cache", "demo.oantt"), checked({ module: "demo", library: "demo", source: sha256(src.Lib) }), old);

  const orphan = path.join(root, "bazel-out/k8-fastbuild/bin/app/gone.cache");
  write(path.join(orphan, "demo.A.oantt"), checked({ module: "demo.A", library: "demo", source: sha256(src.A) }), old);

  const mixed = path.join(root, "checked");
  write(path.join(mixed, "demo.A.oantt"), checked({ module: "demo.A", library: "demo", source: sha256(src.A), exports: ["sha256:o1", "sha256:w1"] }), old);
  write(
    path.join(mixed, "demo.oantt"),
    checked({ module: "demo", library: "demo", source: sha256(src.Lib), imports: [{ module: "demo.A", tables: ["sha256:o2", "-"] }], restsOn: [["Prim.Axiom", "choice"]] }),
    old,
  );
  return { root, src, stale, fresh: fresh + ".cache", orphan, mixed };
}

const codes = (findings, folder) => findings.filter((f) => !folder || f.folder === folder).map((f) => `${f.code}:${f.file ? path.basename(f.file) : ""}`).sort();

test("artifact names", () => {
  assert.ok(isCacheArtifact("/x/demo.A.oantt"));
  assert.ok(isCacheArtifact("/x/records/demo.A.decls.oantt"));
  assert.ok(isCacheArtifact("/x/demo.A.oantt.tmp.12.ab"));
  assert.ok(isCacheArtifact("/x/carried/sum"));
  assert.ok(!isCacheArtifact("/x/A.antt"));
  assert.ok(!isCacheArtifact("/x/antt-project.json"));
  assert.ok(!isCacheArtifact("/x/sum"));
});

test("reads a head and stops at the body", () => {
  const { root, stale, src } = fixture();
  const h = readHeader(path.join(stale, "demo.A.oantt"));
  assert.equal(h.format, 41);
  assert.equal(h.module, "demo.A");
  assert.equal(h.library, "demo");
  assert.equal(h.source, sha256(src.A));
  fs.rmSync(root, { recursive: true });
});

test("finds stale, missing, mixed and orphaned files, and leaves the fresh folder alone", () => {
  const f = fixture();
  const scanned = scan([f.root]);
  assert.equal(scanned.projects.length, 1);
  assert.deepEqual(scanned.buildAxioms.map((b) => b.axioms), [["Prim.Axiom.ac", "Prim.Axiom.lem"]]);
  const { findings } = check(scanned, {});
  assert.deepEqual(codes(findings, f.stale), [
    "source-changed:demo.B.oantt",
    "source-missing:demo.Gone.oantt",
    "stale-temporary:demo.A.oantt.tmp.4242.1f",
  ]);
  assert.deepEqual(codes(findings, f.fresh), []);
  assert.deepEqual(codes(findings, f.orphan), ["orphan-step-cache:"]);
  assert.deepEqual(codes(findings, f.mixed), ["import-mismatch:demo.oantt", "unlisted-axiom:demo.oantt"]);

  const p = plan(scanned, findings);
  assert.ok(p.remove.every(isCacheArtifact));
  assert.ok(!p.remove.some((x) => x.startsWith(f.fresh)));
  assert.ok(p.remove.includes(path.join(f.stale, "records/demo.A.decls.oantt")));
  assert.ok(p.keep.includes(path.join(f.stale, "README.txt")));
  fs.rmSync(f.root, { recursive: true });
});

test("a changed list of allowed axioms makes every older checked file stale", () => {
  const f = fixture();
  const first = check(scan([f.root]), {});
  assert.equal(first.changes.length, 0);
  assert.ok(!codes(first.findings, f.fresh).length);
  // Allow another axiom, as a crate's Bazel file or the library's project file would.
  fs.writeFileSync(path.join(f.root, "lib/antt-project.json"), JSON.stringify({ name: "demo", axioms: ["Prim.Axiom.lem", "Prim.Axiom.ac"] }));
  const second = check(scan([f.root]), { state: first.state });
  // The project file is part of the library's tree too.
  assert.deepEqual(second.changes.map((c) => c.kind), ["axioms-changed", "library-changed"]);
  assert.deepEqual(codes(second.findings, f.fresh), [
    "axioms-changed:demo.A.oantt",
    "axioms-changed:demo.oantt",
    "library-changed:demo.A.oantt",
    "library-changed:demo.oantt",
    "older-than-project-file:demo.A.oantt",
    "older-than-project-file:demo.oantt",
  ]);
  // A third run still remembers it.
  const third = check(scan([f.root]), { state: second.state });
  assert.equal(third.changes.length, 0);
  assert.ok(codes(third.findings, f.fresh).includes("axioms-changed:demo.A.oantt"));
  fs.rmSync(f.root, { recursive: true });
});

test("a moved source counts as a change of the library", () => {
  const f = fixture();
  const first = check(scan([f.root]), {});
  fs.renameSync(path.join(f.root, "lib/src/A.antt"), path.join(f.root, "lib/src/A2.antt"));
  const second = check(scan([f.root]), { state: first.state });
  assert.deepEqual(second.changes.map((c) => c.kind), ["library-changed"]);
  assert.ok(codes(second.findings, f.fresh).includes("source-missing:demo.A.oantt"));
  fs.rmSync(f.root, { recursive: true });
});

test("the command: dry run by default, --clean removes only cache artifacts", () => {
  const f = fixture();
  const state = path.join(f.root, "state.json");
  const sources = ["lib/antt-project.json", "lib/src/Lib.antt", "lib/src/A.antt", "lib/src/B.antt", "rules/BUILD.bazel"];
  const dry = spawnSync(process.execPath, [CLI, f.root, "--state", state, "--json"], { encoding: "utf8" });
  assert.equal(dry.status, 1, dry.stderr);
  const report = JSON.parse(dry.stdout);
  assert.equal(report.firstRun, true);
  assert.ok(report.wouldRemove.length >= 7);
  assert.ok(fs.existsSync(path.join(f.stale, "demo.B.oantt")), "a dry run removes nothing");

  // Bazel leaves outputs read-only.
  fs.chmodSync(f.stale, 0o555);
  const wet = spawnSync(process.execPath, [CLI, f.root, "--state", state, "--clean"], { encoding: "utf8" });
  assert.equal(wet.status, 0, wet.stdout + wet.stderr);
  assert.match(wet.stdout, /removed \d+ cache files/);
  for (const s of sources) assert.ok(fs.existsSync(path.join(f.root, s)), s);
  assert.ok(fs.existsSync(path.join(f.stale, "README.txt")));
  assert.ok(!fs.existsSync(path.join(f.stale, "demo.A.oantt")));
  assert.ok(!fs.existsSync(path.join(f.stale, "records")));
  assert.ok(!fs.existsSync(f.orphan));
  assert.ok(fs.existsSync(path.join(f.fresh, "demo.A.oantt")));
  assert.ok(!fs.existsSync(path.join(f.mixed, "demo.oantt")));
  assert.ok(fs.existsSync(path.join(f.root, "bazel-out/k8-fastbuild/bin/app/theorem")), "a step's output stays");

  const after = spawnSync(process.execPath, [CLI, f.root, "--state", state], { encoding: "utf8" });
  assert.equal(after.status, 0, after.stdout);
  assert.match(after.stdout, /nothing stale found/);
  fs.rmSync(f.root, { recursive: true, force: true });
});

test("--help", () => {
  assert.match(execFileSync(process.execPath, [CLI, "--help"], { encoding: "utf8" }), /usage: antt-cache-check/);
});
