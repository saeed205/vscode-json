# JSON Tree Viewer for Visual Studio Code

A modern JSON and JSONC tree explorer for current Visual Studio Code releases. It parses the active editor, renders a navigable tree in the activity bar, and keeps very large JSON containers responsive by paging child nodes instead of trying to render thousands or millions of items at once.

## Features

- Explore JSON and JSONC documents in a dedicated **JSON Tree** view.
- Jump from any tree item to the matching range in the active editor.
- Rename object property keys from the tree context menu with safe JSON escaping.
- Expand huge arrays/objects through range groups such as `0 … 499`, so large files remain usable.
- View object and array child counts directly in tree labels.
- See node type, JSON path, offset and byte size in tree item tooltips.
- Optional debounced auto-refresh while editing, disabled for large files by default for stability.

## Large-file behavior

Large JSON files often crash tree views when every child is rendered at the same time. JSON Tree Viewer avoids that by:

1. Rendering one root node plus large-file status information.
2. Splitting very large containers into expandable ranges.
3. Rendering only the selected range of children when you expand it.
4. Skipping live refresh for files larger than `jsonTree.largeFileThresholdMB` unless explicitly enabled.

This still lets you browse the complete document, but progressively and without flooding the VS Code UI.

## Commands

| Command | Description |
| --- | --- |
| `JSON Tree: Refresh` | Re-parse the active JSON/JSONC editor and refresh the tree. |
| `JSON Tree: Rename Property` | Rename a selected object property key. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `jsonTree.autoRefresh` | `false` | Automatically refresh the tree after document changes. |
| `jsonTree.largeFileThresholdMB` | `5` | File-size threshold for large-file mode and auto-refresh protection. |
| `jsonTree.largeFileAutoRefresh` | `false` | Allow automatic refresh for files above the large-file threshold. |
| `jsonTree.maxChildrenPerPage` | `500` | Maximum direct JSON children rendered at once before paging is used. |
| `jsonTree.maxPageGroups` | `200` | Maximum range groups shown for one very large container. |

> `JSON-zain.json.autorefresh` is deprecated and kept only as a compatibility fallback. Use `jsonTree.autoRefresh` instead.

## Development

```bash
npm install
npm run check
```

Useful scripts:

- `npm run build` — compile TypeScript into `out/`.
- `npm run lint` — run ESLint over TypeScript sources.
- `npm run check` — run build and lint together.
- `npm run package` — build a VSIX package with `vsce`.

## License

Licensed under the [MIT](LICENSE.md) License.
