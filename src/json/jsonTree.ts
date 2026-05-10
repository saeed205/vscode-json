import * as vscode from 'vscode';
import * as json from 'jsonc-parser';
import * as path from 'path';

type JsonNodeType = json.Node['type'];

type IconTheme = {
	light: vscode.Uri;
	dark: vscode.Uri;
};

const SUPPORTED_LANGUAGE_IDS = new Set(['json', 'jsonc']);
const AUTO_REFRESH_SETTING = 'jsonTree.autoRefresh';
const LEGACY_AUTO_REFRESH_SETTING = 'JSON-zain.json.autorefresh';
const AUTO_REFRESH_DEBOUNCE_MS = 150;
const MAX_LABEL_VALUE_LENGTH = 120;

export class JsonTreeProvider implements vscode.TreeDataProvider<number>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<number | undefined>();
	readonly onDidChangeTreeData: vscode.Event<number | undefined> = this._onDidChangeTreeData.event;

	private readonly disposables: vscode.Disposable[] = [];
	private readonly iconCache = new Map<string, IconTheme>();
	private tree: json.Node | undefined;
	private text = '';
	private editor: vscode.TextEditor | undefined;
	private autoRefresh = false;
	private refreshTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.disposables.push(
			vscode.window.onDidChangeActiveTextEditor(() => this.onActiveEditorChanged()),
			vscode.workspace.onDidChangeTextDocument(event => this.onDocumentChanged(event)),
			vscode.workspace.onDidChangeConfiguration(event => this.onConfigurationChanged(event))
		);

		this.autoRefresh = this.readAutoRefreshSetting();
		this.onActiveEditorChanged();
	}

	dispose(): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
			this.refreshTimer = undefined;
		}
		this._onDidChangeTreeData.dispose();
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}

	refresh(offset?: number): void {
		this.parseTree();
		this._onDidChangeTreeData.fire(offset !== undefined ? offset : undefined);
	}

	async rename(offset?: number): Promise<void> {
		const editor = this.editor;
		const tree = this.tree;
		if (offset === undefined || !editor || !tree) {
			return;
		}

		const propertyNode = this.getPropertyNode(offset);
		if (!propertyNode || typeof propertyNode.value !== 'string') {
			await vscode.window.showInformationMessage('Only object property names can be renamed.');
			return;
		}

		const value = await vscode.window.showInputBox({
			placeHolder: 'Enter the new property name',
			prompt: 'Rename JSON object property',
			value: propertyNode.value
		});

		if (value === undefined) {
			return;
		}

		const range = new vscode.Range(
			editor.document.positionAt(propertyNode.offset),
			editor.document.positionAt(propertyNode.offset + propertyNode.length)
		);
		const didEdit = await editor.edit(editBuilder => editBuilder.replace(range, JSON.stringify(value)));
		if (didEdit) {
			this.refresh(offset);
		}
	}

	private onActiveEditorChanged(): void {
		this.editor = vscode.window.activeTextEditor;
		vscode.commands.executeCommand('setContext', 'jsonTreeEnabled', this.isSupportedEditor(this.editor));
		this.refresh();
	}

	private onDocumentChanged(changeEvent: vscode.TextDocumentChangeEvent): void {
		if (!this.autoRefresh || !this.editor || changeEvent.document.uri.toString() !== this.editor.document.uri.toString()) {
			return;
		}

		const refreshOffset = this.getRefreshOffset(changeEvent);
		this.scheduleRefresh(refreshOffset);
	}

	private onConfigurationChanged(event: vscode.ConfigurationChangeEvent): void {
		if (event.affectsConfiguration(AUTO_REFRESH_SETTING) || event.affectsConfiguration(LEGACY_AUTO_REFRESH_SETTING)) {
			this.autoRefresh = this.readAutoRefreshSetting();
		}
	}

	private scheduleRefresh(offset?: number): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
		}

		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = undefined;
			this.refresh(offset);
		}, AUTO_REFRESH_DEBOUNCE_MS);
	}

	private parseTree(): void {
		this.text = '';
		this.tree = undefined;
		this.editor = vscode.window.activeTextEditor;

		if (!this.isSupportedEditor(this.editor)) {
			return;
		}

		this.text = this.editor.document.getText();
		this.tree = json.parseTree(this.text);
	}

	getChildren(offset?: number): Thenable<number[]> {
		if (!this.tree) {
			return Promise.resolve([]);
		}

		if (offset !== undefined) {
			const node = this.findNodeAtOffset(offset);
			return Promise.resolve(node ? this.getChildrenOffsets(node) : []);
		}

		return Promise.resolve(this.getChildrenOffsets(this.tree));
	}

	private getChildrenOffsets(node: json.Node): number[] {
		if (!node.children?.length) {
			return [];
		}

		return node.children.map(child => child.offset);
	}

	getTreeItem(offset: number): vscode.TreeItem {
		if (!this.editor) {
			throw new Error('JSON tree cannot be rendered without an active editor.');
		}

		const valueNode = this.findNodeAtOffset(offset);
		if (!valueNode) {
			throw new Error(`Could not find JSON node at offset ${offset}.`);
		}

		const hasChildren = this.hasChildren(valueNode);
		const treeItem = new vscode.TreeItem(
			this.getLabel(valueNode),
			hasChildren ? this.getDefaultCollapsibleState(valueNode) : vscode.TreeItemCollapsibleState.None
		);

		treeItem.command = {
			command: 'jsonTree.openSelection',
			title: 'Reveal JSON node',
			arguments: [this.getRange(valueNode)]
		};
		treeItem.iconPath = this.getIcon(valueNode);
		treeItem.contextValue = this.canRename(valueNode) ? 'jsonProperty' : valueNode.type;
		treeItem.description = this.getDescription(valueNode);
		treeItem.tooltip = this.getTooltip(valueNode);
		return treeItem;
	}

	select(range: vscode.Range): void {
		if (!this.editor) {
			return;
		}

		this.editor.selection = new vscode.Selection(range.start, range.end);
		this.editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
	}

	private getRefreshOffset(changeEvent: vscode.TextDocumentChangeEvent): number | undefined {
		if (!this.tree || !this.editor || changeEvent.contentChanges.length === 0) {
			return undefined;
		}

		const change = changeEvent.contentChanges[0];
		const changeOffset = this.editor.document.offsetAt(change.range.start);
		const location = json.getLocation(this.text, changeOffset);
		const parentPath = location.path.slice(0, -1);
		const node = parentPath.length > 0 ? json.findNodeAtLocation(this.tree, parentPath) : undefined;
		return node?.offset;
	}

	private findNodeAtOffset(offset: number): json.Node | undefined {
		if (!this.tree) {
			return undefined;
		}

		const location = json.getLocation(this.text, offset);
		return json.findNodeAtLocation(this.tree, location.path);
	}

	private getPropertyNode(offset: number): json.Node | undefined {
		const valueNode = this.findNodeAtOffset(offset);
		const propertyNode = valueNode?.parent;
		return propertyNode?.type === 'property' ? propertyNode.children?.[0] : undefined;
	}

	private getRange(node: json.Node): vscode.Range {
		if (!this.editor) {
			throw new Error('JSON tree cannot create ranges without an active editor.');
		}

		return new vscode.Range(
			this.editor.document.positionAt(node.offset),
			this.editor.document.positionAt(node.offset + node.length)
		);
	}

	private getIcon(node: json.Node): IconTheme | undefined {
		const iconName = this.getIconName(node.type);
		if (!iconName) {
			return undefined;
		}

		const cached = this.iconCache.get(iconName);
		if (cached) {
			return cached;
		}

		const iconPath = {
			light: vscode.Uri.file(this.context.asAbsolutePath(path.join('resources', 'light', `${iconName}.svg`))),
			dark: vscode.Uri.file(this.context.asAbsolutePath(path.join('resources', 'dark', `${iconName}.svg`)))
		};
		this.iconCache.set(iconName, iconPath);
		return iconPath;
	}

	private getIconName(nodeType: JsonNodeType): string | undefined {
		switch (nodeType) {
			case 'array':
				return 'dependency';
			case 'boolean':
				return 'boolean';
			case 'null':
				return 'document';
			case 'number':
				return 'number';
			case 'object':
				return 'folder';
			case 'string':
				return 'string';
			default:
				return undefined;
		}
	}

	private getLabel(node: json.Node): string {
		const prefix = this.getNodePrefix(node);
		if (this.isContainer(node)) {
			return `${prefix}${this.getContainerSummary(node)}`;
		}

		return `${prefix}${this.formatNodeValue(node)}`;
	}

	private getNodePrefix(node: json.Node): string {
		if (node.parent?.type === 'array') {
			const index = node.parent.children?.indexOf(node) ?? 0;
			return `${index}: `;
		}

		const propertyName = this.getPropertyName(node);
		return propertyName ? `${propertyName}: ` : '';
	}

	private getContainerSummary(node: json.Node): string {
		const childCount = node.children?.length ?? 0;
		return node.type === 'array' ? `[ ${childCount} ]` : `{ ${childCount} }`;
	}

	private getPropertyName(node: json.Node): string | undefined {
		const propertyNode = node.parent;
		if (propertyNode?.type !== 'property') {
			return undefined;
		}

		const keyNode = propertyNode.children?.[0];
		return typeof keyNode?.value === 'string' ? keyNode.value : undefined;
	}

	private getDescription(node: json.Node): string | undefined {
		if (this.isContainer(node)) {
			return node.type;
		}

		return undefined;
	}

	private getTooltip(node: json.Node): vscode.MarkdownString {
		const tooltip = new vscode.MarkdownString(undefined, true);
		tooltip.appendMarkdown(`**Type:** ${node.type}\n\n`);
		const jsonPath = this.getJsonPath(node);
		if (jsonPath) {
			tooltip.appendMarkdown(`**Path:** \`${jsonPath}\`\n\n`);
		}
		tooltip.appendMarkdown(`**Offset:** ${node.offset}`);
		return tooltip;
	}

	private getJsonPath(node: json.Node): string {
		const location = json.getLocation(this.text, node.offset);
		if (location.path.length === 0) {
			return '$';
		}

		return location.path.reduce<string>((result, segment) => {
			if (typeof segment === 'number') {
				return `${result}[${segment}]`;
			}
			return `${result}.${segment}`;
		}, '$');
	}

	private formatNodeValue(node: json.Node): string {
		const rawValue = this.editor?.document.getText(this.getRange(node)) ?? String(node.value ?? 'null');
		const normalized = rawValue.replace(/\s+/g, ' ').trim();
		return normalized.length > MAX_LABEL_VALUE_LENGTH ? `${normalized.slice(0, MAX_LABEL_VALUE_LENGTH - 1)}…` : normalized;
	}

	private hasChildren(node: json.Node): boolean {
		return this.isContainer(node) && Boolean(node.children?.length);
	}

	private isContainer(node: json.Node): boolean {
		return node.type === 'object' || node.type === 'array';
	}

	private canRename(node: json.Node): boolean {
		return node.parent?.type === 'property';
	}

	private getDefaultCollapsibleState(node: json.Node): vscode.TreeItemCollapsibleState {
		return node.type === 'object' ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
	}

	private isSupportedEditor(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
		return Boolean(editor && editor.document.uri.scheme === 'file' && SUPPORTED_LANGUAGE_IDS.has(editor.document.languageId));
	}

	private readAutoRefreshSetting(): boolean {
		const modernValue = vscode.workspace.getConfiguration().get<boolean>(AUTO_REFRESH_SETTING);
		if (typeof modernValue === 'boolean') {
			return modernValue;
		}

		return vscode.workspace.getConfiguration().get<boolean>(LEGACY_AUTO_REFRESH_SETTING, false);
	}
}
