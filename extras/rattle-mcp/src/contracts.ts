// Copyright 2026 The rattle-mcp authors
// SPDX-License-Identifier: Apache-2.0

/**
 * A tolerant scanner for the contracts in Rattle (.rt) files.
 *
 * It is not a parser. It masks comments and string literals, matches brackets, and walks
 * items at the top of a file and inside `mod`, `impl`, `trait` and `extern` blocks. Function
 * bodies are skipped whole, so closures' clauses and `prove!` claims are not reported.
 *
 * The clause forms come from rattle/docs/REFERENCE.md ("Contracts", "Each clause"):
 * `requires`, `ensures` (each with an optional name, `io` or `*`), `total_if`,
 * `panics_only_if`, `canceled`, `always io`, `spec`, and `ghost NAME: { T }` parameters.
 * A type's invariant is its `ghost NAME: { .. }` fields ("Invariants and models").
 */

import { promises as fs } from "node:fs";
import * as path from "node:path";

export const CLAUSE_KEYWORDS = new Set([
  "requires",
  "ensures",
  "total_if",
  "panics_only_if",
  "canceled",
  "always",
  "spec",
  "ghost",
]);

const MODIFIERS = new Set(["pub", "unsafe", "async", "default", "asm", "safe", "final"]);

export interface Clause {
  /** requires, ensures, total_if, panics_only_if, canceled, always, spec, ghost */
  kind: string;
  /** `ensures hit { .. }` has the name `hit`. A ghost parameter has its name here. */
  name?: string;
  /** `io` in `requires io { .. }`, or `*` in `requires* { .. }` */
  modifier?: string;
  /** The AnTT text between the braces, trimmed. */
  text: string;
  line: number;
}

export interface Invariant {
  /** The ghost field's name. For an enum, `Variant.name`. */
  name: string;
  text: string;
  line: number;
}

export interface ContractItem {
  kind: "fn" | "struct" | "enum" | "union" | "ghost";
  name: string;
  /** The enclosing `mod`, `impl` and `trait` headers, outermost first, joined by ` / `. */
  container?: string;
  file: string;
  line: number;
  /** The text from the first modifier through the return type and `where`, on one line. */
  signature: string;
  attributes: string[];
  doc?: string;
  clauses: Clause[];
  /** For a struct or an enum: its ghost fields. */
  invariants?: Invariant[];
  /** For a fn: whether it has a body (a trait method or extern declaration may not). */
  hasBody?: boolean;
}

export interface FileContracts {
  file: string;
  /** `#![...]` attributes, such as `#![targets("x86_64-linux")]`. */
  crateAttributes: string[];
  /** The text of each `ghost { .. };` import block. */
  ghostImports: string[];
  items: ContractItem[];
}

export interface CrateContracts {
  root: string;
  files: FileContracts[];
  /** Loop invariants and measures from proofs/Invariants.antt, by the function's AnTT name. */
  proofInvariants?: Record<string, Record<string, string>>;
}

/** Replace comments and the insides of string and char literals by spaces, keeping offsets and newlines. */
export function mask(src: string): string {
  const out = src.split("");
  const n = src.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      let j = i;
      while (j < n && src[j] !== "\n") j++;
      blank(i, j);
      i = j;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (src[j] === "/" && src[j + 1] === "*") {
          depth++;
          j += 2;
        } else if (src[j] === "*" && src[j + 1] === "/") {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j);
      i = j;
    } else if (
      (c === "r" || (c === "b" && next === "r")) &&
      /^b?r#*"/.test(src.slice(i, i + 40)) &&
      !/[A-Za-z0-9_]/.test(src[i - 1] ?? "")
    ) {
      const m = /^b?r(#*)"/.exec(src.slice(i, i + 40))!;
      const close = '"' + m[1];
      const start = i + m[0].length;
      const end = src.indexOf(close, start);
      const stop = end < 0 ? n : end;
      blank(start, stop);
      i = stop + close.length;
    } else if (c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
    } else if (c === "'") {
      // A char literal, or else a lifetime, a label or a prime in an AnTT name.
      const lit = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)|[^\\'\n])'/u.exec(src.slice(i, i + 16));
      if (lit && !/[A-Za-z0-9_]/.test(src[i - 1] ?? "")) {
        blank(i + 1, i + lit[0].length - 1);
        i += lit[0].length;
      } else i++;
    } else i++;
  }
  return out.join("");
}

const OPEN: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set([")", "]", "}"]);

class Scanner {
  readonly m: string;
  readonly lineStarts: number[];
  constructor(
    readonly src: string,
    readonly file: string,
  ) {
    this.m = mask(src);
    this.lineStarts = [0];
    for (let k = 0; k < src.length; k++) if (src[k] === "\n") this.lineStarts.push(k + 1);
  }

  line(offset: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  skipWs(i: number, end: number): number {
    while (i < end && /\s/.test(this.m[i])) i++;
    return i;
  }

  word(i: number): string | undefined {
    const w = /^\$?[A-Za-z_][A-Za-z0-9_]*/.exec(this.m.slice(i, i + 80));
    return w?.[0];
  }

  /** The offset just past the bracket that closes the one at `i`, or `end` if there is none. */
  matching(i: number, end: number): number {
    const stack: string[] = [OPEN[this.m[i]]];
    let j = i + 1;
    while (j < end && stack.length) {
      const c = this.m[j];
      if (OPEN[c]) stack.push(OPEN[c]);
      else if (CLOSE.has(c)) {
        // Tolerate a stray closer: pop until it fits.
        while (stack.length && stack[stack.length - 1] !== c) stack.pop();
        stack.pop();
      }
      j++;
    }
    return j;
  }

  /** Past a `<..>`, counting nested angles and skipping `->` and `=>`; brackets inside are matched. */
  matchingAngle(i: number, end: number): number {
    let depth = 0;
    let j = i;
    while (j < end) {
      const c = this.m[j];
      if (OPEN[c]) {
        j = this.matching(j, end);
        continue;
      }
      if (c === "<") depth++;
      else if (c === ">" && this.m[j - 1] !== "-" && this.m[j - 1] !== "=") {
        depth--;
        if (depth === 0) return j + 1;
      } else if (c === ";" || c === "}") return j;
      j++;
    }
    return j;
  }

  /** Past the next `;` at depth 0, or to the end of the scope. */
  toSemicolon(i: number, end: number): number {
    let j = i;
    while (j < end) {
      const c = this.m[j];
      if (OPEN[c]) {
        j = this.matching(j, end);
        continue;
      }
      if (c === ";") return j + 1;
      if (CLOSE.has(c)) return j;
      j++;
    }
    return j;
  }

  text(from: number, to: number): string {
    return this.src.slice(from, to);
  }

  oneLine(from: number, to: number): string {
    // Collapse layout, but keep the original text (with its comments masked out).
    return this.m.slice(from, to).replace(/\s+/g, " ").trim();
  }

  doc(itemStart: number): string | undefined {
    const lines: string[] = [];
    let ln = this.line(itemStart) - 2; // the line above, 0-based
    while (ln >= 0) {
      const s = this.src.slice(this.lineStarts[ln], (this.lineStarts[ln + 1] ?? this.src.length + 1) - 1).trim();
      if (s.startsWith("///")) lines.unshift(s.replace(/^\/\/\/ ?/, ""));
      else if (s.startsWith("#[") || s === "") {
        if (s === "" && lines.length) break;
        if (s === "") break;
      } else break;
      ln--;
    }
    return lines.length ? lines.join("\n") : undefined;
  }
}

export function scanSource(src: string, file: string): FileContracts {
  const s = new Scanner(src, file);
  const result: FileContracts = { file, crateAttributes: [], ghostImports: [], items: [] };
  scope(s, 0, src.length, [], result);
  result.items.sort((a, b) => a.line - b.line);
  return result;
}

function scope(s: Scanner, start: number, end: number, containers: string[], out: FileContracts) {
  let i = start;
  while (i < end) {
    i = s.skipWs(i, end);
    if (i >= end) break;
    const itemStart = i;
    const attributes: string[] = [];
    while (s.m.startsWith("#[", i) || s.m.startsWith("#![", i)) {
      const inner = s.m[i + 1] === "!";
      const open = i + (inner ? 2 : 1);
      const close = s.matching(open, end);
      const text = s.text(i, close).replace(/\s+/g, " ");
      if (inner) out.crateAttributes.push(text);
      else attributes.push(text);
      i = s.skipWs(close, end);
    }
    if (i >= end) break;
    const c = s.m[i];
    if (c === ";" ) {
      i++;
      continue;
    }
    if (CLOSE.has(c)) {
      i++;
      continue;
    }
    if (OPEN[c]) {
      const close = s.matching(i, end);
      // In a macro's body, `$( .. )*` and an arm's `{ .. }` after `=>` hold items.
      if (s.m[i - 1] === "$" || containers.some((x) => x.startsWith("macro_rules!"))) scope(s, i + 1, close - 1, containers, out);
      i = close;
      continue;
    }
    if ((c === "$" && !/[A-Za-z_]/.test(s.m[i + 1] ?? "")) || (c === "=" && s.m[i + 1] === ">")) {
      i += c === "$" ? 1 : 2;
      continue;
    }
    const declStart = i;
    // Modifiers.
    let j = i;
    let externBlock = false;
    for (;;) {
      j = s.skipWs(j, end);
      const w = s.word(j);
      if (!w) break;
      if (w.startsWith("$") && s.m[s.skipWs(j + w.length, end)] !== "!") {
        // A macro's fragment, such as `$vis` before `fn`.
        j += w.length;
        continue;
      }
      if (MODIFIERS.has(w)) {
        j += w.length;
        j = s.skipWs(j, end);
        if (w === "pub" && s.m[j] === "(") j = s.matching(j, end);
        continue;
      }
      if (w === "const") {
        const after = s.skipWs(j + w.length, end);
        const nw = s.word(after);
        if (nw && ["fn", "unsafe", "async", "extern"].includes(nw)) {
          j = after;
          continue;
        }
        break;
      }
      if (w === "extern") {
        let k = s.skipWs(j + w.length, end);
        if (s.m[k] === '"') {
          k = s.m.indexOf('"', k + 1) + 1;
          k = s.skipWs(k, end);
        }
        if (s.m[k] === "{") {
          externBlock = true;
          j = k;
          break;
        }
        const nw = s.word(k);
        if (nw === "crate") break;
        j = k;
        continue;
      }
      break;
    }
    if (externBlock) {
      const close = s.matching(j, end);
      scope(s, j + 1, close - 1, [...containers, s.oneLine(declStart, j)], out);
      i = close;
      continue;
    }
    const kw = s.word(j);
    if (!kw) {
      // Punctuation between items, as a macro's `)*` or `?`: step over it.
      i = j + 1;
      continue;
    }
    switch (kw) {
      case "fn":
        i = fnItem(s, itemStart, declStart, j, end, attributes, containers, out);
        break;
      case "impl":
      case "trait": {
        let k = j + kw.length;
        while (k < end && s.m[k] !== "{" && s.m[k] !== ";") {
          if (s.m[k] === "<") {
            k = s.matchingAngle(k, end);
            continue;
          }
          if (s.m[k] === "(" || s.m[k] === "[") {
            k = s.matching(k, end);
            continue;
          }
          k++;
        }
        if (s.m[k] === ";") {
          i = k + 1;
          break;
        }
        const header = s.oneLine(declStart, k);
        const close = s.matching(k, end);
        scope(s, k + 1, close - 1, [...containers, header], out);
        i = close;
        break;
      }
      case "mod": {
        const k = s.skipWs(j + 3, end);
        const name = s.word(k) ?? "_";
        let b = s.skipWs(k + name.length, end);
        if (s.m[b] === "{") {
          const close = s.matching(b, end);
          scope(s, b + 1, close - 1, [...containers, `mod ${name}`], out);
          i = close;
        } else i = s.toSemicolon(b, end);
        break;
      }
      case "struct":
      case "enum":
      case "union":
        i = typeItem(s, itemStart, declStart, j, kw, end, attributes, containers, out);
        break;
      case "ghost":
        i = ghostItem(s, itemStart, declStart, j, end, attributes, containers, out);
        break;
      case "macro_rules": {
        let k = j + kw.length;
        while (k < end && !OPEN[s.m[k]]) k++;
        const name = /!\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(s.m.slice(j, k))?.[1] ?? "?";
        const close = s.matching(k, end);
        scope(s, k + 1, close - 1, [...containers, `macro_rules! ${name}`], out);
        k = close;
        k = s.skipWs(k, end);
        if (s.m[k] === ";") k++;
        i = k;
        break;
      }
      default: {
        // A macro call at item level, such as `foo! { .. }` or `std::thread_local! { .. }`.
        let k = s.skipWs(j + kw.length, end);
        while (s.m.startsWith("::", k)) {
          const seg = s.word(s.skipWs(k + 2, end));
          if (!seg) break;
          k = s.skipWs(s.skipWs(k + 2, end) + seg.length, end);
        }
        if (s.m[k] === "!") {
          let b = s.skipWs(k + 1, end);
          const w = s.word(b);
          if (w) b = s.skipWs(b + w.length, end);
          if (OPEN[s.m[b]]) {
            b = s.matching(b, end);
            const after = s.skipWs(b, end);
            i = s.m[after] === ";" ? after + 1 : b;
          } else i = s.toSemicolon(b, end);
        } else if (["use", "type", "static", "const", "let", "crate"].includes(kw)) i = s.toSemicolon(j, end);
        // Any other word, as in a statement of a body: step over it alone.
        else i = j + kw.length;
      }
    }
    if (i <= itemStart) i = itemStart + 1;
  }
}

function fnItem(
  s: Scanner,
  itemStart: number,
  declStart: number,
  j: number,
  end: number,
  attributes: string[],
  containers: string[],
  out: FileContracts,
): number {
  let k = s.skipWs(j + 2, end);
  const name = s.word(k) ?? "?";
  k += name.length;
  k = s.skipWs(k, end);
  if (s.m[k] === "<") k = s.matchingAngle(k, end);
  k = s.skipWs(k, end);
  if (s.m[k] === "(") k = s.matching(k, end);
  const clauses: Clause[] = [];
  let signatureEnd = -1;
  let hasBody = false;
  let inWhere = false;
  let last = "";
  while (k < end) {
    k = s.skipWs(k, end);
    if (k >= end) break;
    const c = s.m[k];
    const w = s.word(k);
    if (w && CLAUSE_KEYWORDS.has(w) && !/[A-Za-z0-9_.]/.test(s.m[k - 1] ?? "")) {
      if (signatureEnd < 0) signatureEnd = k;
      const clauseStart = k;
      let p = k + w.length;
      let modifier: string | undefined;
      let name: string | undefined;
      if (s.m[p] === "*") {
        modifier = "*";
        p++;
      }
      // Words, then a `:` for a ghost parameter, up to the brace.
      for (;;) {
        p = s.skipWs(p, end);
        const ww = s.word(p);
        if (ww) {
          if (ww === "io" && !modifier) modifier = "io";
          else name = ww;
          p += ww.length;
          continue;
        }
        if (s.m[p] === ":") {
          p++;
          continue;
        }
        break;
      }
      if (s.m[p] !== "{") {
        // Not a clause after all; step past the word.
        k = clauseStart + w.length;
        continue;
      }
      const close = s.matching(p, end);
      clauses.push({
        kind: w,
        ...(name ? { name } : {}),
        ...(modifier ? { modifier } : {}),
        text: dedent(s.text(p + 1, close - 1)),
        line: s.line(clauseStart),
      });
      k = close;
      last = "}";
      continue;
    }
    if (w === "where") {
      if (signatureEnd >= 0) break;
      inWhere = true;
      k += w.length;
      last = "where";
      continue;
    }
    if (c === "{") {
      // In a `where`, a brace after an operator belongs to a bound, as in `where n >= { m + 1 }`.
      if (inWhere && signatureEnd < 0 && /^[=+*]$/.test(last)) {
        k = s.matching(k, end);
        last = "}";
        continue;
      }
      if (signatureEnd < 0) signatureEnd = k;
      hasBody = true;
      const bodyStart = k;
      k = s.matching(k, end);
      // A body may hold items of its own, such as a helper `fn` with its contract.
      if (/\b(fn|struct|enum|impl|trait|mod)\s/.test(s.m.slice(bodyStart + 1, k - 1)))
        scope(s, bodyStart + 1, k - 1, [...containers, `fn ${name}`], out);
      break;
    }
    if (c === ";") {
      if (signatureEnd < 0) signatureEnd = k;
      k++;
      break;
    }
    if (c === "(" || c === "[") {
      k = s.matching(k, end);
      last = ")";
      continue;
    }
    if (c === "<") {
      k = s.matchingAngle(k, end);
      last = ">";
      continue;
    }
    if (CLOSE.has(c)) break;
    if (w) {
      k += w.length;
      last = w;
    } else {
      last = c === "-" && s.m[k + 1] === ">" ? "->" : c;
      k += last.length;
    }
  }
  if (signatureEnd < 0) signatureEnd = k;
  out.items.push({
    kind: "fn",
    name,
    ...(containers.length ? { container: containers.join(" / ") } : {}),
    file: s.file,
    line: s.line(declStart),
    signature: s.oneLine(declStart, signatureEnd),
    attributes,
    ...withDoc(s.doc(itemStart)),
    clauses,
    hasBody,
  });
  return k;
}

function typeItem(
  s: Scanner,
  itemStart: number,
  declStart: number,
  j: number,
  kw: "struct" | "enum" | "union",
  end: number,
  attributes: string[],
  containers: string[],
  out: FileContracts,
): number {
  let k = s.skipWs(j + kw.length, end);
  const name = s.word(k) ?? "?";
  k += name.length;
  // Up to the body: `{`, `(` or `;`, past generics and `where`.
  while (k < end && s.m[k] !== "{" && s.m[k] !== "(" && s.m[k] !== ";") {
    if (s.m[k] === "<") {
      k = s.matchingAngle(k, end);
      continue;
    }
    k++;
  }
  const signature = s.oneLine(declStart, k);
  const invariants: Invariant[] = [];
  let close = k + 1;
  if (s.m[k] === "{" || s.m[k] === "(") {
    close = s.matching(k, end);
    collectGhostFields(s, k + 1, close - 1, kw === "enum", invariants);
    const after = s.skipWs(close, end);
    if (s.m[after] === ";") close = after + 1;
  }
  out.items.push({
    kind: kw,
    name,
    ...(containers.length ? { container: containers.join(" / ") } : {}),
    file: s.file,
    line: s.line(declStart),
    signature,
    attributes,
    ...withDoc(s.doc(itemStart)),
    clauses: [],
    invariants,
  });
  return close;
}

function collectGhostFields(s: Scanner, from: number, to: number, isEnum: boolean, into: Invariant[]) {
  // Variant bodies of an enum are nested braces; record which variant a field is in.
  const re = /\bghost\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*\{/g;
  const body = s.m.slice(from, to);
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const brace = from + m.index + m[0].length - 1;
    const close = s.matching(brace, to + 1);
    let label = m[1];
    if (isEnum) {
      // The nearest `Variant {` that opens before this field and is still open.
      const before = s.m.slice(from, from + m.index);
      let depth = 0;
      let variant: string | undefined;
      for (let p = before.length - 1; p >= 0; p--) {
        const ch = before[p];
        if (ch === "}") depth++;
        else if (ch === "{") {
          if (depth === 0) {
            const v = /([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(before.slice(0, p));
            variant = v?.[1];
            break;
          }
          depth--;
        }
      }
      if (variant) label = `${variant}.${m[1]}`;
    }
    into.push({ name: label, text: dedent(s.text(brace + 1, close - 1)), line: s.line(from + m.index) });
    re.lastIndex = close - from;
  }
}

function ghostItem(
  s: Scanner,
  itemStart: number,
  declStart: number,
  j: number,
  end: number,
  attributes: string[],
  containers: string[],
  out: FileContracts,
): number {
  let k = s.skipWs(j + 5, end);
  if (s.m[k] === "{") {
    const close = s.matching(k, end);
    out.ghostImports.push(dedent(s.text(k + 1, close - 1)));
    const after = s.skipWs(close, end);
    return s.m[after] === ";" ? after + 1 : close;
  }
  const name = s.word(k) ?? "?";
  const stop = s.toSemicolon(k, end);
  out.items.push({
    kind: "ghost",
    name,
    ...(containers.length ? { container: containers.join(" / ") } : {}),
    file: s.file,
    line: s.line(declStart),
    signature: s.oneLine(declStart, stop).replace(/;$/, ""),
    attributes,
    ...withDoc(s.doc(itemStart)),
    clauses: [],
  });
  return stop;
}

function withDoc(doc: string | undefined) {
  return doc ? { doc } : {};
}

function dedent(text: string): string {
  const lines = text.replace(/^\s*\n/, "").replace(/\s+$/, "").split("\n");
  if (lines.length === 1) return lines[0].trim();
  const indents = lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length);
  const cut = Math.min(...indents);
  return lines.map((l) => l.slice(cut)).join("\n");
}

const SKIP_DIRS = new Set(["node_modules", ".git", "target", "dist"]);

/** Every .rt file under `root` (or `root` itself), sorted, with no `bazel-*` output links. */
export async function rtFiles(root: string): Promise<string[]> {
  const st = await fs.stat(root);
  if (st.isFile()) return [root];
  const found: string[] = [];
  const seen = new Set<string>();
  async function walk(dir: string) {
    const real = await fs.realpath(dir);
    if (seen.has(real)) return;
    seen.add(real);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith("bazel-")) continue;
      const p = path.join(dir, e.name);
      let isDir = e.isDirectory();
      let isFile = e.isFile();
      if (e.isSymbolicLink()) {
        try {
          const t = await fs.stat(p);
          isDir = t.isDirectory();
          isFile = t.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) await walk(p);
      else if (isFile && e.name.endsWith(".rt")) found.push(p);
    }
  }
  await walk(root);
  return found.sort();
}

/**
 * The records of proofs/Invariants.antt, as `NAME = record { field = text; .. }`. Tolerant:
 * a field's text runs to the next `;` at bracket depth 0 inside the record.
 */
export function scanInvariantsFile(text: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  const re = /^([^\s:][^\s]*)((?:[ \t]+[^\s=]+)*)[ \t]*=[ \t]*record[ \t]*\{/gmu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const name = m[1];
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let k = open;
    for (; k < text.length; k++) {
      const ch = text[k];
      if (ch === "{" || ch === "(" || ch === "[") depth++;
      else if (ch === "}" || ch === ")" || ch === "]") {
        depth--;
        if (depth === 0) break;
      }
    }
    const body = text.slice(open + 1, k);
    const fields: Record<string, string> = {};
    let d = 0;
    let startField = 0;
    const parts: string[] = [];
    for (let p = 0; p < body.length; p++) {
      const ch = body[p];
      if ("{([".includes(ch)) d++;
      else if ("})]".includes(ch)) d--;
      else if (ch === ";" && d === 0) {
        parts.push(body.slice(startField, p));
        startField = p + 1;
      }
    }
    parts.push(body.slice(startField));
    for (const part of parts) {
      const eq = /^\s*([^\s=]+)\s*=\s*([\s\S]*)$/u.exec(part);
      if (eq && eq[2].trim()) fields[eq[1]] = eq[2].replace(/\s+/g, " ").trim();
    }
    result[name] = fields;
    re.lastIndex = k;
  }
  return result;
}

/** Contracts of one .rt file, or of every .rt file under a crate's folder (with its proofs/Invariants.antt). */
export async function listContracts(target: string): Promise<CrateContracts> {
  const files = await rtFiles(target);
  const st = await fs.stat(target);
  const root = st.isFile() ? path.dirname(target) : target;
  const result: CrateContracts = { root, files: [] };
  for (const file of files) {
    const src = await fs.readFile(file, "utf8");
    result.files.push(scanSource(src, path.relative(root, file) || path.basename(file)));
  }
  // A crate's folder, or the src/ folder of one.
  for (const dir of [root, path.dirname(root)]) {
    const inv = path.join(dir, "proofs", "Invariants.antt");
    try {
      const text = await fs.readFile(inv, "utf8");
      result.proofInvariants = scanInvariantsFile(text);
      break;
    } catch {
      /* none */
    }
  }
  return result;
}

/** A short count of what was found, for tests and summaries. */
export function countItems(c: CrateContracts) {
  let fns = 0;
  let clauses = 0;
  let types = 0;
  let invariants = 0;
  for (const f of c.files)
    for (const it of f.items) {
      if (it.kind === "fn") fns++;
      if (it.kind === "struct" || it.kind === "enum" || it.kind === "union") types++;
      clauses += it.clauses.length;
      invariants += it.invariants?.length ?? 0;
    }
  return { files: c.files.length, fns, types, clauses, invariants };
}
