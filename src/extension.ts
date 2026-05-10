'use strict';

import * as vscode from 'vscode';
import { JsonTreeProvider } from './json/jsonTree';

export function activate(context: vscode.ExtensionContext): void {
	const jsonTreeProvider = new JsonTreeProvider(context);
	const jsonTreeView = vscode.window.createTreeView('jsonTree', {
		treeDataProvider: jsonTreeProvider,
		showCollapseAll: true
	});

	context.subscriptions.push(
		jsonTreeProvider,
		jsonTreeView,
		vscode.commands.registerCommand('jsonTree.refresh', () => jsonTreeProvider.refresh()),
		vscode.commands.registerCommand('jsonTree.refreshNode', (offset?: number) => jsonTreeProvider.refresh(offset)),
		vscode.commands.registerCommand('jsonTree.renameNode', (offset?: number) => jsonTreeProvider.rename(offset)),
		vscode.commands.registerCommand('jsonTree.openSelection', (range: vscode.Range) => jsonTreeProvider.select(range))
	);
}

export function deactivate(): void {
	// VS Code disposes subscriptions registered during activation.
}
