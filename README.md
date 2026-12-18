# Obsidian All Files

An Obsidian plugin that shows every file in your vault and lets you open and edit any of them inside Obsidian.

## Features

- **Every file type in the file explorer.** Turns on Obsidian's "Detect all file extensions" option.
- **Hidden files too.** Dotfiles and dotfolders such as `.gitignore` or `.github/` appear in the explorer. `.git`, `.DS_Store`, `.venv` and the vault's `.obsidian` folder stay hidden; the list is configurable.
- **Edit any text file.** Files Obsidian can't open itself open in a code editor with line numbers, undo, search and autosave (Cmd/Ctrl+S saves at once). Line endings and byte-order marks are kept as they were.
- **Syntax highlighting** through the Prism build that ships with Obsidian, so the plugin bundles no grammars (about 16 KB).
- **CSV and TSV as tables**, with a sticky header and click-to-sort columns. Switch to text to edit.
- **Binary files** open in a read-only hex view, with an option to edit them as text anyway.
- **Open as plain text** in the file menu shows the raw text of any file, including Markdown notes.

Markdown, canvas, bases, PDFs, images, audio, video and file types handled by other plugins keep opening in their usual view.

## Install

```sh
npm install
npm run build
```

The build writes `main.js`, `manifest.json` and `styles.css` to `../../vault/.obsidian/plugins/all-files/` (change `outdir` in `esbuild.config.mjs`). Copy those three files to `<your vault>/.obsidian/plugins/all-files/`, then enable **All Files** under Settings → Community plugins.

`npm run dev` rebuilds on every change.

## Caveats

Showing dotfiles and checking which file types Obsidian already handles both rely on Obsidian internals that are not part of its public API. Each use is guarded: if a future Obsidian version changes them, that feature switches off instead of breaking the app. Hidden files are not available on mobile.

Anything a revealed dotfile contains, such as secrets in `.env`, becomes visible to every plugin in the vault, including sync. Add such names to **Keep these hidden** in the plugin settings.
