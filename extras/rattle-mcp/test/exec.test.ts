// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { bazelArgs, findRepo, normalizeTarget, run, splitWords, withPrefix } from "../src/exec.js";
import { parseOutput } from "../src/output.js";
import { FIXTURES, REPO } from "./helpers.js";

const env = { RATTLE_WORKSPACE: "/w/rattle" };

test("labels", () => {
  assert.equal(normalizeTarget("//sift:sift"), "//sift:sift");
  assert.equal(normalizeTarget("sift"), "//sift:sift");
  assert.equal(normalizeTarget("tests/programs/vec/vec/"), "//tests/programs/vec/vec:vec");
  assert.equal(normalizeTarget("/w/rattle/examples/zlib/inflate", "/w/rattle"), "//examples/zlib/inflate:inflate");
  assert.throws(() => normalizeTarget("x; rm -rf /"));
});

test("dev and build commands", () => {
  assert.deepEqual(bazelArgs("dev", "//sift:sift", ["find"], env), ["bazel", "run", "--color=no", "--curses=no", "//sift:sift.dev", "--", "--only", "find"]);
  assert.deepEqual(bazelArgs("tests-dev", "sift", [], env), ["bazel", "run", "--color=no", "--curses=no", "//sift:sift.tests.dev"]);
  assert.deepEqual(bazelArgs("build", "sift", [], { ...env, RATTLE_BAZEL: "bazelisk --batch", RATTLE_BAZEL_FLAGS: "" }), [
    "bazelisk",
    "--batch",
    "build",
    "--keep_going",
    "//sift:sift",
  ]);
  assert.throws(() => bazelArgs("dev", "sift", ["a b"], env));
});

test("prefixes: ssh gets one string, docker gets sh -c", () => {
  const args = bazelArgs("dev", "sift", ["find"], env);
  const local = withPrefix(args, env);
  assert.deepEqual(local.argv, args);
  assert.equal(local.cwd, "/w/rattle");

  const ssh = withPrefix(args, { ...env, RATTLE_EXEC_PREFIX: "ssh -o BatchMode=yes linux", RATTLE_REMOTE_WORKSPACE: "/home/me/rattle dir/rattle" });
  assert.deepEqual(ssh.argv, [
    "ssh",
    "-o",
    "BatchMode=yes",
    "linux",
    "cd '/home/me/rattle dir/rattle' && bazel run --color=no --curses=no //sift:sift.dev -- --only find",
  ]);
  const docker = withPrefix(args, { ...env, RATTLE_EXEC_PREFIX: "docker exec -i rattle" });
  assert.deepEqual(docker.argv.slice(0, 6), ["docker", "exec", "-i", "rattle", "sh", "-c"]);
  assert.equal(docker.argv[6], "cd /w/rattle && bazel run --color=no --curses=no //sift:sift.dev -- --only find");
  assert.deepEqual(splitWords(`a "b c" 'd e' f\\ g`), ["a", "b c", "d e", "f g"]);
});

test("run: a stand-in bazel prints a fixture, through a prefix", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rattle-mcp-"));
  const fake = path.join(dir, "bazel");
  await fs.writeFile(fake, `#!/bin/sh\necho "args: $*" >&2\ncat "${path.join(FIXTURES, "dev-goals.txt")}"\nexit 1\n`, { mode: 0o755 });
  const e = { RATTLE_WORKSPACE: dir, RATTLE_BAZEL: fake, RATTLE_EXEC_PREFIX: "env" };
  const res = await run(withPrefix(bazelArgs("dev", "sift", ["find"], e), e), e);
  assert.equal(res.exitCode, 1);
  assert.match(res.output, /args: run --color=no --curses=no \/\/sift:sift.dev -- --only find/);
  assert.equal(parseOutput(res.output).goals.length, 3);
  await fs.rm(dir, { recursive: true });
});

test("findRepo", () => {
  assert.equal(findRepo({}, path.join(REPO, "rattle", "examples")), REPO);
});
