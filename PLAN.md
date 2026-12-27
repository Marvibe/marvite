# Marvite MVP plan

## Stack

- **Tauri 2** shell with a **Rust** backend: native window, filesystem access, app config, dialogs.
- **Web frontend, no Node build step**: plain HTML/CSS/JS in `ui/` with vendored libraries in `ui/vendor/`.
  - Editor: CodeMirror 5 (GFM and code modes, list continuation). Single-file UMD, no bundler needed.
  - Preview: markdown-it (+ task lists), highlight.js, KaTeX (inline `$..$`, block `$$..$$`), Mermaid (` ```mermaid ` fences), DOMPurify sanitizing.
- Why not pure-Rust GUI (egui/iced/Slint): no mature Mermaid/KaTeX renderer in Rust; a webview gives correct, well-tested rendering for free.
- Why no npm/Vite: keeps the build to `cargo run`; vendored assets are embedded into the binary by Tauri.

## Layout

`[file tree] | [editor] | [preview]` with draggable splitters. Each panel toggles from the toolbar
(and `Ctrl+1/2/3`); the toggle for the last visible panel is disabled so at least one always stays.

## Backend commands (Rust, `src-tauri/src/main.rs`)

- Projects: `open_project(path)`, `create_project(parent, name)`, `recent_projects()`, `forget_project(path)`; recent list persisted as JSON in the app config dir.
- Tree: `list_tree` → nested dirs/files (hidden entries left out, excluded folders listed but not scanned).
- Search: `search_project`, `cancel_search`, `list_files`.
- Drafts: `save_draft`, `delete_draft`, `list_drafts`.
- Files: `read_file` and `write_file` (with encoding and line endings), `create_file`, `create_dir`, `rename_path`, `delete_path` (to OS trash).
- Every path is validated to stay inside the open project root.

## MVP scope

1. Open folder / create project folder, recent projects, reopen last project on start.
2. File tree with create file/folder, rename, delete (context menu), open on click.
3. Editor with dirty indicator, `Ctrl+S` save, autosave on switch, word count.
4. Live preview (debounced) with tables, code highlight, task lists, math, Mermaid; scroll sync editor → preview.
5. Light/dark theme toggle; panel visibility + sizes persisted in localStorage.
6. Tabs for open files (close, reorder, restore), unsaved-change marks on tabs and tree, outline view.

## Added since

1. File formats beyond markdown and JSON, encodings, line endings, Prettify, HTML preview without scripts.
2. Find and replace, search in all files, Go to file, excluded folders.
3. Crash recovery and UI tests in a real window.
4. Pasted and dropped images, formatting shortcuts, table editor, spell check, JSON format, minify and schemas, line numbers.
5. Export to HTML and PDF, `.deb` package, opening files from the file manager.

## Later

First public release (see Making a release in `CONTRIBUTING.md`), PlantUML (needs server or Java).
