// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

import type { ContractItem, CrateContracts } from "./contracts.js";

/** The rules of skills/rattle/SKILL.md's loop, for an agent that proves a crate. */
export function proveLoopText(target: string, only?: string): string {
  const onlyArg = only ? ` with only = "${only}"` : "";
  return `You are proving the Rattle crate ${target}. Rattle's contracts and proofs are AnTT, not Rust, Lean or Agda: read skills/rattle/SKILL.md and rattle/docs/GUIDE.md (by heading) before writing any.

The loop (skills/rattle/SKILL.md, "The loop"):
1. Write the spec, the code and its contracts. Put the default tactic's line in proofs/Lib.antt.
2. Call the \`check\` tool on ${target}${onlyArg}. It runs \`bazel run //PKG:NAME.dev [-- --only PREFIX]\` and returns each error and open goal with its facts and the text to paste.
3. Never guess a name: copy it from the output (each goal's \`answerName\`, \`answerType\`, its facts, \`paste\`) or look it up with \`find_lemmas\`. If a field is unknown, a wrong one such as \`known.zzz\` makes the compiler list them all.
4. Give every loop its invariant first (proofs/Invariants.antt). Then see what the tactic leaves.
5. For each goal that is left, ask whether it is true from the printed facts.
   - If not, strengthen an invariant or a callee's \`ensures\`, since a caller never sees a body.
   - If so, add a lemma to the tactic's rule set, or answer that one goal (\`pub F-GOAL {𝓁} : needs.F-GOAL-goal {𝓁}\`).
   Tactics do no induction: prove a fact about your spec as a lemma by cases and a recursive call, make it \`pub\`, and add it to \`default_tactic\` above that line.
6. Close goals one at a time, and expect twenty runs or more. Open goals are normal. Under a time limit, read the clock with \`date\`.
7. You are done only when the \`build\` tool passes (\`bazel build\` exits 0). A passing \`check\` is a trial and gives no verdict.

Hard rules. Unless the user asked you to:
- Never weaken a contract (\`ensures\`, an invariant, a type's ghost field) or strengthen a \`requires\` to get a pass.
- Never add \`proved = False\`, \`unproved\`, \`axioms\`, \`axiom\` declarations, \`Prim.Axiom.*\`, or a \`-by_hand\` answer to get a pass.
- Never copy a name you have not seen in the output, the sources, or \`find_lemmas\`.
- If a claim can't be proved, stop and say which goal is open, what facts it had, and why you think it is false or out of reach.

Before you say it is done, break the body on purpose once and check that the build refuses it: a contract can be too weak and still prove.`;
}

function clauseLines(item: ContractItem): string {
  const lines: string[] = [];
  for (const c of item.clauses) {
    const head = [c.kind + (c.modifier === "*" ? "*" : ""), c.modifier && c.modifier !== "*" ? c.modifier : "", c.name ?? ""]
      .filter(Boolean)
      .join(" ");
    lines.push(`- line ${c.line}: \`${head} { ${c.text.replace(/\n\s*/g, " ")} }\``);
  }
  for (const inv of item.invariants ?? []) lines.push(`- line ${inv.line}: invariant \`ghost ${inv.name}: { ${inv.text.replace(/\n\s*/g, " ")} }\``);
  return lines.join("\n");
}

export const EXPLAIN_RULES = `How to read the notation (rattle/docs/REFERENCE.md "Contracts", skills/rattle/SKILL.md "How clauses see values"):
- \`≡\` is equality, \`≢\` is "is not equal", \`×\` is "and", \`⊎\` is "or", \`→\` is "implies", \`¬\` is "not", \`⊤\` is "true", \`⊥\` is "false", \`(x : T) → P\` is "for every x of type T, P".
- \`result\` is the return value. For \`x: &T\`, \`x.now\` is what it points to. For \`x: &mut T\`, \`x.old\` is the value at the call and \`x.new\` the value when the borrow ends.
- Integers \`u8\`..\`u64\`/\`usize\` are natural numbers (ℕ), where \`a - b\` stops at 0. Signed ones are ℤ, with \`+ℤ\`, \`<ℤ\`, \`pos n\`.
- \`Vec<T>\`, slices and arrays are lists: \`length xs\`, \`xs ++ ys\` (append), \`[ v ]\`, \`get_elem? xs i ≡ Some v\` ("the element at i is v"), \`set xs i v\`, \`take n xs\`, \`drop n xs\`.
- \`bool\` is \`Bool\`, so \`b ≡ true\` is "b is true"; \`ltb a b\` is "a < b" as a Bool.
- \`specs.NAME\` and \`types.NAME\` are the crate's own definitions in specs/ (AnTT). Name them, and say you have not unfolded them unless you read the definition.
- Clauses: \`requires\` is what each caller must prove; \`ensures\` holds if the function returns; a clause's name (\`ensures hit { .. }\`) is only a label; \`total_if\` is when it ends; \`panics_only_if { P }\` means a panic implies P (\`⊥\`: never panics); \`always io\` holds after each system call; \`ghost x: { T }\` is a parameter only contracts see. \`#[total]\` means it never panics and always ends; \`#[never_panics]\` means it never panics.
- A pattern name in a clause binds a new variable: \`Some LIMIT ↦ ..\` matches any Some (rattle/docs/THREAT_MODEL_DETAILS.md, "Contracts that mislead"). Flag such clauses.`;

export function explainContractText(item: ContractItem, specs?: string): string {
  const where = `${item.file}:${item.line}`;
  const attrs = item.attributes.length ? item.attributes.join(" ") : "(none)";
  return `Explain this Rattle contract in plain English for a reader who doesn't know AnTT.

Function: \`${item.name}\`${item.container ? ` in \`${item.container}\`` : ""} (${where})
Signature: \`${item.signature}\`
Attributes: ${attrs}
${item.doc ? `Doc comment: ${item.doc}\n` : ""}Clauses:
${clauseLines(item) || "- (none: the function promises only that it has no undefined behavior and does no IO of its own; it may panic or never return, unless an attribute says otherwise)"}
${specs ? `\nDefinitions from specs/ that may be used:\n\`\`\`antt\n${specs}\n\`\`\`\n` : ""}
${EXPLAIN_RULES}

Write:
1. One sentence on what the function promises overall, including what its attributes add.
2. For each clause, a bullet that quotes the clause exactly in backticks, then "means:" and one or two plain sentences. Keep the order above.
3. A short "Not promised" line: what a reader might assume but the contract does not say (for example, nothing about a case, or a value left unconstrained).
4. Flag with "UNSURE:" anything you are not sure of: a \`specs.\` name whose definition you haven't seen, an operator or notation you don't know, or a clause that may say less than it looks. Never guess silently.`;
}

export function crateTableText(crate: CrateContracts): string {
  const rows: string[] = [];
  for (const f of crate.files)
    for (const it of f.items)
      if (it.clauses.length || it.invariants?.length)
        rows.push(`## ${it.kind} ${it.name} (${it.file}:${it.line})\n${it.signature}\n${it.attributes.join(" ")}\n${clauseLines(it)}`);
  return rows.join("\n\n");
}
