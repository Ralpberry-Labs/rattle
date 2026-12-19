# Rattle for VS Code

Editor support for [Rattle](../../rattle/docs/GUIDE.md), the Rust-like language whose contracts and proofs are written in AnTT.

- **Languages**: `rattle` for `.rt` files and `antt` for `.antt` files, with comments, brackets (including `⟦ ⟧` and `⦃ ⦄`), auto-closing and indentation.
- **Highlighting**: Rust-like syntax, plus Rattle's own keywords and attributes: `requires`, `ensures`, `ghost`, `always`, `canceled`, `panics_only_if`, `spec`, `total_if`, starred and named clauses, `prove!`, `#[total]`, `#[never_panics]`, `#[partial]`, `#[unconfined]`, `#![dialect(Rust)]`, `#![targets(..)]`, `asm fn`, `&pin mut`, `do { } finally { }`, reserved words such as `gen`. The text inside a clause's braces, a `ghost { .. }` import, a ghost field or member, and `prove! { .. }` is highlighted as AnTT. `.antt` files use the grammar from `antt/editors`.
- **Snippets**: functions with contracts, `#[total]` functions, ghost imports and fields, `impl Model`, `prove!`, a labeled loop, the `proofs/Lib.antt` header and default tactic, a loop invariant for `proofs/Invariants.antt`, goal answers, and `rattle_library` / `rattle_binary` for `BUILD.bazel` (with a Bazel extension that provides the `starlark` or `bazel` language).
- **Rattle: Check**: runs `bazel run //PACKAGE:CRATE.dev` for the file's crate and turns what it prints into diagnostics. Each report of open goals is an error at its function, and each goal with a line also gets its own diagnostic there. AnTT errors land in the `.antt` file that they name.
- **Rattle Goals** view (Explorer sidebar), and **Rattle: Show Open Goals**: every report of the last check, with its goals, the facts that each goal may use, the hints under it, and a button that copies the declarations the compiler suggests pasting into `proofs/`.

## Install

The extension isn't on the marketplace. Build the `.vsix` and install it:

```sh
cd extras/vscode-rattle
npx --yes @vscode/vsce package --no-dependencies
code --install-extension vscode-rattle-0.1.0.vsix
```

Or use **Extensions: Install from VSIX...** in the command palette.

`.rs` files in the Rust dialect keep the Rust language. To highlight them as Rattle, associate them yourself, for example:

```json
"files.associations": { "**/my-crate/src/**/*.rs": "rattle" }
```

## Commands

| Command | What it does |
|---|---|
| Rattle: Check | Checks the crate of the active file. |
| Rattle: Check Only Functions Starting With... | The same with `-- --only PREFIX`, prefilled with the function at the cursor. |
| Rattle: Check the Function at the Cursor | `--only` with the nearest `fn` above the cursor. |
| Rattle: Show Open Goals | Picks a goal from the last check and opens its line. |
| Rattle: Stop the Check | Stops a running check. |
| Rattle: Clear Diagnostics and Goals | Clears what the last check left. |

## How the command is built

The extension walks up from the file to the nearest `BUILD.bazel` (or `BUILD`), and from there to the nearest `MODULE.bazel`, `WORKSPACE` or `REPO.bazel`, the workspace root. `${package}` is the path between them, and `${crate}` is the name of the first `rattle_library` or `rattle_binary` in that BUILD file, or else of its first rule (the repository's own tests use macros like `program_test`). The command runs from the workspace root.

For `rattle/tests/programs/vec/app/src/main.rt` in this repository, that is `bazel run //tests/programs/vec/app:app.dev`, run from `rattle/`.

The compiler only runs on x86-64 Linux. On another machine, point `rattle.check.command` at one that can run it, for example:

```json
"rattle.check.command": "ssh linux-box 'cd ~/rattle/rattle && bazel run //${package}:${crate}.dev -- --only ${only}'"
```

The extension finds the files that the output names relative to the local workspace root, the crate's folder, or its `src/`, `specs/` and `proofs/`, so the remote checkout should have the same layout.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `rattle.check.commandTemplate` | `bazel run //${package}:${crate}.dev` | The command. `${package}`, `${crate}`, `${workspaceRoot}`, `${packageDir}`, `${file}` and `${only}` are replaced. With a prefix and no `${only}`, ` -- --only PREFIX` is added. |
| `rattle.check.command` | empty | A command that replaces the template, with the same variables. It also works with no BUILD file. |
| `rattle.check.only` | empty | A function-name prefix for `--only`, for every check and on save. |
| `rattle.check.crate` | empty | The rule name, when the BUILD file has several. |
| `rattle.check.cwd` | `${workspaceRoot}` | Where the command runs. `${packageDir}` is also allowed. |
| `rattle.check.runOnSave` | `false` | Check on saving a `.rt` or `.antt` file, or a `.rs` file of a crate with a Rattle rule. A newer check stops the one before it. |
| `rattle.check.revealOutput` | `false` | Show the output panel on checks that run on save too. |
| `rattle.check.shell` | system default | The shell that runs the command. |
| `rattle.check.env` | `{}` | Extra environment variables. |
| `rattle.goals.severity` | `warning` | How each open goal is shown at its line: `error`, `warning`, `information`, `hint` or `none`. |

## What the parser reads

The format comes from the compiler's sources, and `src/outputParser.js` cites each one:

```
error: `f` has goals that proofs/ doesn't answer
 --> tests/prover/app/src/main.rt:1:1
  |
1 | fn f(a: u8) -> u8 ensures { a < result } { if a == 0 { return 1; }
  | ^
      args : { a : ℕ; }
      sum : { result : ℕ; is : sum.result ≡ args.a + 1; range : sum.result < (2 ^ 8); }
    goal returns, line 2 : ⟦a < result⟧ where a = args.a, result = args.a + 1
    answer each goal in proofs/, like this:
      pub f-returns {𝓁} : needs.f-returns-goal {𝓁}
      f-returns known = ..

found 1 error
```

The facts that a goal may use are printed above it, two spaces further in. Hints under a goal start with `--`, and `-- no longer known: ..` starts the facts of the next one. Other errors have the same `error:` / `-->` shape, with `note: ... at PATH:LINE:COLUMN` and `note: you may mean ...` below them. A passing check prints `NAME passes its trial`. Bazel's own `ERROR: PATH:LINE:COLUMN:` lines are read too.

## Development

```sh
npm install          # only vscode-tmgrammar-test, about 3 MB
npm test             # parser and extension unit tests, grammar assertions, grammar snapshots
npm run test:snap:update   # after a deliberate change to the grammar
```

- `test/parser.test.js` checks the parser on real expected outputs from `rattle/tests/errors` and on goal reports put together from the compiler's format strings. `test/fixtures/SOURCES.txt` says where each one comes from.
- `test/extension.test.js` runs the extension against a stand-in for the `vscode` module.
- `test/grammar/contracts.test.rt` has scope assertions for each kind of clause and attribute.
- `test/snap/` has snapshots of real files from `rattle/tests` and `rattle/examples/zlib`, listed in `test/snap/SOURCES.txt`.

## License

Apache-2.0, as is the rest of this repository. See `LICENSE` and `NOTICE`. The AnTT grammar is a copy of `antt/editors/antt.tmLanguage.json`.
