#!/usr/bin/env node
// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { existsSync, promises as fs } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { countItems, listContracts, type ContractItem } from "./contracts.js";
import { bazelArgs, findRepo, run, withPrefix, type Env } from "./exec.js";
import { buildIndex, defaultRoots, findIn } from "./lemmas.js";
import { parseOutput, summarize, type ParsedOutput } from "./output.js";
import { explainContractText, proveLoopText } from "./prompts.js";

const VERSION = "0.1.0";

function resolvePath(p: string, env: Env): string {
  if (path.isAbsolute(p)) return p;
  const repo = findRepo(env);
  const candidates = [path.resolve(process.cwd(), p), ...(repo ? [path.join(repo, p), path.join(repo, "rattle", p)] : [])];
  return candidates.find((c) => existsSync(c)) ?? candidates[0];
}

function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function tail(text: string, chars: number): string {
  return text.length > chars ? "…" + text.slice(-chars) : text;
}

function resultOf(kind: string, res: Awaited<ReturnType<typeof run>>, parsed: ParsedOutput) {
  const passed = res.exitCode === 0 && parsed.errors.length === 0 && parsed.bazelErrors.length === 0;
  return {
    kind,
    passed,
    ...(kind === "check" ? { note: "a passing check is a trial only; call build for the verdict" } : {}),
    exitCode: res.exitCode,
    ...(res.signal ? { signal: res.signal } : {}),
    ...(res.timedOut ? { timedOut: true } : {}),
    seconds: res.seconds,
    command: res.command,
    summary: summarize(parsed),
    foundErrors: parsed.foundErrors,
    trialPassed: parsed.trialPassed,
    errors: parsed.errors.map(({ raw, ...rest }) => ({ ...rest, raw: tail(raw, 6000) })),
    bazelErrors: parsed.bazelErrors,
    // When nothing could be parsed, the end of the output is all there is to read.
    ...(!passed && parsed.errors.length === 0 ? { outputTail: tail(res.output, 8000) } : {}),
    ...(res.truncated ? { truncated: true } : {}),
  };
}

async function findItem(target: string, fn: string, env: Env): Promise<ContractItem[]> {
  const crate = await listContracts(resolvePath(target, env));
  const all = crate.files.flatMap((f) => f.items.filter((i) => i.kind === "fn"));
  const [container, name] = fn.includes("::") ? [fn.slice(0, fn.lastIndexOf("::")), fn.slice(fn.lastIndexOf("::") + 2)] : [undefined, fn];
  return all.filter((i) => i.name === name && (!container || (i.container ?? "").includes(container)));
}

async function specsText(target: string, env: Env): Promise<string | undefined> {
  let dir = resolvePath(target, env);
  try {
    if ((await fs.stat(dir)).isFile()) dir = path.dirname(dir);
  } catch {
    return undefined;
  }
  for (const d of [dir, path.dirname(dir)]) {
    try {
      const text = await fs.readFile(path.join(d, "specs", "Lib.antt"), "utf8");
      return text.length > 12000 ? text.slice(0, 12000) + "\n-- (cut)" : text;
    } catch {
      /* none */
    }
  }
  return undefined;
}

export function createServer(env: Env = process.env): McpServer {
  const server = new McpServer({ name: "rattle-mcp", version: VERSION });

  server.registerTool(
    "list_contracts",
    {
      description:
        "List each fn, struct, enum and ghost item in a Rattle crate folder or .rt file, with its signature, attributes (#[total] etc.), requires/ensures/total_if/panics_only_if/always/spec/ghost clauses, a type's ghost-field invariants, file:line, and the loop invariants of proofs/Invariants.antt. Relative paths are tried against the cwd, the repo and rattle/.",
      inputSchema: {
        path: z.string().describe("A crate folder (such as rattle/tests/programs/vec/vec) or a .rt file"),
        with_clauses_only: z.boolean().optional().describe("Leave out items that have no clause or invariant"),
      },
    },
    async ({ path: p, with_clauses_only }) => {
      try {
        const crate = await listContracts(resolvePath(p, env));
        if (with_clauses_only)
          for (const f of crate.files) f.items = f.items.filter((i) => i.clauses.length || i.invariants?.length);
        return json({ counts: countItems(crate), ...crate });
      } catch (e) {
        return failure(`list_contracts: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "check",
    {
      description:
        "Run `bazel run //PKG:NAME.dev [-- --only PREFIX]` (the fast trial of skills/rattle/SKILL.md's loop) and return its errors and open goals: each goal's name, location, the facts it may use (known.NAME), hints, the answer's name and type, and the text to paste. Set RATTLE_EXEC_PREFIX to run it over ssh or docker. A pass here is not a verdict; use `build` for that.",
      inputSchema: {
        target: z.string().describe("A Bazel label such as //tests/programs/vec/vec:vec, or the crate's folder relative to the workspace"),
        only: z.union([z.string(), z.array(z.string())]).optional().describe("Check only functions whose names start with this prefix (passed as --only)"),
        tests: z.boolean().optional().describe("Run NAME.tests.dev instead, which proves the tests"),
      },
    },
    async ({ target, only, tests }) => {
      try {
        const prefixes = only === undefined ? [] : Array.isArray(only) ? only : [only];
        const cmd = withPrefix(bazelArgs(tests ? "tests-dev" : "dev", target, prefixes, env), env);
        const res = await run(cmd, env);
        return json(resultOf("check", res, parseOutput(res.output)));
      } catch (e) {
        return failure(`check: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "build",
    {
      description:
        "Run `bazel build --keep_going TARGET` and return pass/fail with the parsed Rattle and Bazel errors. The crate is proved only when this passes (exit 0).",
      inputSchema: { target: z.string().describe("A Bazel label or a crate folder relative to the workspace") },
    },
    async ({ target }) => {
      try {
        const res = await run(withPrefix(bazelArgs("build", target, [], env), env), env);
        return json(resultOf("build", res, parseOutput(res.output)));
      } catch (e) {
        return failure(`build: ${(e as Error).message}`);
      }
    },
  );

  server.registerTool(
    "find_lemmas",
    {
      description:
        "Search AnTT declarations (`pub NAME : STATEMENT`, abbrev, unfoldable, ruleset) in rattle/logic, rattle/library/*/{specs,proofs} and antt/lib by name, so a proof copies a real name and its module instead of guessing. Words must all appear in the name (or, with in_statements, the name or statement).",
      inputSchema: {
        query: z.string().describe("Words such as `append length`, or a regular expression with regex=true"),
        regex: z.boolean().optional(),
        in_statements: z.boolean().optional().describe("Also match the statement, such as `++` or `take`"),
        limit: z.number().int().positive().max(500).optional(),
      },
    },
    async ({ query, regex, in_statements, limit }) => {
      try {
        const repo = findRepo(env);
        if (!repo) return failure("find_lemmas: set RATTLE_REPO to the repository root (it holds rattle/ and antt/)");
        const index = await buildIndex(repo, defaultRoots(repo));
        const found = findIn(index, query, { regex, inStatements: in_statements, limit });
        return json({ searched: index.declarations.length, ...found });
      } catch (e) {
        return failure(`find_lemmas: ${(e as Error).message}`);
      }
    },
  );

  server.registerPrompt(
    "explain_contract",
    {
      description:
        "Get a function's contract with instructions to restate it in plain English for a reader who doesn't know AnTT, clause by clause, flagging anything unsure.",
      argsSchema: {
        path: z.string().describe("The crate folder or .rt file"),
        function: z.string().describe("The function's name, or Container::name to pick one of several"),
      },
    },
    async ({ path: p, function: fn }) => {
      const items = await findItem(p, fn, env);
      if (!items.length)
        return { messages: [{ role: "user" as const, content: { type: "text" as const, text: `No function \`${fn}\` was found under ${p}. Call list_contracts on it to see the names.` } }] };
      const specs = await specsText(p, env);
      const text = items.map((it) => explainContractText(it, specs)).join("\n\n---\n\n");
      return { messages: [{ role: "user" as const, content: { type: "text" as const, text } }] };
    },
  );

  server.registerPrompt(
    "prove_loop",
    {
      description: "The proving loop of skills/rattle/SKILL.md as instructions: check, read the goals, add invariants and lemmas, repeat until build passes, never weaken a contract or add axioms.",
      argsSchema: {
        target: z.string().describe("The crate's Bazel label"),
        only: z.string().optional().describe("A function-name prefix to focus on"),
      },
    },
    async ({ target, only }) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: proveLoopText(target, only) } }],
    }),
  );

  return server;
}

async function main() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === (await fs.realpath(process.argv[1]).catch(() => process.argv[1]));
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
