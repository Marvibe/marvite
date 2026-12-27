# Changelog

## 0.1.0

The first public release of Marvite, a desktop editor for markdown, JSON and code on Linux.

### What's in it

- Files, editor and live preview side by side, with tabs, an outline, and light and dark themes
- Markdown with tables, task lists, Mermaid diagrams, KaTeX math, a table editor, pasted images and spell check. YAML front
  matter stays in the file but out of the preview and exports
- JSON as a tree or a grid, with formatting, minifying and JSON Schema checks
- Highlighting for common code and text files, and Prettify for JSON, XML, HTML, PHP, JavaScript, TypeScript, CSS and YAML
- Search in the open file and across the project, and Go to file
- Export to a single HTML file or to PDF
- Encodings and line endings kept as they are, and recovery of unsaved edits after a crash

### Which file to download

| File | For |
| --- | --- |
| `Marvite_0.1.0_amd64.deb` | Ubuntu 24.04, Debian 13 or newer. Install it with `sudo apt install ./Marvite_0.1.0_amd64.deb` |
| `Marvite_0.1.0_amd64.AppImage` | Other distributions with glibc 2.39 or newer. Make it executable and run it |
| `SHA256SUMS` | Checks the downloads: `sha256sum --check --ignore-missing SHA256SUMS` |

### Good to know

- This version is for Linux on 64-bit Intel and AMD computers only.
- It doesn't update itself. New versions appear on the releases page.
- Files over 20 MB can be searched but not opened.
- Hidden files are searched but not shown in the file tree.

### Source code

Marvite is under the GNU General Public License, version 3 or later, and its source is attached to this release. The
AppImage also contains unmodified libraries from Ubuntu 24.04, such as WebKitGTK and GTK. `appimage-packages.txt` lists
their exact versions, and their source is on [Launchpad](https://launchpad.net/ubuntu).
