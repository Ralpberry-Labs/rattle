// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

// Runs src/extension.js against a small stand-in for the `vscode` module: "Rattle: Check" with a
// command that prints a fixture, and then the diagnostics and the goals view that it leaves.

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

function fakeVscode(settings) {
  const commands = new Map();
  const published = new Map();
  const tree = {};
  class Range {
    constructor(a, b, c, d) {
      this.start = { line: a, character: b };
      this.end = { line: c, character: d };
    }
  }
  class Uri {
    constructor(fsPath) {
      this.fsPath = fsPath;
      this.scheme = 'file';
    }
    static file(p) {
      return new Uri(p);
    }
  }
  class EventEmitter {
    constructor() {
      this.event = () => ({ dispose() {} });
    }
    fire() {}
  }
  const disposable = { dispose() {} };
  const vscode = {
    Range,
    Uri,
    EventEmitter,
    Position: class {
      constructor(line, character) {
        this.line = line;
        this.character = character;
      }
    },
    Location: class {
      constructor(uri, range) {
        this.uri = uri;
        this.range = range;
      }
    },
    Diagnostic: class {
      constructor(range, message, severity) {
        Object.assign(this, { range, message, severity });
      }
    },
    DiagnosticRelatedInformation: class {
      constructor(location, message) {
        Object.assign(this, { location, message });
      }
    },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    StatusBarAlignment: { Left: 1 },
    ProgressLocation: { Notification: 15, Window: 10 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    TreeItem: class {
      constructor(label, collapsibleState) {
        Object.assign(this, { label, collapsibleState });
      }
    },
    ThemeIcon: class {
      constructor(id) {
        this.id = id;
      }
    },
    MarkdownString: class {
      appendCodeblock(text) {
        this.value = text;
        return this;
      }
    },
    window: {
      createOutputChannel: () => ({ clear() {}, append() {}, appendLine() {}, show() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      registerTreeDataProvider: (id, provider) => {
        tree.provider = provider;
        return disposable;
      },
      withProgress: (_options, task) => task({}, { onCancellationRequested() {} }),
      showErrorMessage: async (message) => {
        throw new Error(`unexpected error message: ${message}`);
      },
      showWarningMessage: async () => undefined,
      showInformationMessage: async () => undefined,
      activeTextEditor: undefined,
    },
    languages: {
      createDiagnosticCollection: () => ({
        clear: () => published.clear(),
        set: (uri, list) => published.set(uri.fsPath, list),
        dispose() {},
      }),
    },
    commands: {
      registerCommand: (id, fn) => {
        commands.set(id, fn);
        return disposable;
      },
      executeCommand: async () => undefined,
    },
    workspace: {
      getConfiguration: () => ({ get: (key) => settings[key] }),
      onDidSaveTextDocument: () => disposable,
    },
    env: { clipboard: { writeText: async () => undefined } },
  };
  return { vscode, commands, published, tree };
}

test('Rattle: Check publishes errors and goals from what the command prints', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rattle-ext-'));
  try {
    // A workspace like the one that tactic.txt was printed in.
    const app = path.join(dir, 'tests', 'prover', 'app');
    fs.mkdirSync(path.join(app, 'src'), { recursive: true });
    fs.mkdirSync(path.join(app, 'proofs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'MODULE.bazel'), '');
    fs.writeFileSync(path.join(app, 'BUILD.bazel'), 'rattle_library(name = "app")\n');
    fs.writeFileSync(path.join(app, 'src', 'lib.rt'), 'pub fn f(a: u8) -> u8 { a }\n');
    fs.writeFileSync(path.join(app, 'proofs', 'Lib.antt'), '\n');
    const fixture = path.join(__dirname, 'fixtures', 'tactic.txt');

    const settings = {
      'check.command': `cat '${fixture}'; echo '[ran ${'${package}'}:${'${crate}'}${'${only}'}]' >&2; exit 1`,
      'check.commandTemplate': 'bazel run //${package}:${crate}.dev',
      'check.cwd': '${workspaceRoot}',
      'check.only': 'f',
      'goals.severity': 'warning',
    };
    const fake = fakeVscode(settings);
    const original = Module._load;
    Module._load = function (request, ...rest) {
      return request === 'vscode' ? fake.vscode : original.call(this, request, ...rest);
    };
    let extension;
    try {
      delete require.cache[require.resolve('../src/extension')];
      extension = require('../src/extension');
      extension.activate({ subscriptions: [] });
    } finally {
      Module._load = original;
    }

    await fake.commands.get('rattle.check')(fake.vscode.Uri.file(path.join(app, 'src', 'lib.rt')));

    const lib = fake.published.get(path.join(app, 'src', 'lib.rt'));
    assert.ok(lib, 'diagnostics for src/lib.rt');
    const [report, ...goals] = lib;
    assert.equal(report.severity, 0);
    assert.match(report.message, /^`f` has goals that its tactic doesn't prove\ngoal overflow_add-result, line 12 : /);
    assert.deepEqual([report.range.start.line, report.range.start.character], [11, 0]);
    assert.equal(goals.length, 1, 'only the goal with a line gets its own diagnostic');
    assert.equal(goals[0].severity, 1);
    assert.equal(goals[0].code, 'overflow_add-result');
    assert.equal(goals[0].range.start.line, 11);
    assert.match(goals[0].message, /grind_qf: the goal does not follow/);

    const antt = fake.published.get(path.join(app, 'proofs', 'Lib.antt'));
    assert.equal(antt.length, 1);
    assert.deepEqual([antt[0].range.start.line, antt[0].range.start.character, antt[0].range.end.character], [4, 16, 26]);

    // The report with no place, and Bazel's line about a BUILD file that isn't here, go on the crate's BUILD file.
    const build = fake.published.get(path.join(app, 'BUILD.bazel'));
    assert.equal(build.length, 2);
    assert.match(build[1].message, /isn't on disk here/);

    // The goals view: one item per report, the goals under the first.
    const provider = fake.tree.provider;
    const top = provider.getChildren();
    assert.equal(top.length, 4);
    assert.equal(provider.getTreeItem(top[0]).label, 'fn f');
    assert.equal(provider.getTreeItem(top[0]).description, '2 open goals');
    const children = provider.getChildren(top[0]);
    assert.deepEqual(children.map((c) => c.kind), ['goal', 'goal', 'answer']);
    assert.equal(provider.getTreeItem(children[0]).description, '⟦half + a < 2 ^ 8⟧');
    assert.equal(provider.flatGoals().length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
