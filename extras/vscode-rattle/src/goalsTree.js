// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

'use strict';

const vscode = require('vscode');

/**
 * The "Rattle Goals" view: one item per report (a function with open goals, or an error), with its
 * goals below it, and under each goal the facts that it may use.
 */
class GoalsProvider {
  constructor() {
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
    /** @type {{ report: any, file: string|undefined }[]} */
    this.shown = [];
  }

  /** @param {{ report: any, file: string|undefined }[]} shown */
  set(shown) {
    this.shown = shown;
    this._emitter.fire(undefined);
  }

  flatGoals() {
    const all = [];
    for (const entry of this.shown) {
      for (const goal of entry.report.goals) {
        all.push({ kind: 'goal', goal, report: entry.report, file: entry.file });
      }
    }
    return all;
  }

  getChildren(element) {
    if (!element) {
      return this.shown.map((entry) => ({ kind: 'report', report: entry.report, file: entry.file }));
    }
    if (element.kind === 'report') {
      const children = element.report.goals.map((goal) => ({ kind: 'goal', goal, report: element.report, file: element.file }));
      if (!children.length) {
        for (const line of element.report.details.filter((it) => it.trim())) {
          children.push({ kind: 'text', text: line, report: element.report, file: element.file });
        }
      }
      if (element.report.suggestion) {
        children.push({ kind: 'answer', report: element.report, file: element.file });
      }
      return children;
    }
    if (element.kind === 'goal') {
      return [
        ...element.goal.hints.map((text) => ({ kind: 'text', text: `-- ${text}`, report: element.report })),
        ...element.goal.known.map((text) => ({ kind: 'text', text, report: element.report })),
      ];
    }
    return [];
  }

  getTreeItem(element) {
    if (element.kind === 'report') {
      const report = element.report;
      const label = report.functionName ? `fn ${report.functionName}` : report.message;
      const collapsible = report.goals.length || report.details.some((it) => it.trim()) || report.suggestion
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None;
      const item = new vscode.TreeItem(label, collapsible);
      item.description = report.functionName
        ? `${report.goals.length} open goal${report.goals.length === 1 ? '' : 's'}`
        : report.place
          ? `${report.place.path}:${report.place.line}`
          : '';
      item.tooltip = report.message;
      item.iconPath = new vscode.ThemeIcon(report.functionName ? 'symbol-function' : 'error');
      item.command = this._open(element.file, report.place && report.place.line);
      return item;
    }
    if (element.kind === 'goal') {
      const goal = element.goal;
      const item = new vscode.TreeItem(
        goal.name,
        goal.known.length || goal.hints.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      );
      item.description = goal.claim;
      item.tooltip = new vscode.MarkdownString().appendCodeblock(
        [...goal.known, `goal ${goal.name}${goal.line ? `, line ${goal.line}` : ''} : ${goal.claim}`, ...goal.hints.map((h) => `-- ${h}`)].join('\n'),
        'antt',
      );
      item.iconPath = new vscode.ThemeIcon('target');
      item.contextValue = 'rattleGoal';
      item.command = this._open(element.file, goal.line);
      return item;
    }
    if (element.kind === 'answer') {
      const item = new vscode.TreeItem('Copy the declarations to paste in proofs/', vscode.TreeItemCollapsibleState.None);
      item.iconPath = new vscode.ThemeIcon('clippy');
      item.tooltip = new vscode.MarkdownString().appendCodeblock(element.report.suggestion, 'antt');
      item.command = { command: 'rattle.copyAnswer', title: 'Copy', arguments: [element] };
      return item;
    }
    const item = new vscode.TreeItem(element.text, vscode.TreeItemCollapsibleState.None);
    item.tooltip = element.text;
    return item;
  }

  _open(file, line) {
    if (!file) {
      return undefined;
    }
    const position = new vscode.Position(Math.max(0, (line || 1) - 1), 0);
    return {
      command: 'vscode.open',
      title: 'Open',
      arguments: [vscode.Uri.file(file), { selection: new vscode.Range(position, position) }],
    };
  }

  async reveal(element) {
    const command = this._open(element.file, element.goal && element.goal.line);
    if (command) {
      await vscode.commands.executeCommand(command.command, ...command.arguments);
    }
  }
}

module.exports = { GoalsProvider };
