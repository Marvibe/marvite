# Marvite

![Status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![Latest release](https://img.shields.io/github/v/release/Marvibe/marvite?include_prereleases&label=release)](https://github.com/Marvibe/marvite/releases)
[![Tests](https://img.shields.io/github/actions/workflow/status/Marvibe/marvite/test.yml?branch=master&label=tests)](https://github.com/Marvibe/marvite/actions/workflows/test.yml)
[![Build](https://img.shields.io/github/actions/workflow/status/Marvibe/marvite/release.yml?label=build)](https://github.com/Marvibe/marvite/actions/workflows/release.yml)
[![License: GPL-3.0 or later](https://img.shields.io/badge/license-GPL--3.0--or--later-blue)](LICENSE)
[![Buy me a coffee](https://img.shields.io/badge/buy_me_a_coffee-support-ffdd00?logo=buymeacoffee&logoColor=white)](https://buymeacoffee.com/marvite)

A free desktop editor for Linux that puts your files, your text and a live preview side by side. Write markdown with
diagrams and math, edit JSON as a tree or a table, and open the code files that live next to them.

![A markdown file with diagrams in the editor and its live preview](docs/images/markdown.png)

## What it does

- **Live markdown preview** with tables, task lists, highlighted code, Mermaid diagrams and KaTeX math. Editor and preview
  scroll together.
- **Writing tools**: formatting shortcuts, a table editor, pasted screenshots saved next to the document, and spell check.
- **JSON as a tree or a grid**. Edits change only what you touched and keep the rest of the file's formatting. Files can
  be checked against a JSON Schema.
- **Code and text files**: HTML, CSS, JavaScript, TypeScript, PHP, Python, XML, YAML, Rust, C and more, with a Prettify
  command for many of them. Each file keeps its encoding and line endings.
- **Search** in the open file, in the whole project, or for a file by name.
- **Export** to a single HTML file or to PDF.
- **Your work is safe**: unsaved edits survive a crash, and deleted files go to the trash.
- **Works offline**, with no account. Light and dark themes.

| JSON next to its tree | Search in all files, dark theme |
| --- | --- |
| ![A JSON file with its tree view](docs/images/json.png) | ![Search results for a word across the project](docs/images/search-dark.png) |

## Install

Download a package from the [latest release](../../releases/latest). Both are for 64-bit Intel and AMD computers with
Ubuntu 24.04, Debian 13, or another Linux distribution with glibc 2.39 or newer.

**Ubuntu, Debian and relatives** (small download, adds Marvite to the applications menu):

```bash
sudo apt install ./Marvite_*_amd64.deb
```

**Other distributions**: the AppImage carries what it needs and runs without installing.

```bash
chmod +x Marvite_*_amd64.AppImage
./Marvite_*_amd64.AppImage
```

If it complains about FUSE, install `libfuse2` or start it with `APPIMAGE_EXTRACT_AND_RUN=1` in front.

## First steps

Open a folder with `Ctrl+O`; it becomes your project. `Ctrl+P` jumps to a file, `Ctrl+Shift+F` searches all of them, and
`Ctrl+1`, `Ctrl+2` and `Ctrl+3` show or hide the files, the editor and the preview. The folder `examples/showcase` in this
repository shows what the preview can do.

The [user guide](../../../marvite-docs) covers every feature, with a list of all shortcuts.

## Troubleshooting

- **Freezes or blank preview on NVIDIA**: WebKitGTK's DMA-BUF renderer misbehaves with the proprietary
  NVIDIA driver, so Marvite sets `WEBKIT_DISABLE_DMABUF_RENDERER=1` when it detects that driver.
  If the preview still stalls, try `WEBKIT_DISABLE_COMPOSITING_MODE=1 marvite`. Setting
  `WEBKIT_DISABLE_DMABUF_RENDERER=0` turns the automatic workaround off.

## Upgrading from Parchment

Marvite was called Parchment before. On its first start it copies Parchment's recent projects, theme,
layout and open tabs, and leaves the originals in place. When a project opens, its `.parchment` folder is renamed to
`.marvite`; if both exist, `.marvite` is used and `.parchment` is left alone.

## Contributing

Bug reports and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to build, test and package
Marvite, and [CHANGELOG.md](CHANGELOG.md) lists what changed in each version.

## Support Marvite

Marvite is free, and every feature is there for everyone. If it makes your day a little easier, you can
[buy me a coffee](https://buymeacoffee.com/marvite). It helps cover costs like the domain and gives me more time for fixes,
new features and the docs. Ideas and bug reports help just as much.

## License

Marvite is free software under the GNU General Public License, version 3 or (at your option) any later version. See
[COPYRIGHT](COPYRIGHT) and [LICENSE](LICENSE).

It includes software by others under licenses that are compatible with it, listed with their full texts in
[ui/notices.txt](ui/notices.txt) and in the app under About Marvite.
