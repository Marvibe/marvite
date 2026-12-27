# Contributing to Marvite

Bug reports, ideas and pull requests are welcome. For a bug, say which version you use (About Marvite in the project menu),
your Linux distribution, and the steps that lead to it. A small file that shows the problem helps a lot.

Before a pull request, run `cargo test` and `scripts/test-ui.sh`. Contributions are accepted under the project's license,
GPL-3.0-or-later. If you add or update a dependency, run `scripts/update-notices.py` too.

## Build and run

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

## Packages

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

The packages need the C library of the system they are built on or a newer one. Releases are built on Ubuntu 24.04, so they
run on systems with glibc 2.39 or newer.

## Debugging

- **Render timings**: in a debug build (`scripts/run.sh`), right-click → Inspect Element, run
  `localStorage.setItem('marvite.debug', '1')` in the console and restart to show preview and
  diagram render times in the status bar.

## Making a release

1. Set the new version in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and run `cargo check` to update `Cargo.lock`.
   Change it in the README badge too: `docs/images/badges/release.svg`.
2. Add a section for it at the top of `CHANGELOG.md`. It becomes the text of the release page.
3. Commit, then push a tag with the same version: `git tag v0.1.0 && git push origin v0.1.0`.
4. GitHub runs the tests, builds both packages and puts them on a **draft** release. Try them, then publish the draft.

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
.github/workflows/  tests on every push, packages for every version tag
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
docs/images/        screenshots for the README
tests/ui/           UI tests (Python standard library + WebKitWebDriver)
```

Vendored libraries (details in [ui/vendor/README.md](ui/vendor/README.md)): CodeMirror 5.65, markdown-it 15, markdown-it-task-lists 2, DOMPurify 3,
highlight.js 11, KaTeX 0.19, Mermaid 11.17, Prettier 3.10 with its PHP 0.26 and XML 3.4 plugins (licenses in
`ui/vendor/prettier/`), @cfworker/json-schema 4.2.
