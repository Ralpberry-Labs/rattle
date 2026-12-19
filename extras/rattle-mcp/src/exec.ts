// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Runs Bazel for a Rattle crate, here or through a prefix such as `ssh HOST` or `docker exec CONTAINER`.
 *
 * Environment:
 *   RATTLE_REPO              the repository root (holds rattle/ and antt/); found from the cwd if unset
 *   RATTLE_WORKSPACE         where Bazel runs (default: $RATTLE_REPO/rattle, which has MODULE.bazel)
 *   RATTLE_BAZEL             the Bazel command (default: bazel)
 *   RATTLE_BAZEL_FLAGS       extra flags after `run`/`build` (default: --color=no --curses=no)
 *   RATTLE_EXEC_PREFIX       a command to run Bazel through, such as `ssh linux-box` or `docker exec -i rattle`
 *   RATTLE_EXEC_STYLE        `ssh` (the prefix gets one shell string) or `argv` (the prefix gets `sh -c SCRIPT`);
 *                            default: ssh if the prefix's command is ssh, else argv
 *   RATTLE_REMOTE_WORKSPACE  the workspace's path where the prefix runs (default: RATTLE_WORKSPACE)
 *   RATTLE_TIMEOUT_MS        how long one run may take (default: 1800000, 30 minutes)
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as path from "node:path";

export type Env = Record<string, string | undefined>;

export function findRepo(env: Env = process.env, from: string = process.cwd()): string | undefined {
  if (env.RATTLE_REPO) return path.resolve(env.RATTLE_REPO);
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, "rattle", "MODULE.bazel")) && existsSync(path.join(dir, "antt"))) return dir;
    if (existsSync(path.join(dir, "MODULE.bazel")) && path.basename(dir) === "rattle" && existsSync(path.join(dir, "..", "antt")))
      return path.dirname(dir);
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

export function workspaceOf(env: Env = process.env): string {
  if (env.RATTLE_WORKSPACE) return path.resolve(env.RATTLE_WORKSPACE);
  const repo = findRepo(env);
  return repo ? path.join(repo, "rattle") : process.cwd();
}

/** Split a command line as a POSIX shell would for words and quotes (no expansions). */
export function splitWords(text: string): string[] {
  const words: string[] = [];
  let cur = "";
  let has = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) throw new Error(`unclosed ' in: ${text}`);
      cur += text.slice(i + 1, j);
      has = true;
      i = j + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\" && j + 1 < text.length) {
          cur += text[j + 1];
          j += 2;
        } else cur += text[j++];
      }
      if (j >= text.length) throw new Error(`unclosed " in: ${text}`);
      has = true;
      i = j + 1;
    } else if (c === "\\" && i + 1 < text.length) {
      cur += text[i + 1];
      has = true;
      i += 2;
    } else if (/\s/.test(c)) {
      if (has) words.push(cur);
      cur = "";
      has = false;
      i++;
    } else {
      cur += c;
      has = true;
      i++;
    }
  }
  if (has) words.push(cur);
  return words;
}

export function shellQuote(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** `//pkg:name`, `pkg:name`, `//pkg` or `pkg` (then name = its last part), or a folder path inside the workspace. */
export function normalizeTarget(target: string, workspace?: string): string {
  let t = target.trim();
  if (!t) throw new Error("empty target");
  if (t.startsWith("@")) return t;
  if (workspace && path.isAbsolute(t) && !t.startsWith("//")) {
    const rel = path.relative(workspace, t);
    if (rel.startsWith("..")) throw new Error(`${t} is not inside the workspace ${workspace}`);
    t = rel;
  }
  t = t.replace(/^\.\//, "").replace(/\/+$/, "");
  if (!t.startsWith("//")) t = "//" + t;
  if (!t.includes(":")) {
    const last = t.slice(2).split("/").pop() || "";
    t = `${t}:${last}`;
  }
  if (/[\s;&|`$]/.test(t)) throw new Error(`not a Bazel label: ${target}`);
  return t;
}

export interface Command {
  argv: string[];
  cwd: string;
  /** For a person to read. */
  display: string;
}

export function bazelArgs(kind: "dev" | "build" | "tests-dev", target: string, only: string[] = [], env: Env = process.env): string[] {
  const ws = workspaceOf(env);
  let label = normalizeTarget(target, ws);
  const bazel = splitWords(env.RATTLE_BAZEL || "bazel");
  const flags = splitWords(env.RATTLE_BAZEL_FLAGS ?? "--color=no --curses=no");
  if (kind === "build") return [...bazel, "build", ...flags, "--keep_going", label];
  if (kind === "dev" && !label.endsWith(".dev")) label += ".dev";
  if (kind === "tests-dev" && !label.endsWith(".tests.dev")) label = label.replace(/\.dev$/, "") + ".tests.dev";
  const rest = only.flatMap((p) => {
    if (/^\s*$/.test(p) || /\s/.test(p.trim())) throw new Error(`--only takes one prefix, not: ${p}`);
    return ["--only", p.trim()];
  });
  return [...bazel, "run", ...flags, label, ...(rest.length ? ["--", ...rest] : [])];
}

/** Puts a prefix such as `ssh host` in front, with a `cd` to the remote workspace. */
export function withPrefix(args: string[], env: Env = process.env): Command {
  const ws = workspaceOf(env);
  const prefixText = env.RATTLE_EXEC_PREFIX?.trim();
  if (!prefixText) return { argv: args, cwd: ws, display: `(cd ${shellQuote(ws)} && ${args.map(shellQuote).join(" ")})` };
  const prefix = splitWords(prefixText);
  const remote = env.RATTLE_REMOTE_WORKSPACE || ws;
  const script = `cd ${shellQuote(remote)} && ${args.map(shellQuote).join(" ")}`;
  const style = env.RATTLE_EXEC_STYLE || (path.basename(prefix[0]) === "ssh" ? "ssh" : "argv");
  const argv = style === "ssh" ? [...prefix, script] : [...prefix, "sh", "-c", script];
  return { argv, cwd: process.cwd(), display: argv.map(shellQuote).join(" ") };
}

export interface RunResult {
  command: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  /** Standard output and error, in the order they came. */
  output: string;
  truncated: boolean;
  seconds: number;
}

const MAX_OUTPUT = 16 * 1024 * 1024;

export function run(cmd: Command, env: Env = process.env): Promise<RunResult> {
  const timeout = Number(env.RATTLE_TIMEOUT_MS || 30 * 60 * 1000);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd.argv[0], cmd.argv.slice(1), {
      cwd: existsSync(cmd.cwd) ? cmd.cwd : process.cwd(),
      env: { ...process.env, ...env } as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const take = (b: Buffer) => {
      if (size + b.length > MAX_OUTPUT) {
        truncated = true;
        // Keep the head; the tail is where errors end, so keep a rolling last part too.
        chunks.push(b.subarray(0, Math.max(0, MAX_OUTPUT - size)));
        size = MAX_OUTPUT;
        return;
      }
      chunks.push(b);
      size += b.length;
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, timeout);
    const finish = (exitCode: number | null, signal: string | null, extra = "") => {
      clearTimeout(timer);
      resolve({
        command: cmd.display,
        exitCode,
        signal,
        timedOut,
        output: Buffer.concat(chunks).toString("utf8") + extra,
        truncated,
        seconds: Math.round((Date.now() - started) / 100) / 10,
      });
    };
    child.on("error", (e) => finish(null, null, `\n[rattle-mcp] could not start ${cmd.argv[0]}: ${e.message}\n`));
    child.on("close", (code, signal) => finish(code, signal));
  });
}
