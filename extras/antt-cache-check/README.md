# antt-cache-check

A command, with no dependencies, for the "Stale AnTT caches" hole in [rattle/docs/THREAT_MODEL.md](../../rattle/docs/THREAT_MODEL.md#known-holes): AnTT has accepted false statements from stale checked files, for example after an allowed axiom changed. It finds checked files and caches that are older than, or inconsistent with, their sources and allowed axioms, and with `--clean` removes them.

## Install

```sh
cd extras/antt-cache-check
npm test                                # node:test, on a fixture in a temporary folder
node antt-cache-check.mjs ROOT...       # or: npm link, then antt-cache-check ROOT...
```

It needs Node 20 or later.

## Use

```sh
antt-cache-check ~/rattle                 # dry run: report only
antt-cache-check ~/rattle --user-cache    # also antt's own cache folder
antt-cache-check ~/rattle --clean         # remove the cache files of each folder with a finding
antt-cache-check ~/rattle --json
```

Run it after you edit, move or delete anything in a library, or change an `axioms` list, and again before you trust a verdict. Exit status: 0 nothing stale, 1 something stale or inconsistent (after `--clean`, only if some file could not be removed), 2 a usage error.

| Option | Meaning |
|---|---|
| `ROOT...` | Folders to scan (default: `.`). A Bazel workspace's `bazel-out` link is followed, since step caches lie there; other `bazel-*` links are not. |
| `--cache DIR` | Also scan this antt cache folder |
| `--user-cache` | Also scan antt's own cache: `$ANTT_CACHE_DIR`, else `$XDG_CACHE_HOME/antt`, else `~/.cache/antt` |
| `--state FILE` | Where hashes are kept between runs (default `$XDG_STATE_HOME/antt-cache-check/HASH.json`, else `~/.local/state/...`) |
| `--no-record` | Don't write the state file |
| `--clean` | Remove cache artifacts (default: dry run) |
| `--json` | Print the report as JSON |

## What it reads

From antt's sources (`antt/docs/packaging.md` §4.3a; `antt/crates/antt-formats/src/head.rs`, `parts.rs`; `antt/crates/antt-elab/src/session/below.rs`, `options.rs`; `antt/crates/antt-cli/src/lib.rs`, `sweep.rs`) and Rattle's Bazel rules (`rattle/bazel/proofs.bzl`, `dev.bzl`):

- A checked file is `<library>.<module>.oantt` (or `long/<sha256>.oantt`) in a cache folder, with `records/*.decls.oantt`, `carried/` and `without-holes/` beside it. Its head is text lines: `--@ antt-checked FORMAT`, `kernel`, `module`, `library`, `source sha256:…` (the hash of the module's source text), `exports`, one `import`/`saw M PUB WHOLE` per module it looked at, `axioms`, `rests-on`, …, then `--@ body N` and binary data. Only the head is read.
- Each Bazel proving step has an `OUTPUT.cache` folder, and `NAME.dev` keeps `NAME.dev.state/theorem.cache`.
- A library is an `antt-project.json` with `name`, `src` (default `src`) and `axioms`. Module `L.A.B` is `src/A/B.antt` or `src/A/B/Lib.antt`, and `L` is `src/Lib.antt`. Rattle crates list axioms as `axioms = [...]` in `BUILD.bazel`.

## What it detects

| Code | Severity | Meaning |
|---|---|---|
| `source-changed` | stale | The module's source now hashes to something other than the file's `--@ source` |
| `source-missing` | stale | The library is there but the module's file is not (moved or deleted) |
| `older-than-project-file` | stale | The file is older than its library's `antt-project.json` (mounts, axioms, extensions) |
| `axioms-changed` | stale | Written before an allowed-axiom list changed (an `antt-project.json` `axioms`, or any `BUILD` `axioms = [...]`), as seen between two runs |
| `library-changed` | stale | Written before a library's tree changed (a file edited, added, moved or removed, or its project file), as seen between two runs |
| `stale-temporary` | stale | `*.oantt.tmp.PID.N` that an interrupted check left |
| `orphan-step-cache` | stale | A `*.cache` under `bazel-out` whose step output is gone |
| `import-mismatch` | inconsistent | In one folder, a file's `import`/`saw` line names a table hash that the imported module's file doesn't state: files from two states of the sources |
| `unlisted-axiom` | inconsistent | A file `rests-on` an axiom that no `antt-project.json` or `BUILD` list under the roots allows now |
| `damaged`, `unreadable` | inconsistent | No `--@ antt-checked` line, or the file can't be read |
| `older-than-source` | info | Older than its source, whose text is still the same (stale if the hash isn't a plain sha256, as a plug-in's) |
| `unresolved` | info | No library under the roots has the module, so its source can't be compared: Rattle's generated modules (`Rattle.CRATE.crate.*`, `RattleGenerated`) and libraries outside the roots |
| `mixed-builds` | info | One folder holds files of several formats or antt builds (antt ignores other builds' files) |

The first run records a hash of each library's files and of its allowed axioms. Later runs compare against it: a change is dated by the newest file that shows it, but never before the previous run, since a moved file keeps its old time and a removed one leaves none. A checked file written between the previous run and the change can't be told apart, and is not flagged by these two codes.

`--clean` removes, in every folder with a stale or inconsistent finding, all files that only antt or a proving step writes (`*.oantt`, `*.decls.oantt`, `*.rests`, `carried/sum`, `judged*`, temporaries), and then the empty `records/`, `carried/`, `long/`, `without-holes/` and `*.cache` folders. It removes the whole folder's files, not just the flagged ones, since a mix of files from two states is itself a known fault. It never removes a source (`.antt`, `.rt`, `.json`, `.bazel`, ...), any other file, or a step's output, never follows a link (a link is removed as itself), and makes a read-only Bazel folder writable only to remove those files. It lists what it left alone.

## What it can't detect

- Changes that happened before the first recorded run, other than through each file's own source hash, and changes between two runs to files that no checked file names.
- Everything antt itself checks on load and that it doesn't repeat: seals, checksums, content hashes, reads, `stands` and `written` lines, limits and native extensions. It doesn't recompute a module's table hash from its source.
- Sources of plug-in modules, such as the modules Rattle generates for each crate (`unresolved`). Those caches are covered only by the time rules.
- What antt's soundness record lists as open (`antt/docs/soundness-record.md`), such as C93 (a changed axiom passing through steps that were not run again, a folder standing in for another, or a host's race), C116 and E280 (what AnTT infers in or under an allowed axiom, which depends on how libraries are built and ordered), and files overwritten during a check.
- Editing a file while it is being verified, beyond the time rules.
- Caches outside the roots: Bazel's remote and disk caches, the action cache, other machines, containers' own folders.
- Whether the build that wrote a file is the one you trust.

When in doubt, delete every checked file and cache folder (for Bazel, `bazel clean`) and rebuild every step, as the threat model says.

## License

Apache-2.0. See [LICENSE](LICENSE).
