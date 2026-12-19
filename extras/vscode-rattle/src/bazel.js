// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_MARKERS = ['MODULE.bazel', 'WORKSPACE.bazel', 'WORKSPACE', 'REPO.bazel'];
const BUILD_FILES = ['BUILD.bazel', 'BUILD'];

/** The nearest folder at or above `start` that holds one of `names`, below `limit` if given. */
function findUp(start, names, limit) {
  let dir = path.resolve(start);
  for (;;) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isFile(candidate)) {
        return { dir, file: candidate };
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir || (limit && dir === path.resolve(limit))) {
      return undefined;
    }
    dir = parent;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * The names of the rules in a BUILD file, those of `rattle_*` rules first. Any rule may stand for a crate,
 * since the repository's own tests use macros like `program_test` that make one.
 * @param {string} text
 * @returns {{ rule: string, name: string }[]}
 */
function ruleNames(text) {
  const found = [];
  const call = /(^|\n)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*([^)]*?)\bname\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = call.exec(text))) {
    if (m[2] === 'load') {
      continue;
    }
    found.push({ rule: m[2], name: m[4] });
  }
  const isCrate = (it) => /^rattle_(library|binary)$/.test(it.rule);
  const isRattle = (it) => it.rule.startsWith('rattle_');
  return [
    ...found.filter(isCrate),
    ...found.filter((it) => isRattle(it) && !isCrate(it)),
    ...found.filter((it) => !isRattle(it)),
  ];
}

/**
 * Finds the crate that a file belongs to: the nearest BUILD file above it and its workspace's root.
 * @param {string} file
 * @param {{ crate?: string }} [options]
 * @returns {{ workspaceRoot: string, packageDir: string, package: string, crate: string|undefined, buildFile: string }|undefined}
 */
function locate(file, options = {}) {
  const root = findUp(path.dirname(file), ROOT_MARKERS);
  const build = findUp(path.dirname(file), BUILD_FILES, root && root.dir);
  if (!build) {
    return undefined;
  }
  // A BUILD file at or above the root marker's folder still names a package of that root.
  const workspaceRoot = root ? root.dir : build.dir;
  const relative = path.relative(workspaceRoot, build.dir).split(path.sep).join('/');
  let crate = options.crate || undefined;
  if (!crate) {
    const names = ruleNames(fs.readFileSync(build.file, 'utf8'));
    const plain = names.find((it) => !it.name.includes('.')) || names[0];
    crate = plain && plain.name;
  }
  return {
    workspaceRoot,
    packageDir: build.dir,
    package: relative,
    crate,
    buildFile: build.file,
  };
}

/** Quotes a word for a POSIX shell. */
function shellQuote(word) {
  if (/^[A-Za-z0-9_\-.,/:=@%+]+$/.test(word)) {
    return word;
  }
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * Fills in a command template. `${package}`, `${crate}`, `${workspaceRoot}`, `${packageDir}`, `${file}`
 * and `${only}` (the `--only` prefix, quoted) are replaced. If a prefix is given and the template has
 * no `${only}`, ` -- --only PREFIX` is added, as GUIDE.md describes.
 * @param {string} template
 * @param {{ package: string, crate?: string, workspaceRoot: string, packageDir: string, file?: string, only?: string }} values
 */
function buildCommand(template, values) {
  const only = values.only && values.only.trim() ? values.only.trim() : '';
  const table = {
    package: values.package,
    crate: values.crate || '',
    workspaceRoot: values.workspaceRoot,
    packageDir: values.packageDir,
    file: values.file || '',
    only: only ? shellQuote(only) : '',
  };
  let command = template.replace(/\$\{(\w+)\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(table, key) ? table[key] : whole,
  );
  if (only && !template.includes('${only}')) {
    command += ` -- --only ${shellQuote(only)}`;
  }
  return command;
}

/**
 * Where a path that the compiler printed is on disk. Bazel's `.dev` script runs in the runfiles tree,
 * so paths are usually from the workspace's root (`tests/programs/vec/app/src/main.rt`), but a
 * direct `rattle` call prints what it was given. Returns undefined if no candidate exists.
 * @param {string} printed
 * @param {{ workspaceRoot?: string, packageDir?: string, cwd?: string }} bases
 */
function resolvePrinted(printed, bases) {
  const candidates = [];
  if (path.isAbsolute(printed)) {
    candidates.push(printed);
  }
  // Paths in another Bazel repository start with `../NAME/` in runfiles, and `external/NAME/` in the execroot.
  const stripped = printed.replace(/^(\.\.\/|external\/)[^/]+\//, '');
  for (const base of [bases.workspaceRoot, bases.cwd, bases.packageDir]) {
    if (!base) {
      continue;
    }
    candidates.push(path.join(base, printed));
    if (stripped !== printed) {
      candidates.push(path.join(base, stripped));
    }
  }
  if (bases.packageDir) {
    for (const folder of ['src', 'specs', 'proofs', 'lemmas']) {
      candidates.push(path.join(bases.packageDir, folder, printed));
    }
  }
  return candidates.find(isFile);
}

module.exports = { findUp, ruleNames, locate, buildCommand, resolvePrinted, shellQuote };
