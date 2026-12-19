# rattle-mcp

An MCP server that helps AI agents (and the people working with them) write and prove [Rattle](../../rattle/README.md) programs. It reads contracts out of `.rt` files, runs the proving loop of [skills/rattle/SKILL.md](../../skills/rattle/SKILL.md) through Bazel and turns its output into structured goals, and finds AnTT lemmas by name so a proof never guesses one.

The compiler needs x86-64 Linux. On another machine, run Bazel over `ssh` or `docker exec` with `RATTLE_EXEC_PREFIX` (below); everything else (contracts, lemma search, prompts) works locally.

## Install

```sh
cd extras/rattle-mcp
npm install
npm run build        # compiles to dist/
npm test             # builds, then runs node:test
```

It needs Node 20 or later. Its only runtime dependencies are `@modelcontextprotocol/sdk` and `zod`.

## Claude Code

```sh
claude mcp add rattle \
  --env RATTLE_REPO=/path/to/rattle-repo \
  -- node /path/to/rattle-repo/extras/rattle-mcp/dist/src/index.js
```

With the compiler on another host:

```sh
claude mcp add rattle \
  --env RATTLE_REPO=/path/to/rattle-repo \
  --env RATTLE_EXEC_PREFIX="ssh linux-box" \
  --env RATTLE_REMOTE_WORKSPACE=/home/me/rattle/rattle \
  -- node /path/to/rattle-repo/extras/rattle-mcp/dist/src/index.js
```

Or in a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "rattle": {
      "command": "node",
      "args": ["extras/rattle-mcp/dist/src/index.js"],
      "env": { "RATTLE_REPO": ".", "RATTLE_EXEC_PREFIX": "docker exec -i rattle-dev" }
    }
  }
}
```

The skill in [skills/explain-contracts](skills/explain-contracts/SKILL.md) is in the Agent Skills format. Copy or link that folder into `.claude/skills/` to use it.

## Tools

| Tool | What it does |
|---|---|
| `list_contracts(path, with_clauses_only?)` | Scans a crate folder or a `.rt` file. For each `fn`, `struct`, `enum` and `ghost` member: its signature, attributes (`#[total]`, ...), doc comment, container (`impl<T> Vec<T>`, `mod m`, `macro_rules! x`), clauses (`requires`, `ensures`, `total_if`, `panics_only_if`, `canceled`, `always`, `spec`, `ghost` parameters, with names and `io`/`*`), a type's ghost-field invariants, and `file:line`. Also the crate's `#![..]` attributes, `ghost { .. };` imports, and the records of `proofs/Invariants.antt` (loop invariants and measures). |
| `check(target, only?, tests?)` | Runs `bazel run TARGET.dev [-- --only PREFIX]` (or `.tests.dev`) and returns the errors, and for each open goal its name, `file:line`, claim, the facts printed above it (`known.NAME`), hints, the answer's name and type (`F-GOAL`, `needs.F-GOAL-goal`) and the text to paste. A pass is a trial, not a verdict. |
| `build(target)` | Runs `bazel build --keep_going TARGET` and returns pass/fail with Rattle's and Bazel's errors parsed. |
| `find_lemmas(query, regex?, in_statements?, limit?)` | Searches `pub` declarations (plain, `abbrev`, `unfoldable`, `ruleset`) in `rattle/logic`, `rattle/library/*` (specs and proofs) and `antt/lib`, and gives each one's statement, file, line and the module to import it from. |

`target` is a Bazel label (`//tests/programs/vec/vec:vec`), a package (`tests/programs/vec/vec`, whose name is its last part), or a folder inside the workspace. Paths for `list_contracts` are tried against the cwd, the repository and `rattle/`.

## Prompts

| Prompt | What it gives |
|---|---|
| `explain_contract(path, function)` | The function's contract (signature, attributes, each clause with its line, the crate's `specs/Lib.antt`) and instructions to restate it in plain English, quoting each clause beside its sentence and flagging with `UNSURE:` what isn't certain. `function` may be `Container::name`. |
| `prove_loop(target, only?)` | The loop of skills/rattle/SKILL.md as instructions: check, read goals, invariants first, lemmas for what's true, strengthen what isn't, build for the verdict. Never weaken a contract, strengthen a `requires`, or add `proved = False`, `unproved` or axioms; copy names, never guess them. |

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `RATTLE_REPO` | found from the cwd | The repository root, which holds `rattle/` and `antt/` |
| `RATTLE_WORKSPACE` | `$RATTLE_REPO/rattle` | Where Bazel runs (it has `MODULE.bazel`) |
| `RATTLE_BAZEL` | `bazel` | The Bazel command, such as `bazelisk` or a wrapper script |
| `RATTLE_BAZEL_FLAGS` | `--color=no --curses=no` | Flags after `run` or `build` |
| `RATTLE_EXEC_PREFIX` | none | A command to run Bazel through: `ssh HOST`, `docker exec -i CONTAINER`, `podman exec ...` |
| `RATTLE_EXEC_STYLE` | `ssh` if the prefix is ssh, else `argv` | `ssh`: the prefix gets one shell string `cd DIR && bazel ...`. `argv`: it gets `sh -c 'cd DIR && bazel ...'` |
| `RATTLE_REMOTE_WORKSPACE` | `RATTLE_WORKSPACE` | The workspace's path where the prefix runs |
| `RATTLE_TIMEOUT_MS` | `1800000` | How long one run may take |

## How the output is parsed

`src/output.ts` follows the compiler's own printers, which its header cites: `compiler/cli/src/render.rt` and `compiler/cli/rattle/src/sources.rt` for `error:`, ` --> FILE:LINE:COL`, excerpts, notes and `found N errors`; `compiler/proving/proof-terms/src/terms/text.rt` and `text/known.rt` for `given`, facts, joins' ways, `-- no longer known:` and `goal NAME, line N : CLAIM` with its hints; `compiler/proving/prover/src/generated/{answers,skeletons,tactics}.rt` for the text after `like this:`; and `bazel/dev.bzl` for a passing trial's last line.

It is tested on every expected `.stderr` under `rattle/tests/errors` (real output of the same printer). No file in the repository holds a whole goal report, so the goal fixtures in `test/fixtures/` were written from those format strings, using the strings that `rattle/tests/prover/printing.sh` and `refusals.sh` check for. Check the parser against a real `.dev` run before you rely on it: in particular, whether a goal's `line N` counts from the top of the file, and how long claims wrap.

## License

Apache-2.0. See [LICENSE](LICENSE).
