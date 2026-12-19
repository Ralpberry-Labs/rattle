#!/usr/bin/env node
// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/**
 * antt-cache-check: finds AnTT checked files (`.oantt`) and Bazel step caches (`*.cache`) that may be stale,
 * for the "Stale AnTT caches" hole of rattle/docs/THREAT_MODEL.md. Dry run by default; --clean removes only
 * cache artifacts. No dependencies.
 *
 * The layout it reads (antt/docs/packaging.md §4.3a; antt/crates/antt-formats/src/head.rs, parts.rs, envelope.rs;
 * antt/crates/antt-elab/src/session/{below,options}.rs; antt/crates/antt-cli/src/{lib,sweep}.rs; rattle/bazel/{proofs,dev}.bzl):
 * - A checked file is `<library>.<module>.oantt` (a long name: `long/<sha256>.oantt`) in a cache folder, with the
 *   subfolders `records/` (`.decls.oantt` record packs), `carried/` (parts, `.rests`, `sum`) and `without-holes/`.
 * - Its head is text lines `--@ KEY VALUE`, the first `--@ antt-checked FORMAT`, then `kernel`, `module`, `library`,
 *   `source sha256:HEX` (of the module's source text), `exports OUTSIDE WHOLE`, `import M OUTSIDE WHOLE`,
 *   `saw M OUTSIDE WHOLE`, `axioms JSON`, `rests-on JSON` ([[module, name], ..]), ..., `body N`, then binary.
 * - antt's own cache is $ANTT_CACHE_DIR, else $XDG_CACHE_HOME/antt, else ~/.cache/antt.
 * - Each Bazel proving step declares `<output>.cache` beside its output (rattle/bazel/proofs.bzl), and a dev
 *   script keeps `<NAME>.dev.state/theorem.cache` (rattle/bazel/dev.bzl).
 * - Interrupted writes leave `<file>.tmp.<pid>.<hex>` (antt-cli/src/sweep.rs).
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const STATE_VERSION = 1;

const SOURCE_EXTENSIONS = new Set([".antt", ".rt", ".rs", ".bzl", ".bazel", ".json", ".md", ".sh", ".toml", ".lock"]);
const CACHE_SUBFOLDERS = new Set(["records", "carried", "without-holes", "long"]);

export function sha256(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

/** A path that only antt or a proving step writes. Never a source. */
export function isCacheArtifact(p) {
  const base = path.basename(p);
  if (SOURCE_EXTENSIONS.has(path.extname(base)) && !base.endsWith(".oantt")) return false;
  if (base.endsWith(".oantt") || base.endsWith(".rests")) return true;
  if (/\.oantt\.tmp\.\d+\.[0-9a-f]+$/.test(base)) return true;
  if (/^(judged|judged-with-holes|built-in)(\.tmp\.\d+\.[0-9a-f]+)?$/.test(base)) return true;
  if (base === "sum" && path.basename(path.dirname(p)) === "carried") return true;
  return false;
}

/** Reads a checked file's `--@` lines, up to `--@ body`, without loading the binary body. */
export function readHeader(file) {
  const fd = fs.openSync(file, "r");
  try {
    const chunks = [];
    let total = 0;
    const buf = Buffer.alloc(1 << 16);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, total);
      if (n <= 0) break;
      chunks.push(Buffer.from(buf.subarray(0, n)));
      total += n;
      const text = Buffer.concat(chunks).toString("latin1");
      if (/\n--@ body \d+\n/.test(text) || total > 64 << 20) break;
    }
    const raw = Buffer.concat(chunks);
    const head = {
      format: undefined,
      sourceOnly: false,
      kernel: undefined,
      module: undefined,
      library: undefined,
      source: undefined,
      part: undefined,
      exports: undefined,
      imports: [],
      axioms: [],
      restsOn: [],
    };
    let pos = 0;
    while (pos < raw.length && raw.subarray(pos, pos + 4).toString("latin1") === "--@ ") {
      let end = raw.indexOf(10, pos);
      if (end < 0) end = raw.length;
      const line = raw.subarray(pos + 4, end).toString("utf8");
      pos = end + 1;
      const sp = line.indexOf(" ");
      const key = sp < 0 ? line : line.slice(0, sp);
      const val = sp < 0 ? "" : line.slice(sp + 1);
      switch (key) {
        case "antt-checked":
          head.format = Number(val.trim());
          break;
        case "antt-source-only":
          head.sourceOnly = true;
          head.format = Number(val.trim());
          break;
        case "kernel":
        case "module":
        case "library":
        case "source":
        case "part":
          head[key] = val;
          break;
        case "exports": {
          const [outside, whole] = val.split(" ");
          head.exports = [outside, whole];
          break;
        }
        case "import":
        case "saw": {
          const [module, outside, whole] = val.split(" ");
          head.imports.push({ kind: key, module, tables: [outside, whole] });
          break;
        }
        case "axioms":
          try {
            const j = JSON.parse(val);
            head.axioms = Array.isArray(j) ? j.map((a) => (typeof a === "string" ? a : a?.name)).filter(Boolean) : [];
          } catch {
            head.axioms = [];
          }
          break;
        case "rests-on":
          try {
            const j = JSON.parse(val);
            head.restsOn = Array.isArray(j) ? j.map((p) => (Array.isArray(p) ? p.join(".") : String(p))) : [];
          } catch {
            head.restsOn = [];
          }
          break;
        case "body":
          pos = raw.length;
          break;
        default:
          break;
      }
    }
    return head;
  } finally {
    fs.closeSync(fd);
  }
}

function lstat(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return undefined;
  }
}

function stat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return undefined;
  }
}

/**
 * Walks the roots. Follows a top-level `bazel-out` link of a Bazel workspace (that is where step caches lie),
 * and any other link to a folder once, but not other `bazel-*` links (they point into bazel-out).
 */
export function scan(roots, { userCache = [] } = {}) {
  const projects = []; // { file, dir, name, src, axioms, mtimeMs }
  const buildAxioms = []; // { file, axioms }
  const artifacts = []; // paths of .oantt files and other artifacts
  const cacheRoots = new Set(); // `*.cache` folders and theorem.cache, and user caches
  const devStates = [];
  const seen = new Set();
  const visit = (dir, depth, inBazelOut) => {
    if (depth > 60) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.name === "node_modules" || e.name === ".git") continue;
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        if (e.name.startsWith("bazel-") && e.name !== "bazel-out") continue;
        const t = stat(p);
        if (!t) continue;
        isDir = t.isDirectory();
        isFile = t.isFile();
      }
      if (isDir) {
        if (e.name.endsWith(".cache") || e.name === "theorem.cache") cacheRoots.add(p);
        if (e.name.endsWith(".dev.state")) devStates.push(p);
        // In bazel-out, only folders that can hold proving outputs matter; skip external sources' trees.
        if (inBazelOut && (e.name === "external" || e.name === "_tmp")) continue;
        visit(p, depth + 1, inBazelOut || e.name === "bazel-out");
      } else if (isFile) {
        if (e.name === "antt-project.json" && !inBazelOut) {
          try {
            const j = JSON.parse(fs.readFileSync(p, "utf8"));
            projects.push({
              file: p,
              dir,
              name: typeof j.name === "string" ? j.name : undefined,
              src: path.join(dir, typeof j.src === "string" ? j.src : "src"),
              axioms: Array.isArray(j.axioms) ? j.axioms.map(String) : [],
              mtimeMs: stat(p)?.mtimeMs ?? 0,
            });
          } catch {
            /* not JSON: antt refuses it too */
          }
        } else if ((e.name === "BUILD.bazel" || e.name === "BUILD") && !inBazelOut) {
          const text = fs.readFileSync(p, "utf8");
          const found = [];
          for (const m of text.matchAll(/\baxioms\s*=\s*\[([^\]]*)\]/g))
            for (const s of m[1].matchAll(/["']([^"']+)["']/g)) found.push(s[1]);
          if (found.length) buildAxioms.push({ file: p, axioms: [...new Set(found)].sort() });
        } else if (isCacheArtifact(p)) artifacts.push(p);
      }
    }
  };
  for (const r of roots) visit(path.resolve(r), 0, path.basename(r) === "bazel-out");
  for (const c of userCache) {
    if (stat(c)?.isDirectory()) {
      cacheRoots.add(c);
      visit(c, 0, true);
    }
  }
  return { projects, buildAxioms, artifacts: [...new Set(artifacts)].sort(), cacheRoots: [...cacheRoots].sort(), devStates };
}

/** The source file of `module` in `library`: `src/A/B.antt` or `src/A/B/Lib.antt`; the root is `src/Lib.antt`. */
export function sourceCandidates(project, module) {
  if (!project.name || !module) return [];
  let rest;
  if (module === project.name) rest = [];
  else if (module.startsWith(project.name + ".")) rest = module.slice(project.name.length + 1).split(".");
  else return [];
  if (!rest.length) return [path.join(project.src, "Lib.antt")];
  return [path.join(project.src, ...rest) + ".antt", path.join(project.src, ...rest, "Lib.antt")];
}

/** Hashes of each library's allowed axioms and of its tree of sources. */
export function libraryFingerprints(projects, buildAxioms) {
  const out = {};
  const allBuild = buildAxioms.flatMap((b) => b.axioms).sort();
  for (const p of projects) {
    const key = path.resolve(p.file);
    const files = [];
    const walk = (d) => {
      let es;
      try {
        es = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of es) {
        const q = path.join(d, e.name);
        if (e.isDirectory()) walk(q);
        else if (e.name.endsWith(".antt")) files.push(q);
        else if (e.isSymbolicLink() && stat(q)?.isFile() && e.name.endsWith(".antt")) files.push(q);
      }
    };
    walk(p.src);
    files.sort();
    let newest = p.mtimeMs;
    const tree = createHash("sha256");
    tree.update(fs.readFileSync(p.file));
    for (const f of files) {
      const st = stat(f);
      if (!st) continue;
      newest = Math.max(newest, st.mtimeMs);
      tree.update(path.relative(p.dir, f) + "\0" + sha256(fs.readFileSync(f)) + "\n");
    }
    out[key] = {
      name: p.name,
      axioms: sha256(JSON.stringify([[...p.axioms].sort(), allBuild])),
      allowed: [...p.axioms].sort(),
      tree: "sha256:" + tree.digest("hex"),
      files: files.length,
      newestMs: newest,
      projectMs: p.mtimeMs,
      buildMs: Math.max(0, ...buildAxioms.map((b) => stat(b.file)?.mtimeMs ?? 0)),
    };
  }
  return out;
}

/** The folder whose files belong together: a `*.cache` root, else the folder that holds the file (without its known subfolders). */
export function cacheFolderOf(file, cacheRoots) {
  let best;
  for (const r of cacheRoots) if ((file + path.sep).startsWith(r + path.sep) && (!best || r.length > best.length)) best = r;
  if (best) return best;
  let d = path.dirname(file);
  while (CACHE_SUBFOLDERS.has(path.basename(d))) d = path.dirname(d);
  return d;
}

/**
 * Compares every checked file with the workspace's sources, the library files and the recorded state.
 * Returns findings: { code, severity: "stale"|"inconsistent"|"info", file, folder, detail }.
 */
export function check(scanned, { state, now = Date.now() } = {}) {
  const findings = [];
  const add = (code, severity, file, folder, detail) => findings.push({ code, severity, file, folder, detail });
  const byName = new Map();
  for (const p of scanned.projects) {
    if (!p.name) continue;
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const fingerprints = libraryFingerprints(scanned.projects, scanned.buildAxioms);

  // Changes since the recorded state: allowed axioms, and a library's tree of sources (an edit, an added,
  // moved or removed file, or its project file). Each sets a time after which no older checked file is trusted.
  const newState = { version: STATE_VERSION, recordedAt: new Date(now).toISOString(), libraries: {} };
  const changes = [];
  for (const [key, fp] of Object.entries(fingerprints)) {
    const before = state?.libraries?.[key];
    const entry = {
      name: fp.name,
      axioms: fp.axioms,
      allowed: fp.allowed,
      tree: fp.tree,
      axiomsChangedAt: before?.axiomsChangedAt ?? null,
      treeChangedAt: before?.treeChangedAt ?? null,
    };
    // A change lies between the last record and now. Date it by the newest file that shows it, but never
    // before the last record: a moved file keeps its old time, and a removed one leaves none.
    const since = (newest) => Math.min(now, Math.max(before.recordedMs ?? 0, newest));
    if (before && before.axioms !== fp.axioms) {
      entry.axiomsChangedAt = since(Math.max(fp.projectMs, fp.buildMs));
      changes.push({ kind: "axioms-changed", library: fp.name, project: key, at: entry.axiomsChangedAt, before: before.allowed, after: fp.allowed });
    }
    if (before && before.tree !== fp.tree) {
      entry.treeChangedAt = since(fp.newestMs);
      changes.push({ kind: "library-changed", library: fp.name, project: key, at: entry.treeChangedAt });
    }
    entry.recordedMs = now;
    newState.libraries[key] = entry;
  }
  for (const [key, before] of Object.entries(state?.libraries ?? {}))
    if (!newState.libraries[key]) changes.push({ kind: "library-removed", library: before.name, project: key, at: now });
  // Earlier changes that this run did not see still count, so keep their times.
  const lastAxiomChange = Math.max(0, ...Object.values(newState.libraries).map((l) => l.axiomsChangedAt ?? 0), ...changes.filter((c) => c.kind === "axioms-changed").map((c) => c.at));
  const lastTreeChange = Math.max(0, ...Object.values(newState.libraries).map((l) => l.treeChangedAt ?? 0), ...changes.filter((c) => c.kind !== "axioms-changed").map((c) => c.at));

  const allAllowed = new Set([...scanned.projects.flatMap((p) => p.axioms), ...scanned.buildAxioms.flatMap((b) => b.axioms)]);
  const heads = new Map(); // folder -> module -> { file, head }
  const formats = new Map(); // folder -> Set of `format kernel`

  for (const file of scanned.artifacts) {
    const folder = cacheFolderOf(file, scanned.cacheRoots);
    const base = path.basename(file);
    const st = stat(file);
    if (/\.tmp\.\d+\.[0-9a-f]+$/.test(base)) {
      add("stale-temporary", "stale", file, folder, "a temporary that an interrupted check left");
      continue;
    }
    if (!base.endsWith(".oantt") || base.endsWith(".decls.oantt") || file.split(path.sep).includes("carried")) continue;
    let head;
    try {
      head = readHeader(file);
    } catch (e) {
      add("unreadable", "inconsistent", file, folder, String(e.message ?? e));
      continue;
    }
    if (head.format === undefined || Number.isNaN(head.format)) {
      add("damaged", "inconsistent", file, folder, "no `--@ antt-checked` line");
      continue;
    }
    if (!formats.has(folder)) formats.set(folder, new Set());
    formats.get(folder).add(`${head.format} ${head.kernel ?? "?"}`);
    if (head.sourceOnly) continue;
    if (!heads.has(folder)) heads.set(folder, new Map());
    if (head.module) heads.get(folder).set(head.module, { file, head });
    const mtime = st?.mtimeMs ?? 0;

    // The module's own source.
    const candidates = (byName.get(head.library) ?? []).flatMap((p) => sourceCandidates(p, head.module).map((s) => ({ p, s })));
    if (head.part !== undefined) {
      // A part (a step's carried output) is of no text.
    } else if (!candidates.length) {
      add("unresolved", "info", file, folder, `no library \`${head.library}\` under the roots has module \`${head.module}\`; its source can't be compared (a Rattle-generated module, or a library outside the roots)`);
    } else {
      const present = candidates.filter((c) => stat(c.s)?.isFile());
      if (!present.length) {
        add("source-missing", "stale", file, folder, `\`${head.module}\` has no source now (looked for ${candidates.map((c) => c.s).join(", ")})`);
      } else if (head.source && head.source.startsWith("sha256:")) {
        const match = present.find((c) => sha256(fs.readFileSync(c.s)) === head.source);
        if (!match) add("source-changed", "stale", file, folder, `the source of \`${head.module}\` is not what was checked (${present.map((c) => c.s).join(", ")})`);
        else if ((stat(match.s)?.mtimeMs ?? 0) > mtime) add("older-than-source", "info", file, folder, `older than ${match.s}, whose text is the same`);
        for (const c of present)
          if (c.p.mtimeMs > mtime) add("older-than-project-file", "stale", file, folder, `older than ${c.p.file} (mounts, axioms or extensions may have changed)`);
      } else {
        const newest = Math.max(...present.map((c) => stat(c.s)?.mtimeMs ?? 0));
        if (newest > mtime) add("older-than-source", "stale", file, folder, `its source hash is not a plain sha256 (a plug-in's), and it is older than ${present[0].s}`);
      }
    }
    if (lastAxiomChange && mtime < lastAxiomChange)
      add("axioms-changed", "stale", file, folder, `written before allowed axioms changed (${new Date(lastAxiomChange).toISOString()})`);
    if (lastTreeChange && mtime < lastTreeChange)
      add("library-changed", "stale", file, folder, `written before a library's files changed (${new Date(lastTreeChange).toISOString()})`);
    for (const ax of new Set([...head.axioms.filter((a) => a.includes(".")), ...head.restsOn]))
      if (!allAllowed.has(ax)) add("unlisted-axiom", "inconsistent", file, folder, `rests on \`${ax}\`, which no antt-project.json or BUILD axioms list under the roots allows now`);
  }

  // Within one folder, a reader's import lines must name the tables that the files of those modules state.
  for (const [folder, mods] of heads) {
    for (const { file, head } of mods.values()) {
      for (const imp of head.imports) {
        const other = mods.get(imp.module);
        if (!other?.head.exports) continue;
        for (const v of [0, 1])
          if (imp.tables[v] && imp.tables[v] !== "-" && imp.tables[v] !== other.head.exports[v]) {
            add("import-mismatch", "inconsistent", file, folder, `its \`${imp.kind} ${imp.module}\` line names another ${v ? "whole" : "pub"} table than ${path.basename(other.file)} states: files from two states of the sources`);
            break;
          }
      }
    }
  }
  for (const [folder, set] of formats)
    if (set.size > 1) add("mixed-builds", "info", undefined, folder, `files of ${set.size} formats or antt builds: ${[...set].join(", ")} (antt redoes another build's files; they waste room)`);

  // A Bazel step's cache whose output is gone.
  for (const root of scanned.cacheRoots) {
    if (path.basename(root) === "theorem.cache") continue;
    const output = root.slice(0, -".cache".length);
    if (output !== root && !lstat(output) && root.includes(`${path.sep}bazel-out${path.sep}`))
      add("orphan-step-cache", "stale", undefined, root, `its step's output ${path.basename(output)} is gone`);
  }
  return { findings, changes, state: newState, fingerprints };
}

/** Every cache artifact to remove: whole cache folders that have a stale or inconsistent finding. */
export function plan(scanned, findings) {
  const folders = new Set(findings.filter((f) => f.severity !== "info").map((f) => f.folder));
  const remove = [];
  const keep = [];
  for (const folder of folders) {
    const walk = (d) => {
      let es;
      try {
        es = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (CACHE_SUBFOLDERS.has(e.name) || d !== folder || folder.endsWith(".cache")) walk(p);
          continue;
        }
        if (isCacheArtifact(p)) remove.push(p);
        else keep.push(p);
      }
    };
    walk(folder);
  }
  return { folders: [...folders].sort(), remove: [...new Set(remove)].sort(), keep: [...new Set(keep)].sort() };
}

/** Removes only cache artifacts, never following a link (a link is removed as itself). Empty cache folders go too. */
export function clean(p) {
  const removed = [];
  const failed = [];
  for (const f of p.remove) {
    if (!isCacheArtifact(f)) {
      failed.push({ file: f, reason: "not a cache artifact" });
      continue;
    }
    const st = lstat(f);
    if (!st || st.isDirectory()) continue;
    try {
      try {
        fs.unlinkSync(f);
      } catch (e) {
        // Bazel leaves its outputs read-only.
        if (e.code !== "EACCES" && e.code !== "EPERM") throw e;
        fs.chmodSync(path.dirname(f), 0o755);
        fs.unlinkSync(f);
      }
      removed.push(f);
    } catch (e) {
      failed.push({ file: f, reason: String(e.message ?? e) });
    }
  }
  for (const folder of p.folders) {
    const prune = (d) => {
      let es;
      try {
        es = fs.readdirSync(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of es) if (e.isDirectory() && CACHE_SUBFOLDERS.has(e.name)) prune(path.join(d, e.name));
      try {
        if (fs.readdirSync(d).length === 0 && (CACHE_SUBFOLDERS.has(path.basename(d)) || d.endsWith(".cache"))) fs.rmdirSync(d);
      } catch {
        /* kept */
      }
    };
    prune(folder);
  }
  return { removed, failed };
}

export function defaultUserCache(env = process.env) {
  if (env.ANTT_CACHE_DIR && path.isAbsolute(env.ANTT_CACHE_DIR)) return env.ANTT_CACHE_DIR;
  if (env.XDG_CACHE_HOME && path.isAbsolute(env.XDG_CACHE_HOME)) return path.join(env.XDG_CACHE_HOME, "antt");
  return path.join(os.homedir(), ".cache", "antt");
}

export function defaultStateFile(roots, env = process.env) {
  const key = createHash("sha256").update(roots.map((r) => path.resolve(r)).sort().join("\0")).digest("hex").slice(0, 16);
  const base = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(os.homedir(), ".local", "state");
  return path.join(base, "antt-cache-check", `${key}.json`);
}

const USAGE = `usage: antt-cache-check [ROOT...] [--cache DIR]... [--user-cache] [--state FILE] [--no-record] [--clean] [--json]

Scans each ROOT (default: .) for AnTT checked files (.oantt), Bazel step caches (*.cache, *.dev.state/theorem.cache),
antt-project.json files and BUILD axioms lists, and reports checked files that are older than or inconsistent with
their sources, project files or allowed axioms. A Bazel workspace's bazel-out link is followed.

  --cache DIR     also scan this antt cache folder
  --user-cache    also scan antt's own cache ($ANTT_CACHE_DIR, $XDG_CACHE_HOME/antt or ~/.cache/antt)
  --state FILE    where the hashes of sources and allowed axioms are kept between runs
                  (default: $XDG_STATE_HOME/antt-cache-check/<hash of the roots>.json)
  --no-record     don't write the state file
  --clean         remove the cache artifacts of every folder with a stale or inconsistent file (default: dry run)
  --json          print JSON
exit status: 0 nothing stale, 1 something stale or inconsistent (with --clean: and not all removed), 2 usage`;

export function main(argv, env = process.env) {
  const roots = [];
  const caches = [];
  let doClean = false;
  let asJson = false;
  let record = true;
  let stateFile;
  let userCache = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--clean") doClean = true;
    else if (a === "--json") asJson = true;
    else if (a === "--no-record") record = false;
    else if (a === "--user-cache") userCache = true;
    else if (a === "--cache") caches.push(path.resolve(argv[++i] ?? ""));
    else if (a === "--state") stateFile = path.resolve(argv[++i] ?? "");
    else if (a === "-h" || a === "--help") {
      console.log(USAGE);
      return 0;
    } else if (a.startsWith("-")) {
      console.error(`unknown option ${a}\n${USAGE}`);
      return 2;
    } else roots.push(path.resolve(a));
  }
  if (!roots.length) roots.push(process.cwd());
  if (userCache) caches.push(defaultUserCache(env));
  stateFile ??= defaultStateFile(roots, env);
  let state;
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (state.version !== STATE_VERSION) state = undefined;
  } catch {
    state = undefined;
  }
  const scanned = scan(roots, { userCache: caches });
  const result = check(scanned, { state });
  const p = plan(scanned, result.findings);
  let cleaned;
  if (doClean) cleaned = clean(p);
  if (record) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(result.state, null, 2) + "\n");
  }
  const bad = result.findings.filter((f) => f.severity !== "info");
  const report = {
    roots,
    stateFile: record ? stateFile : undefined,
    firstRun: !state,
    libraries: scanned.projects.length,
    checkedFiles: scanned.artifacts.filter((a) => a.endsWith(".oantt")).length,
    cacheFolders: scanned.cacheRoots.length,
    changes: result.changes,
    findings: result.findings,
    wouldRemove: doClean ? undefined : p.remove,
    kept: p.keep,
    cleaned,
  };
  if (asJson) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`scanned ${roots.join(", ")}: ${report.libraries} AnTT libraries, ${report.checkedFiles} checked files, ${report.cacheFolders} cache folders`);
    if (report.firstRun)
      console.log(`first run: no earlier hashes, so changes before now show only through each file's own source hash${record ? `; recorded in ${stateFile}` : " (--no-record: nothing recorded)"}`);
    for (const c of result.changes) console.log(`change: ${c.kind} in ${c.library ?? c.project}`);
    for (const f of result.findings) console.log(`${f.severity.padEnd(12)} ${f.code.padEnd(24)} ${f.file ?? f.folder}\n${" ".repeat(13)}${f.detail}`);
    if (!result.findings.length) console.log("nothing stale found");
    if (doClean) {
      console.log(`removed ${cleaned.removed.length} cache files${cleaned.failed.length ? `, ${cleaned.failed.length} could not be removed` : ""}`);
      for (const f of cleaned.failed) console.log(`  not removed: ${f.file}: ${f.reason}`);
    } else if (p.remove.length) {
      console.log(`--clean would remove ${p.remove.length} cache files in ${p.folders.length} folders:`);
      for (const f of p.remove.slice(0, 50)) console.log(`  ${f}`);
      if (p.remove.length > 50) console.log(`  ... and ${p.remove.length - 50} more`);
    }
    if (p.keep.length) console.log(`left alone (not cache artifacts): ${p.keep.length} files, such as ${p.keep[0]}`);
    if (bad.length) console.log("then rebuild every step (for Bazel: `bazel clean` is the sure way)");
  }
  if (doClean) return bad.length && cleaned.failed.length ? 1 : 0;
  return bad.length ? 1 : 0;
}

const invoked = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname);
if (invoked) process.exitCode = main(process.argv.slice(2));
