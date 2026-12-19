// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

const vscode = require('vscode');
const cp = require('child_process');
const path = require('path');
const fs = require('fs');
const { parseOutput, utf16Range } = require('./outputParser');
const { locate, buildCommand, resolvePrinted } = require('./bazel');
const { GoalsProvider } = require('./goalsTree');

/** @type {vscode.OutputChannel} */
let output;
/** @type {vscode.DiagnosticCollection} */
let diagnostics;
/** @type {GoalsProvider} */
let goals;
/** @type {cp.ChildProcess|undefined} */
let running;
/** @type {vscode.StatusBarItem} */
let status;

function activate(context) {
  output = vscode.window.createOutputChannel('Rattle');
  diagnostics = vscode.languages.createDiagnosticCollection('rattle');
  goals = new GoalsProvider();
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
  status.command = 'rattle.showGoals';

  context.subscriptions.push(
    output,
    diagnostics,
    status,
    vscode.window.registerTreeDataProvider('rattleGoals', goals),
    vscode.commands.registerCommand('rattle.check', (uri) => check(uri, undefined)),
    vscode.commands.registerCommand('rattle.checkOnly', async (uri) => {
      const prefix = await vscode.window.showInputBox({
        prompt: 'Check only the functions whose names start with',
        value: functionAtCursor() || '',
      });
      if (prefix !== undefined) {
        await check(uri, prefix);
      }
    }),
    vscode.commands.registerCommand('rattle.checkFunction', async () => {
      const name = functionAtCursor();
      if (!name) {
        vscode.window.showWarningMessage('Rattle: no `fn` above the cursor.');
        return;
      }
      await check(undefined, name);
    }),
    vscode.commands.registerCommand('rattle.showGoals', () => showGoals()),
    vscode.commands.registerCommand('rattle.stop', () => stop()),
    vscode.commands.registerCommand('rattle.clear', () => {
      diagnostics.clear();
      goals.set([]);
      status.hide();
    }),
    vscode.commands.registerCommand('rattle.copyAnswer', (item) => {
      const text = item && item.report && item.report.suggestion;
      if (text) {
        vscode.env.clipboard.writeText(text);
        vscode.window.showInformationMessage('Rattle: copied the declarations to paste in proofs/.');
      }
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      const config = vscode.workspace.getConfiguration('rattle', document.uri);
      if (config.get('check.runOnSave') && isRattleFile(document)) {
        check(document.uri, config.get('check.only') || undefined, { quiet: true });
      }
    }),
  );
}

function deactivate() {
  stop();
}

function isRattleFile(document) {
  if (document.languageId === 'rattle' || document.languageId === 'antt') {
    return true;
  }
  if (document.languageId === 'rust' && document.uri.scheme === 'file') {
    // A .rs file counts only in a crate whose BUILD file has a Rattle rule.
    const found = locate(document.uri.fsPath);
    return !!found && /\brattle_/.test(safeRead(found.buildFile));
  }
  return false;
}

function safeRead(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** The name of the nearest `fn` at or above the cursor. */
function functionAtCursor() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return undefined;
  }
  const document = editor.document;
  for (let line = editor.selection.active.line; line >= 0; line--) {
    const m = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(document.lineAt(line).text);
    if (m) {
      return m[1];
    }
  }
  return undefined;
}

function stop() {
  if (running) {
    try {
      if (process.platform !== 'win32' && running.pid) {
        process.kill(-running.pid, 'SIGTERM');
      } else {
        running.kill();
      }
    } catch {
      // It has already ended.
    }
    running = undefined;
  }
}

/**
 * Runs the check command for the crate of `uri` (or the active editor), and shows what it prints.
 * @param {vscode.Uri|undefined} uri
 * @param {string|undefined} only
 */
async function check(uri, only, { quiet = false } = {}) {
  const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
  if (!target || target.scheme !== 'file') {
    vscode.window.showWarningMessage('Rattle: open a file of a crate first.');
    return;
  }
  const config = vscode.workspace.getConfiguration('rattle', target);
  const found = locate(target.fsPath, { crate: config.get('check.crate') || undefined });
  const customCommand = (config.get('check.command') || '').trim();
  if (!found && !customCommand) {
    vscode.window.showErrorMessage('Rattle: no BUILD.bazel above this file, so no crate to check. Set rattle.check.command.');
    return;
  }
  const values = {
    package: found ? found.package : '',
    crate: found ? found.crate : '',
    workspaceRoot: found ? found.workspaceRoot : path.dirname(target.fsPath),
    packageDir: found ? found.packageDir : path.dirname(target.fsPath),
    file: target.fsPath,
    buildFile: found ? found.buildFile : undefined,
    only: only === undefined ? config.get('check.only') || '' : only,
  };
  if (!customCommand && !values.crate) {
    vscode.window.showErrorMessage(`Rattle: ${found.buildFile} names no rule. Set rattle.check.crate.`);
    return;
  }
  const command = buildCommand(customCommand || config.get('check.commandTemplate'), values);
  const cwd = (config.get('check.cwd') || '${workspaceRoot}')
    .replace('${workspaceRoot}', values.workspaceRoot)
    .replace('${packageDir}', values.packageDir);

  stop();
  output.clear();
  output.appendLine(`$ cd ${cwd} && ${command}`);
  if (!quiet || config.get('check.revealOutput')) {
    output.show(true);
  }
  status.text = '$(sync~spin) Rattle: checking';
  status.show();

  const started = Date.now();
  let text = '';
  const child = cp.spawn(command, {
    cwd,
    shell: config.get('check.shell') || true,
    detached: process.platform !== 'win32',
    env: { ...process.env, ...(config.get('check.env') || {}) },
  });
  running = child;

  const exit = await vscode.window.withProgress(
    {
      location: quiet ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
      title: `Rattle: checking ${values.crate || 'crate'}${values.only ? ` (--only ${values.only})` : ''}`,
      cancellable: true,
    },
    (_progress, token) =>
      new Promise((resolve) => {
        token.onCancellationRequested(() => stop());
        const take = (chunk) => {
          const piece = chunk.toString();
          text += piece;
          output.append(piece);
        };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        child.on('error', (error) => {
          output.appendLine(`\n${error.message}`);
          resolve({ code: -1 });
        });
        child.on('close', (code, signal) => resolve({ code, signal }));
      }),
  );
  if (running !== child) {
    // A newer check replaced this one, or it was stopped.
    if (exit.signal) {
      status.text = '$(circle-slash) Rattle: stopped';
    }
    return;
  }
  running = undefined;

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const parsed = parseOutput(text);
  const shown = publish(parsed, values, cwd, config);
  goals.set(shown);

  const goalCount = parsed.reports.reduce((sum, it) => sum + it.goals.length, 0);
  const errorCount = parsed.reports.length;
  output.appendLine(`\n[rattle] exit ${exit.code} after ${seconds} s: ${errorCount} error(s), ${goalCount} open goal(s)`);
  if (exit.code === 0 && errorCount === 0) {
    status.text = '$(check) Rattle: passes its trial';
  } else {
    status.text = `$(error) Rattle: ${errorCount} error(s), ${goalCount} goal(s)`;
    if (errorCount === 0 && !quiet) {
      vscode.window.showErrorMessage(`Rattle: the check exited with ${exit.code}. See the Rattle output.`, 'Show output').then(
        (choice) => choice && output.show(),
      );
    }
  }
}

/**
 * Turns parsed reports into diagnostics, and returns them with their files resolved for the tree.
 */
function publish(parsed, values, cwd, config) {
  diagnostics.clear();
  const goalSeverity = severityOf(config.get('goals.severity'));
  const bases = { workspaceRoot: values.workspaceRoot, packageDir: values.packageDir, cwd };
  /** @type {Map<string, vscode.Diagnostic[]>} */
  const byFile = new Map();
  const add = (file, diagnostic) => {
    if (!byFile.has(file)) {
      byFile.set(file, []);
    }
    byFile.get(file).push(diagnostic);
  };
  const resolve = (printed) => resolvePrinted(printed, bases);
  const shown = [];

  for (const report of parsed.reports) {
    const file = report.place ? resolve(report.place.path) : undefined;
    shown.push({ report, file });
    // A report with no place, or one in a file that isn't on disk, goes on the crate's BUILD file.
    const where = file || values.buildFile;
    const message = report.goals.length
      ? `${report.message}\n${report.goals.map((g) => `goal ${g.name}${g.line ? `, line ${g.line}` : ''} : ${g.claim}`).join('\n')}`
      : [report.message, ...report.details, ...report.notes.filter((n) => !n.place).map((n) => `note: ${n.message}`)].join('\n');
    if (where) {
      const unplaced = !file && report.place ? `\n(at ${report.place.path}:${report.place.line}:${report.place.column}, which isn't on disk here)` : '';
      const diagnostic = new vscode.Diagnostic(
        rangeOf(file ? report.place : undefined),
        message + unplaced,
        vscode.DiagnosticSeverity.Error,
      );
      diagnostic.source = 'rattle';
      if (report.functionName) {
        diagnostic.code = 'open-goals';
      }
      const related = [];
      for (const note of report.notes) {
        const noteFile = note.place && resolve(note.place.path);
        if (noteFile) {
          related.push(new vscode.DiagnosticRelatedInformation(new vscode.Location(vscode.Uri.file(noteFile), rangeOf(note.place)), note.message));
        }
      }
      diagnostic.relatedInformation = related;
      add(where, diagnostic);
    }

    // A goal's line is in its function's file.
    if (file && goalSeverity !== undefined) {
      for (const goal of report.goals) {
        if (!goal.line) {
          continue;
        }
        const range = new vscode.Range(goal.line - 1, 0, goal.line - 1, Number.MAX_SAFE_INTEGER);
        const hint = goal.hints.length ? `\n${goal.hints.join('\n')}` : '';
        const diagnostic = new vscode.Diagnostic(range, `open goal ${goal.name} : ${goal.claim}${hint}`, goalSeverity);
        diagnostic.source = 'rattle';
        diagnostic.code = goal.name;
        add(file, diagnostic);
      }
    }
  }
  for (const [file, list] of byFile) {
    diagnostics.set(vscode.Uri.file(file), list);
  }
  return shown;
}

function rangeOf(place) {
  if (!place) {
    return new vscode.Range(0, 0, 0, 0);
  }
  const { start, end } = utf16Range(place.lineText, place.column, place.length);
  return new vscode.Range(place.line - 1, start, place.line - 1, end);
}

function severityOf(name) {
  switch (name) {
    case 'error':
      return vscode.DiagnosticSeverity.Error;
    case 'warning':
      return vscode.DiagnosticSeverity.Warning;
    case 'information':
      return vscode.DiagnosticSeverity.Information;
    case 'hint':
      return vscode.DiagnosticSeverity.Hint;
    default:
      return undefined;
  }
}

async function showGoals() {
  await vscode.commands.executeCommand('rattleGoals.focus');
  const items = goals.flatGoals();
  if (!items.length) {
    vscode.window.showInformationMessage('Rattle: no open goals from the last check. Run "Rattle: Check" first.');
    return;
  }
  const picked = await vscode.window.showQuickPick(
    items.map((it) => ({
      label: `$(target) ${it.goal.name}`,
      description: it.report.functionName ? `in ${it.report.functionName}` : '',
      detail: it.goal.claim,
      it,
    })),
    { placeHolder: 'Open goals from the last check', matchOnDetail: true },
  );
  if (picked) {
    await goals.reveal(picked.it);
  }
}

module.exports = { activate, deactivate };
