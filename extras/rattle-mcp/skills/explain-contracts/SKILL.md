---
name: explain-contracts
description: Restate every contract of a Rattle crate (requires, ensures, total_if, panics_only_if, always, ghost invariants, #[total]) in plain English for a reader who doesn't know AnTT, as one markdown table that quotes each clause beside its sentence and flags what is unsure. Use when asked what a Rattle crate or .rt file promises, to review contracts, or to explain them to a non-expert.
license: Apache-2.0
---

# Explaining a crate's contracts

The goal is a table a reviewer can trust: every clause quoted exactly, each next to one plain sentence, and nothing guessed silently.

## 1. Collect the contracts

If the `rattle-mcp` server is connected, call `list_contracts` with the crate's folder (such as `rattle/examples/zlib/inflate`) and `with_clauses_only: true`. For one function, its `explain_contract` prompt gives the same rules.

Without the server, read each `.rt` file under the crate's `src/`. A function's clauses come after its signature and any `where`, before its body's `{`: `requires`, `ensures` (either may have a name, `io` or `*`), `total_if`, `panics_only_if`, `canceled`, `always io`, `spec`, and `ghost NAME: { T }` parameters. A struct's or an enum's `ghost NAME: { .. }` fields are its invariants. Also note `#[total]`, `#[never_panics]`, `#[unconfined]`, and crate attributes such as `#![total]` or `#![targets(..)]`.

Read the crate's `specs/Lib.antt` (and the files it names) for each `specs.NAME` a clause uses. If you can't find a definition, say so in the table.

## 2. Read the notation

- `≡` equal, `≢` not equal, `×` and, `⊎` or, `→` implies, `¬` not, `⊤` true, `⊥` false, `(x : T) → P` "for every x of type T, P", `λ x. e` a function of x.
- `result` is the return value. For `x: &T`, `x.now` is what it points to. For `x: &mut T`, `x.old` is the value at the call and `x.new` the value when the borrow ends.
- `u8` to `u64` and `usize` are natural numbers, and `a - b` stops at 0. Signed integers use `+ℤ`, `<ℤ` and `pos n`.
- `Vec`, slices and arrays are lists: `length xs`, `xs ++ ys`, `[ v ]`, `get_elem? xs i ≡ Some v` ("the element at i is v"), `set xs i v`, `take n xs`, `drop n xs`.
- `bool` is `Bool`: `b ≡ true`, `ltb a b` ("a < b" as a Bool).
- `requires` is what every caller must prove. `ensures` holds if the function returns. A clause's name is only a label. `total_if { P }`: it ends if P holds. `panics_only_if { P }`: if it panics, P held, and `⊥` means it never panics. `always io { P }` holds after each system call. `#[total]` means it never panics and always ends.
- A function with no clause and no attribute promises only that it has no undefined behavior and does no IO of its own. It may panic or never return.
- A name in a clause's pattern binds a new variable, so `Some LIMIT ↦ ..` matches any `Some` (rattle/docs/THREAT_MODEL_DETAILS.md, "Contracts that mislead"). Flag such clauses.

## 3. Write the table

One row per clause or invariant, grouped by item in file order:

| Item | Where | Clause | In plain English | Unsure |
|---|---|---|---|---|
| `Vec::pop` `#[total]` | src/lib.rt:58 | `ensures if_empty { result ≡ None → (self.old ≡ []) × (self.new ≡ []) }` | If it returns nothing, the vector was empty and stays empty. | |
| `Vec::at` `#[total]` | src/lib.rt:70 | `requires { index < length self.now }` | Callers must pass an index inside the vector. | |
| `Vec::at` | src/lib.rt:71 | `ensures { specs.IsAt self.now index result.now }` | The result points at the element at that index. | `specs.IsAt` read from specs/Elements.antt |

Rules:

- Quote each clause exactly as written, in backticks, with its keyword and name. Escape `|` in a clause as `\|`.
- Give each `#[total]`, `#[never_panics]` or `#[unconfined]` its own row too, or put it in the Item cell.
- Keep each sentence plain: no AnTT symbols, no "iff", no "holds".
- Put in "Unsure" anything you didn't verify: a `specs.` name you haven't read, notation you don't know, or a clause that may say less than it looks (for example it constrains nothing in one case). Leave it empty only when you are sure.
- Under the table, list items with no contract at all, and what a reader might assume that no clause promises.
