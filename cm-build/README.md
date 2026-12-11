# cm-build

Build setup for `AmberNotepad-editor.js` — CodeMirror 6 plus the amber
notepad's live-preview/theme/save logic, bundled into one dependency-free
classic script so `AmberNotepad-screen.html` works offline and when opened
directly as a `file://` page (ES module imports are blocked there; a plain
`<script src="...">` isn't).

## Rebuilding

```sh
cd cm-build
npm install
npx esbuild entry.js --bundle --format=iife --target=es2019 --minify --outfile=../AmberNotepad-editor.js
```

Only needed if `entry.js` changes, or to pick up a new CodeMirror release —
bump the versions in `package.json` first.
