# JSON Tree Viewer for Visual Studio Code

A modern JSON and JSONC tree explorer for Visual Studio Code. It parses the active editor, renders a navigable tree in the activity bar, and lets you jump to or rename object properties without leaving the editor.

## Features

- Explore JSON and JSONC documents in a dedicated **JSON Tree** view.
- Jump from any tree item to the matching range in the active editor.
- Rename object property keys from the tree context menu with safe JSON escaping.
- View object and array child counts directly in tree labels.
- See node type, JSON path, and offset in tree item tooltips.
- Optional debounced auto-refresh while editing.

## Commands

| Command | Description |
| --- | --- |
| `JSON Tree: Refresh` | Re-parse the active JSON/JSONC editor and refresh the tree. |
| `JSON Tree: Rename Property` | Rename a selected object property key. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `jsonTree.autoRefresh` | `false` | Automatically refresh the JSON Tree view after document changes. |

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
