# Marvite

A clean desktop editor for markdown, JSON and everyday code, in the spirit of MarkText: a project file tree, a
source editor and a live preview side by side. Built with [Tauri 2](https://tauri.app) (Rust backend, system webview).

## Features

- **Three panels**: file tree, editor, live preview. Toggle each from the toolbar or with
  `Ctrl+1` / `Ctrl+2` / `Ctrl+3`; the last visible panel can't be hidden. Drag the dividers to resize
  (double-click one to reset). Layout, theme and autosave choice are remembered.
- **Projects**: open any folder as a project (`Ctrl+O`), or turn a folder into one with New project
  (`Ctrl+Shift+N`): the chosen folder itself becomes the project, is created if missing, and gets a
  README.md only if you tick the box. Switch via the project menu (top left) or the recent list.
  The last project reopens on start.
- **Project settings** (gear in the tree header, or the project menu), saved in
  `<project>/.marvite/settings.json`: what opens with the project (last edited file, README.md, or
  nothing), a tree with only markdown and JSON files, line endings, and excluded folders (default `.git`,
  `node_modules`, `target`, `__pycache__`).
- **Search in all files** (`Ctrl+Shift+F`, or the magnifier at the top of the left panel): match case, whole word,
  regular expression, one file type or all. Every text file in the project is searched, hidden ones and unsaved
  edits included; only binary files and excluded folders are skipped. Results are grouped by file and refresh as
  files change. Right-click a folder in the tree to exclude it or include it again. At most 200 matches per file
  and 2,000 in all are shown.
- **Go to file** (`Ctrl+P`): type a few letters of a name or path.
- **Find and replace in the open file** (`Ctrl+F`, `Ctrl+H`): count of matches, match case, whole word, regular
  expression with `$1` groups. `F3` / `Shift+F3` (or `Ctrl+G`) jump between matches.
- **Tabs**: every opened file gets a tab above the editor and preview. Close it with the × button,
  middle-click or `Ctrl+W`; switch with `Ctrl+Tab` / `Ctrl+Shift+Tab` (or `Ctrl+PageDown` / `PageUp`);
  drag to reorder; right-click for close others / to the right / saved / all. Unsaved edits stay in
  their tab when you switch, and closing a tab with unsaved edits asks to save. Open tabs are restored
  when the project reopens (with the "last edited file" startup setting).
- **Unsaved changes** are shown in orange: the file icon in its tab and in the tree (and the folders
  above it), with a dot in place of the tab's close button. `Ctrl+Shift+S` saves all tabs.
- **Files / Outline / Search**: the switch at the top of the left panel flips between the file tree, an
  outline of the current document (markdown headings, or the top-level keys of a JSON file) and search. Click
  a heading to jump to it; the section under the cursor is highlighted.
- **File tree**: scanned in the background when a project opens and kept in sync with the disk, so
  files created, renamed or deleted elsewhere show up automatically. An open file that changes on disk
  is reloaded unless it has unsaved edits. Hidden files and folders are not shown.
- **Files**: create files/folders (`Ctrl+N`, toolbar, or right-click), rename (`F2`), delete (`Del`,
  moves to the system trash), open by clicking.
- **Drag & drop**: drop files onto the window to open them in tabs (files outside the project open as standalone
  documents without changing the project), or drop a folder to open it as a project. `Ctrl+Shift+O`
  opens a file through a dialog.
- **Editor**: CodeMirror with GFM highlighting, list continuation, `Ctrl+S` to save,
  optional autosave; unsaved edits in every tab are saved when you close the window.
- **Line numbers**: a switch in the status bar and in the editor's right-click menu, remembered separately for text
  and for code.
- **Formatting** in markdown: `Ctrl+B` bold, `Ctrl+I` italic, `Ctrl+E` code, `Ctrl+K` link, `Ctrl+Alt+1` to `6`
  headings (`0` for none). The same key takes the formatting off again. All of it is also under Format in the status bar.
- **Markdown tables**: insert one from the Format menu. `Tab` and `Shift+Tab` move between cells and line the columns up,
  `Enter` goes to the next row, and in an empty last row it leaves the table. The Table menu in the status bar inserts, moves,
  deletes and aligns rows and columns.
- **Images**: paste a screenshot or a copied image file, or drop image files on the window. They are stored in `images/` next
  to the document (Project settings has another folder if you prefer) and linked at the cursor. Images that are in the
  project already are linked where they are.
- **Spell check** for markdown and plain text, leaving out code and addresses. Right-click a marked word for suggestions or to
  add it to your dictionary. US English is included, and other languages come from the Hunspell dictionaries installed on
  the computer (`/usr/share/hunspell`, or `~/.local/share/hunspell` without administrator rights).
- **Code and text files**: XML, PHP, JavaScript, JSX, TypeScript, HTML, CSS, YAML, Python, shell, Rust, C and its
  relatives, plain text and more open with highlighting, line numbers and the indentation the file already uses.
  Any other text file opens as plain text. Files without a preview give the editor the whole width.
- **Prettify** (status bar, or `Alt+Shift+F`) tidies the layout of JSON, XML, HTML, PHP, JavaScript, TypeScript,
  CSS and YAML files. Files are shown as they are until you ask for it, and one undo takes it back.
- **HTML preview** shows the page with its local styles, images and links. Scripts never run; a yellow strip says so when
  the page has any.
- **Encodings and line endings** are detected per file and kept when saving, so an old Windows-1252 PHP file stays
  one. The status bar shows both: click the encoding to convert the file to UTF-8 or to read it differently. Line
  endings can be set for the whole project in Project settings.
- **Crash recovery**: unsaved edits are copied to Marvite's own data folder while you type. After a crash the next start
  offers to restore them.
- **Preview**: GitHub-flavoured markdown with tables, task lists (click to toggle in the source),
  syntax-highlighted code, **Mermaid** diagrams (flowchart, sequence, class, gantt, pie, …),
  **KaTeX** math (`$inline$`, `$$block$$`, or ```` ```math ```` fences), local images, heading anchors,
  and links to other `.md` files that open in the editor. External links open in your browser.
  Editor and preview scroll together in both directions. Editing re-renders only the blocks that
  changed, diagrams render nearest-first without blocking input, and wide diagrams scroll sideways
  instead of shrinking.
- **JSON files** open with JSON highlighting in the editor and a structured view in the preview panel,
  with two modes:
  Switch modes with the two icons at the top left of the view.
  - **Tree**: expand and collapse objects and arrays; click a value to edit it, double-click a key to
    rename it, and click a type badge to convert between string, number, boolean, null, object and
    array. Drag the grip to reorder items or move them into another object or array. Row buttons and
    the right-click menu add, insert, duplicate and delete. Clicking a row jumps to its line in the
    editor.
  - **Grid**: a table of the current object (key, value, type) or array (one column per key for
    arrays of objects). Click a cell to edit it or an empty cell to add that key, double-click a
    column header to rename the key in every row, drag rows to reorder, and open nested values
    (`{3}`, `[5]`) with the breadcrumb leading back.

  **Format** puts every item on its own line and **Minify** removes all spaces. **Schema** checks the file against a JSON
  Schema (drafts 4 to 2020-12) and lists the problems with their lines. The schema is the one the file names in
  `$schema`, or one you choose from the project. Only local schemas are used; nothing is downloaded.

  Edits in the view rewrite only what changed, so the rest of the file keeps its formatting, key
  order, duplicate keys and number spelling. `Ctrl+Z` undoes view edits like editor ones. While the
  text doesn't parse, the view shows the error with a link to its position and pauses editing.
  Large arrays show the first 500 entries with a button for the rest.
- **Export** (the arrow button at the top right): a markdown document becomes one HTML file with its styles, fonts,
  diagrams and local images inside, or a PDF. HTML files can be exported to PDF too. Exports use the light theme.
- Light and dark themes.

Try it on `examples/showcase/`.

## Running

Requirements: Rust (stable) and the WebKitGTK 4.1 / GTK 3 development packages.

```bash
# Ubuntu/Debian, with sudo:
sudo apt install libwebkit2gtk-4.1-dev build-essential
cargo run                    # from the repo root
cargo run --release          # optimized
```

Without sudo, `scripts/fetch-dev-libs.sh` downloads the dev packages into
`~/.local/share/marvite-sysroot` (no system changes), and `scripts/run.sh` uses it automatically:

```bash
scripts/fetch-dev-libs.sh    # once
scripts/run.sh               # or: scripts/run.sh --release
```

Tests: `cargo test` covers the backend. `scripts/test-ui.sh` drives a real window on an invisible display and needs
`sudo apt install webkit2gtk-driver xvfb` (and `xclip` for the clipboard test); no Node or Python packages. The tests use a temporary home folder, so
your projects and settings are not touched.

### Packages

```bash
scripts/build-appimage.sh                # → target/release/bundle/appimage/Marvite_<version>_amd64.AppImage
                                         #   target/release/bundle/deb/Marvite_<version>_amd64.deb
scripts/build-appimage.sh --only deb     # just one of them: deb or appimage
scripts/build-appimage.sh --smoke-test   # also launches the AppImage for 8 seconds to check it starts
sudo apt install ./target/release/bundle/deb/Marvite_*_amd64.deb
```

The script needs no sudo. It uses the system WebKitGTK dev packages if present, otherwise builds the
local sysroot (as above). It installs `tauri-cli` 2.x with `cargo install` if it's missing, and Tauri
downloads linuxdeploy into the build folder on the first run (network required). The AppImage bundles
WebKitGTK and runs on similar or newer distros. Running an AppImage needs FUSE (`libfuse2`), or
`APPIMAGE_EXTRACT_AND_RUN=1`. Add `--verbose` to see full linuxdeploy output.

The `.deb` is much smaller because it uses the system's WebKitGTK, and it adds Marvite to the applications menu and to the file
manager's "Open with" list for markdown, JSON, text and code files. It doesn't register for each code format by name,
so your default apps for those stay as they are. A file opened while Marvite runs goes to the open window.

### Troubleshooting

- **Freezes or blank preview on NVIDIA**: WebKitGTK's DMA-BUF renderer misbehaves with the proprietary
  NVIDIA driver, so Marvite sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` when it detects that driver.
  If the preview still stalls, try `WEBKIT_DISABLE_COMPOSITING_MODE=1 marvite`. Setting
  `WEBKIT_DISABLE_DMABUF_RENDERER=0` turns the automatic workaround off.
- **Render timings**: in a debug build (`scripts/run.sh`), right-click → Inspect Element, run
  `localStorage.setItem('marvite.debug', '1')` in the console and restart to show preview and
  diagram render times in the status bar.

## Upgrading from Parchment

Marvite was called Parchment before. On its first start it copies Parchment's recent projects, theme,
layout and open tabs, and leaves the originals in place. When a project opens, its `.parchment` folder is renamed to
`.marvite`; if both exist, `.marvite` is used and `.parchment` is left alone.

## Layout

```
src-tauri/          Rust backend (Tauri app)
  src/main.rs       commands exposed to the UI, project state, recent projects
  src/migrate.rs    moves data saved under the old name, Parchment
  src/fsops.rs      file/project operations, confined to the open project folder (+ tests)
  src/text.rs       encodings and line endings
  src/search.rs     search in all files, file list
  src/drafts.rs     copies of unsaved edits for crash recovery
  src/images.rs     storing pasted and dropped images
  src/spell.rs      spell checking
  src/pdf.rs        prints an exported page to a PDF file
  marvite.desktop   launcher entry of the packages
  dictionaries/     the bundled US English dictionary, with its license
  icons/            app icon: icon.svg is the editable source. The PNGs listed in tauri.conf.json
                    (16–512 px) go to usr/share/icons/hicolor/<size>/apps/marvite.png in the
                    AppImage and icon.svg to hicolor/scalable; icon.png is also the window icon.
                    After changing the SVG, re-export every listed size.
ui/                 frontend, served as-is (no Node/npm build step)
  app.js            panels, tree, editor, projects, shortcuts
  formats.js        table of file formats: extensions, highlighting, preview, prettifier.
                    To support another format, add a row here.
  find.js           find and replace bar
  search.js         search view and Go to file
  html-view.js      HTML preview with scripts off
  markdown-edit.js  formatting commands and the table editor
  spell.js          marks misspelled words
  schema.js         JSON Schema checks
  render.js         markdown-it + KaTeX + Mermaid + highlight.js rendering
  export.js         a markdown document as one HTML file
  about.js          About window
  notices.txt       licenses of all included software, written by scripts/update-notices.py
  json-view.js      JSON parser/serializer that preserves formatting, and the Tree/Grid editor
  vendor/           pinned third-party libraries
examples/showcase/  sample project
tests/ui/           UI tests (Python standard library + WebKitWebDriver)
```

Vendored libraries (details in [ui/vendor/README.md](ui/vendor/README.md)): CodeMirror 5.65, markdown-it 15, markdown-it-task-lists 2, DOMPurify 3,
highlight.js 11, KaTeX 0.19, Mermaid 11.17, Prettier 3.10 with its PHP 0.26 and XML 3.4 plugins (licenses in
`ui/vendor/prettier/`), @cfworker/json-schema 4.2.

## License

Marvite is free software under the GNU General Public License, version 3 or (at your option) any later version. See
[COPYRIGHT](COPYRIGHT) and [LICENSE](LICENSE).

It includes software by others under licenses that are compatible with it, listed with their full texts in
[ui/notices.txt](ui/notices.txt) and in the app under About Marvite. After changing a dependency, run
`scripts/update-notices.py`; it stops if a Rust package has a license that hasn't been checked.
