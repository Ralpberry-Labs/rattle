// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/**
 * Finds AnTT lemmas and definitions by name, so that an agent copies a name and never guesses one.
 *
 * It reads the declarations that skills/rattle/SKILL.md greps for, `^ *((abbrev|unfoldable) )?pub NAME`,
 * plus `pub ruleset`, `pub data` and `pub record`, under rattle/logic, rattle/library/CRATE/{specs,proofs}
 * and antt/lib. Many of those files are symbolic links, so links are followed and each real file read once.
 */

import { promises as fs } from "node:fs";
import * as path from "node:path";

export interface Declaration {
  name: string;
  /** abbrev, unfoldable, ruleset, data, record, or plain */
  kind: string;
  /** The statement: what follows the name's `:`, up to the definition, on one line. */
  statement: string;
  /** The module to import it from, when it can be told from the folder. */
  module?: string;
  file: string;
  line: number;
}

export function defaultRoots(repo: string): string[] {
  return [path.join(repo, "rattle", "logic"), path.join(repo, "rattle", "library"), path.join(repo, "antt", "lib")];
}

async function antFiles(roots: string[]): Promise<string[]> {
  const seen = new Set<string>();
  const files: string[] = [];
  async function walk(dir: string, depth: number) {
    if (depth > 30) return;
    let real: string;
    try {
      real = await fs.realpath(dir);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === "node_modules" || e.name === ".git" || e.name.startsWith("bazel-")) continue;
      const p = path.join(dir, e.name);
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try {
          const st = await fs.stat(p);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) await walk(p, depth + 1);
      else if (isFile && e.name.endsWith(".antt")) {
        const r = await fs.realpath(p).catch(() => p);
        if (!seen.has(r)) {
          seen.add(r);
          files.push(p);
        }
      }
    }
  }
  for (const r of roots) await walk(r, 0);
  return files.sort();
}

const projectCache = new Map<string, { name: string; src: string } | null>();

async function projectOf(dir: string): Promise<{ root: string; name: string; src: string } | undefined> {
  let d = dir;
  for (let n = 0; n < 20; n++) {
    let p = projectCache.get(d);
    if (p === undefined) {
      try {
        const json = JSON.parse(await fs.readFile(path.join(d, "antt-project.json"), "utf8"));
        p = typeof json.name === "string" ? { name: json.name, src: typeof json.src === "string" ? json.src : "src" } : null;
      } catch {
        p = null;
      }
      projectCache.set(d, p);
    }
    if (p) return { root: d, ...p };
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

function dotted(rel: string): string[] {
  const parts = rel.replace(/\.antt$/, "").split(path.sep);
  if (parts[parts.length - 1] === "Lib") parts.pop();
  return parts;
}

/** The module name of a file: `Rattle.CRATE.specs.X`, `Rattle.CRATE.crate.proofs.X`, or a library's `NAME.Path`. */
export async function moduleOf(file: string, repo?: string): Promise<string | undefined> {
  if (repo) {
    const lib = path.join(repo, "rattle", "library");
    const rel = path.relative(lib, file);
    if (!rel.startsWith("..")) {
      const [crate, folder, ...rest] = rel.split(path.sep);
      if (folder === "specs") return ["Rattle", crate, "specs", ...dotted(rest.join(path.sep))].join(".");
      if (folder === "proofs") return ["Rattle", crate, "crate", "proofs", ...dotted(rest.join(path.sep))].join(".");
    }
  }
  const proj = await projectOf(path.dirname(file));
  if (!proj) return undefined;
  const rel = path.relative(path.join(proj.root, proj.src), file);
  if (rel.startsWith("..")) return undefined;
  return [proj.name, ...dotted(rel)].filter(Boolean).join(".");
}

const DECL = /^\s*(?:(abbrev|unfoldable)\s+)?pub\s+(?:(ruleset|data|record|axiom)\s+)?([^\s:({⦃]+)\s*(.*)$/u;

export function declarationsIn(text: string, file: string): Declaration[] {
  const lines = text.split("\n");
  const out: Declaration[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = DECL.exec(lines[i]);
    if (!m) continue;
    const name = m[3];
    if (["from", "use", "mod", "import", "open"].includes(name)) continue;
    let statement = m[4];
    // A statement may go on below, until the definition's own lines or a blank line.
    const indent = /^\s*/.exec(lines[i])![0].length;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const l = lines[j];
      if (!l.trim()) break;
      const ind = /^\s*/.exec(l)![0].length;
      if (ind <= indent) break;
      statement += " " + l.trim();
    }
    statement = statement.replace(/\s+/g, " ").trim();
    if (m[2] === "ruleset") statement = statement.replace(/^=\s*/, "= ");
    out.push({ name, kind: m[2] ?? m[1] ?? "plain", statement, file, line: i + 1 });
  }
  return out;
}

export interface LemmaIndex {
  repo: string;
  declarations: Declaration[];
}

let cached: { key: string; index: LemmaIndex } | undefined;

export async function buildIndex(repo: string, roots = defaultRoots(repo)): Promise<LemmaIndex> {
  const key = roots.join("\0");
  if (cached && cached.key === key) return cached.index;
  const files = await antFiles(roots);
  const declarations: Declaration[] = [];
  for (const f of files) {
    const text = await fs.readFile(f, "utf8").catch(() => "");
    const mod = await moduleOf(f, repo);
    for (const d of declarationsIn(text, path.relative(repo, f))) declarations.push(mod ? { ...d, module: mod } : d);
  }
  const index = { repo, declarations };
  cached = { key, index };
  return index;
}

export interface FindOptions {
  /** A regular expression instead of words. */
  regex?: boolean;
  /** Search the statements too, not just the names. */
  inStatements?: boolean;
  limit?: number;
}

/**
 * Words match a name if each word is in it (case-insensitive); with `inStatements`, in the name or statement.
 * Exact names come first, then names that start with the query, then the shortest.
 */
export function findIn(index: LemmaIndex, query: string, opts: FindOptions = {}): { total: number; results: Declaration[] } {
  const limit = opts.limit ?? 40;
  let test: (d: Declaration) => boolean;
  if (opts.regex) {
    const re = new RegExp(query, "u");
    test = (d) => re.test(d.name) || (!!opts.inStatements && re.test(d.statement));
  } else {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    test = (d) => {
      const hay = (opts.inStatements ? `${d.name} ${d.statement}` : d.name).toLowerCase();
      return words.every((w) => hay.includes(w));
    };
  }
  const q = query.trim();
  const hits = index.declarations.filter(test);
  const rank = (d: Declaration) => (d.name === q ? 0 : d.name.startsWith(q) ? 1 : 2);
  hits.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name));
  return { total: hits.length, results: hits.slice(0, limit) };
}
