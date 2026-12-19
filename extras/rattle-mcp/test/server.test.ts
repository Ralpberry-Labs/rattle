// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PKG, REPO } from "./helpers.js";

test("the server starts over stdio and lists its tools and prompts", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PKG, "dist", "src", "index.js")],
    env: { ...process.env, RATTLE_REPO: REPO } as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ["build", "check", "find_lemmas", "list_contracts"]);
    const prompts = (await client.listPrompts()).prompts.map((p) => p.name).sort();
    assert.deepEqual(prompts, ["explain_contract", "prove_loop"]);

    const listed = await client.callTool({ name: "list_contracts", arguments: { path: "rattle/tests/programs/vec/vec" } });
    const body = JSON.parse((listed.content as { text: string }[])[0].text);
    assert.equal(body.counts.fns, 8);

    const explained = await client.getPrompt({ name: "explain_contract", arguments: { path: "rattle/tests/programs/vec/vec", function: "pop" } });
    const text = (explained.messages[0].content as { text: string }).text;
    assert.match(text, /ensures if_empty \{ result ≡ None → \(self\.old ≡ \[\]\) × \(self\.new ≡ \[\]\) \}/);
    assert.match(text, /UNSURE:/);

    const loop = await client.getPrompt({ name: "prove_loop", arguments: { target: "//sift:sift" } });
    assert.match((loop.messages[0].content as { text: string }).text, /Never add `proved = False`/);
  } finally {
    await client.close();
  }
});
