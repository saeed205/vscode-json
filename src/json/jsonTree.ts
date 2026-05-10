import * as vscode from 'vscode';
import * as json from 'jsonc-parser';
import * as path from 'path';

type JsonNodeType = json.Node['type'];

type IconTheme = {
	light: vscode.Uri;
	dark: vscode.Uri;
};

type NodeElement = {
	type: 'node';
	offset: number;
};

type RangeElement = {
	type: 'range';
	id: string;
	parentOffset: number;
	start: number;
	end: number;
	depth: number;
};

type StatusElement = {
	type: 'status';
	id: string;
	label: string;
	description?: string;
	icon?: vscode.ThemeIcon;
};

type TreeElement = NodeElement | RangeElement | StatusElement;

type ProviderSettings = {
	autoRefresh: boolean;
	largeFileAutoRefresh: boolean;
	largeFileThresholdBytes: number;
	pageSize: number;
	maxPageGroups: number;
};

const SUPPORTED_LANGUAGE_IDS = new Set(['json', 'jsonc']);
const AUTO_REFRESH_SETTING = 'jsonTree.autoRefresh';
const LEGACY_AUTO_REFRESH_SETTING = 'JSON-zain.json.autorefresh';
const LARGE_FILE_AUTO_REFRESH_SETTING = 'jsonTree.largeFileAutoRefresh';
const LARGE_FILE_THRESHOLD_MB_SETTING = 'jsonTree.largeFileThresholdMB';
const PAGE_SIZE_SETTING = 'jsonTree.maxChildrenPerPage';
const MAX_PAGE_GROUPS_SETTING = 'jsonTree.maxPageGroups';
const AUTO_REFRESH_DEBOUNCE_MS = 150;
const MAX_LABEL_VALUE_LENGTH = 120;
const DEFAULT_LARGE_FILE_THRESHOLD_MB = 5;
const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_MAX_PAGE_GROUPS = 200;
const MIN_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 5000;
const MIN_PAGE_GROUPS = 25;
const MAX_PAGE_GROUPS = 1000;

export class JsonTreeProvider implements vscode.TreeDataProvider<TreeElement>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<TreeElement | undefined>();
	readonly onDidChangeTreeData: vscode.Event<TreeElement | undefined> = this._onDidChangeTreeData.event;

	private readonly disposables: vscode.Disposable[] = [];
	private readonly iconCache = new Map<string, IconTheme>();
	private tree: json.Node | undefined;
	private text = '';
	private parseErrors: json.ParseError[] = [];
	private editor: vscode.TextEditor | undefined;
	private settings: ProviderSettings;
	private refreshTimer: ReturnType<typeof setTimeout> | undefined;
	private lastParseMs = 0;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.settings = this.readSettings();
		this.disposables.push(
			vscode.window.onDidChangeActiveTextEditor(() => this.onActiveEditorChanged()),
			vscode.workspace.onDidChangeTextDocument(event => this.onDocumentChanged(event)),
			vscode.workspace.onDidChangeConfiguration(event => this.onConfigurationChanged(event))
		);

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

	refresh(element?: TreeElement | number): void {
		this.parseTree();
		this._onDidChangeTreeData.fire(typeof element === 'object' ? element : undefined);
	}

	async rename(element?: TreeElement | number): Promise<void> {
		const offset = this.getOffsetFromElement(element);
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
			this.refresh();
		}
	}

	getChildren(element?: TreeElement): Thenable<TreeElement[]> {
		if (!this.editor) {
			return Promise.resolve([this.createStatus('no-editor', 'Open a JSON or JSONC file', 'The JSON Tree view is shown for local JSON documents.', new vscode.ThemeIcon('json'))]);
		}

		if (!this.tree) {
			return Promise.resolve(this.getEmptyStateElements());
		}

		if (!element) {
			return Promise.resolve(this.getRootElements());
		}

		if (element.type === 'node') {
			const node = this.findNodeAtOffset(element.offset);
			return Promise.resolve(node ? this.getChildElements(node) : []);
		}

		if (element.type === 'range') {
			const parentNode = this.findNodeAtOffset(element.parentOffset);
			return Promise.resolve(parentNode ? this.getChildElements(parentNode, element.start, element.end, element.depth + 1) : []);
		}

		return Promise.resolve([]);
	}

	getTreeItem(element: TreeElement): vscode.TreeItem {
		if (element.type === 'status') {
			return this.getStatusTreeItem(element);
		}

		if (element.type === 'range') {
			return this.getRangeTreeItem(element);
		}

		return this.getNodeTreeItem(element);
	}

	select(range: vscode.Range): void {
		if (!this.editor) {
			return;
		}

		this.editor.selection = new vscode.Selection(range.start, range.end);
		this.editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
	}

	private onActiveEditorChanged(): void {
		this.editor = vscode.window.activeTextEditor;
		vscode.commands.executeCommand('setContext', 'jsonTreeEnabled', this.isSupportedEditor(this.editor));
		this.refresh();
	}

	private onDocumentChanged(changeEvent: vscode.TextDocumentChangeEvent): void {
		if (!this.shouldAutoRefresh(changeEvent.document)) {
			return;
		}

		this.scheduleRefresh();
	}

	private onConfigurationChanged(event: vscode.ConfigurationChangeEvent): void {
		if (
			event.affectsConfiguration(AUTO_REFRESH_SETTING)
			|| event.affectsConfiguration(LEGACY_AUTO_REFRESH_SETTING)
			|| event.affectsConfiguration(LARGE_FILE_AUTO_REFRESH_SETTING)
			|| event.affectsConfiguration(LARGE_FILE_THRESHOLD_MB_SETTING)
			|| event.affectsConfiguration(PAGE_SIZE_SETTING)
			|| event.affectsConfiguration(MAX_PAGE_GROUPS_SETTING)
		) {
			this.settings = this.readSettings();
			this.refresh();
		}
	}

	private scheduleRefresh(): void {
		if (this.refreshTimer) {
			clearTimeout(this.refreshTimer);
		}

		this.refreshTimer = setTimeout(() => {
			this.refreshTimer = undefined;
			this.refresh();
		}, AUTO_REFRESH_DEBOUNCE_MS);
	}

	private parseTree(): void {
		this.text = '';
		this.tree = undefined;
		this.parseErrors = [];
		this.lastParseMs = 0;
		this.editor = vscode.window.activeTextEditor;

		if (!this.isSupportedEditor(this.editor)) {
			return;
		}

		const startedAt = performance.now();
		this.text = this.editor.document.getText();
		this.tree = json.parseTree(this.text, this.parseErrors, { allowTrailingComma: true, disallowComments: false });
		this.lastParseMs = Math.round(performance.now() - startedAt);
	}

	private getRootElements(): TreeElement[] {
		if (!this.tree) {
			return [];
		}

		const elements: TreeElement[] = [];
		if (this.isLargeDocument()) {
			elements.push(this.createStatus('large-file', 'Large-file mode', `${this.formatBytes(this.text.length)} parsed in ${this.lastParseMs} ms. Children are paged to keep VS Code responsive.`, new vscode.ThemeIcon('rocket')));
		}
		if (this.parseErrors.length > 0) {
			elements.push(this.createStatus('parse-errors', `${this.parseErrors.length} parse warning${this.parseErrors.length === 1 ? '' : 's'}`, 'Tree is based on the recoverable JSONC parse result.', new vscode.ThemeIcon('warning')));
		}
		elements.push(this.nodeToElement(this.tree));
		return elements;
	}

	private getEmptyStateElements(): TreeElement[] {
		if (!this.text.trim()) {
			return [this.createStatus('empty-file', 'Empty JSON document', 'Add JSON content to populate the tree.', new vscode.ThemeIcon('new-file'))];
		}

		return [this.createStatus('invalid-json', 'Unable to parse JSON', 'Fix syntax errors and refresh the tree.', new vscode.ThemeIcon('error'))];
	}

	private getChildElements(parentNode: json.Node, start = 0, end = parentNode.children?.length ?? 0, depth = 0): TreeElement[] {
		const children = parentNode.children ?? [];
		const safeStart = this.clamp(start, 0, children.length);
		const safeEnd = this.clamp(end, safeStart, children.length);
		const count = safeEnd - safeStart;

		if (count <= 0) {
			return [];
		}

		if (count <= this.settings.pageSize) {
			return children.slice(safeStart, safeEnd).map(child => this.nodeToElement(child));
		}

		const chunkSize = this.getChunkSize(count);
		const ranges: TreeElement[] = [];
		for (let rangeStart = safeStart; rangeStart < safeEnd; rangeStart += chunkSize) {
			const rangeEnd = Math.min(rangeStart + chunkSize, safeEnd);
			ranges.push({
				type: 'range',
				id: `${parentNode.offset}:${rangeStart}:${rangeEnd}:${depth}`,
				parentOffset: parentNode.offset,
				start: rangeStart,
				end: rangeEnd,
				depth
			});
		}
		return ranges;
	}

	private getChunkSize(count: number): number {
		if (count <= this.settings.pageSize) {
			return this.settings.pageSize;
		}

		const desiredGroups = Math.min(this.settings.maxPageGroups, Math.ceil(count / this.settings.pageSize));
		return Math.max(this.settings.pageSize, Math.ceil(count / desiredGroups));
	}

	private getNodeTreeItem(element: NodeElement): vscode.TreeItem {
		if (!this.editor) {
			throw new Error('JSON tree cannot be rendered without an active editor.');
		}

		const valueNode = this.findNodeAtOffset(element.offset);
		if (!valueNode) {
			throw new Error(`Could not find JSON node at offset ${element.offset}.`);
		}

		const hasChildren = this.hasChildren(valueNode);
		const treeItem = new vscode.TreeItem(
			this.getLabel(valueNode),
			hasChildren ? this.getDefaultCollapsibleState(valueNode) : vscode.TreeItemCollapsibleState.None
		);

		treeItem.id = `node:${valueNode.offset}`;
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

	private getRangeTreeItem(element: RangeElement): vscode.TreeItem {
		const treeItem = new vscode.TreeItem(
			`${this.formatIndex(element.start)} … ${this.formatIndex(element.end - 1)}`,
			vscode.TreeItemCollapsibleState.Collapsed
		);
		treeItem.id = `range:${element.id}`;
		treeItem.iconPath = new vscode.ThemeIcon('list-tree');
		treeItem.contextValue = 'jsonRange';
		treeItem.description = `${element.end - element.start} items`;
		treeItem.tooltip = `Expand to show JSON children ${this.formatIndex(element.start)} through ${this.formatIndex(element.end - 1)}.`;
		return treeItem;
	}

	private getStatusTreeItem(element: StatusElement): vscode.TreeItem {
		const treeItem = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
		treeItem.id = `status:${element.id}`;
		treeItem.description = element.description;
		treeItem.tooltip = element.description;
		treeItem.iconPath = element.icon;
		return treeItem;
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
			return `${this.formatIndex(index)}: `;
		}

		const propertyName = this.getPropertyName(node);
		return propertyName ? `${propertyName}: ` : '';
	}

	private getContainerSummary(node: json.Node): string {
		const childCount = node.children?.length ?? 0;
		return node.type === 'array' ? `[ ${this.formatIndex(childCount)} ]` : `{ ${this.formatIndex(childCount)} }`;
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
			return `${node.type} • ${this.formatBytes(node.length)}`;
		}

		return node.type;
	}

	private getTooltip(node: json.Node): vscode.MarkdownString {
		const tooltip = new vscode.MarkdownString(undefined, true);
		tooltip.appendMarkdown(`**Type:** ${node.type}\n\n`);
		const jsonPath = this.getJsonPath(node);
		if (jsonPath) {
			tooltip.appendMarkdown(`**Path:** \`${jsonPath}\`\n\n`);
		}
		tooltip.appendMarkdown(`**Offset:** ${node.offset}\n\n`);
		tooltip.appendMarkdown(`**Size:** ${this.formatBytes(node.length)}`);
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
			return `${result}.${this.escapePathSegment(segment)}`;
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
		return node.parent ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded;
	}

	private isSupportedEditor(editor: vscode.TextEditor | undefined): editor is vscode.TextEditor {
		return Boolean(editor && editor.document.uri.scheme === 'file' && SUPPORTED_LANGUAGE_IDS.has(editor.document.languageId));
	}

	private shouldAutoRefresh(document: vscode.TextDocument): boolean {
		if (!this.settings.autoRefresh || !this.editor || document.uri.toString() !== this.editor.document.uri.toString()) {
			return false;
		}

		return this.settings.largeFileAutoRefresh || this.text.length <= this.settings.largeFileThresholdBytes;
	}

	private readSettings(): ProviderSettings {
		const configuration = vscode.workspace.getConfiguration();
		const modernAutoRefresh = configuration.get<boolean>(AUTO_REFRESH_SETTING);
		const autoRefresh = typeof modernAutoRefresh === 'boolean'
			? modernAutoRefresh
			: configuration.get<boolean>(LEGACY_AUTO_REFRESH_SETTING, false);

		return {
			autoRefresh,
			largeFileAutoRefresh: configuration.get<boolean>(LARGE_FILE_AUTO_REFRESH_SETTING, false),
			largeFileThresholdBytes: this.megabytesToBytes(configuration.get<number>(LARGE_FILE_THRESHOLD_MB_SETTING, DEFAULT_LARGE_FILE_THRESHOLD_MB)),
			pageSize: this.clamp(Math.floor(configuration.get<number>(PAGE_SIZE_SETTING, DEFAULT_PAGE_SIZE)), MIN_PAGE_SIZE, MAX_PAGE_SIZE),
			maxPageGroups: this.clamp(Math.floor(configuration.get<number>(MAX_PAGE_GROUPS_SETTING, DEFAULT_MAX_PAGE_GROUPS)), MIN_PAGE_GROUPS, MAX_PAGE_GROUPS)
		};
	}

	private nodeToElement(node: json.Node): NodeElement {
		return { type: 'node', offset: node.offset };
	}

	private createStatus(id: string, label: string, description?: string, icon?: vscode.ThemeIcon): StatusElement {
		return { type: 'status', id, label, description, icon };
	}

	private getOffsetFromElement(element?: TreeElement | number): number | undefined {
		if (typeof element === 'number') {
			return element;
		}

		return element?.type === 'node' ? element.offset : undefined;
	}

	private isLargeDocument(): boolean {
		return this.text.length > this.settings.largeFileThresholdBytes;
	}

	private megabytesToBytes(value: number): number {
		return Math.max(1, value) * 1024 * 1024;
	}

	private formatBytes(bytes: number): string {
		if (bytes < 1024) {
			return `${bytes} B`;
		}
		if (bytes < 1024 * 1024) {
			return `${(bytes / 1024).toFixed(1)} KB`;
		}
		return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	}

	private formatIndex(value: number): string {
		return new Intl.NumberFormat().format(value);
	}

	private escapePathSegment(segment: string): string {
		return /^[A-Za-z_$][\w$]*$/.test(segment) ? segment : JSON.stringify(segment);
	}

	private clamp(value: number, min: number, max: number): number {
		return Math.min(Math.max(value, min), max);
	}
}
