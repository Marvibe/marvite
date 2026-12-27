# Bundled libraries

Marvite has no JavaScript build step, so the libraries it uses are here as their authors publish them. Their licenses are in
[LICENSES.txt](LICENSES.txt) and [prettier/](prettier/). After changing one, update those files and run
`scripts/update-notices.py`.

| Files | Library | License | Source code |
| --- | --- | --- | --- |
| `codemirror/` | CodeMirror 5.65.21 | MIT | <https://github.com/codemirror/codemirror5> |
| `markdown-it.min.js` | markdown-it 15 | MIT | <https://github.com/markdown-it/markdown-it> |
| `markdown-it-task-lists.min.js` | markdown-it-task-lists 2.1.0 | ISC | <https://github.com/revin/markdown-it-task-lists> |
| `purify.min.js` | DOMPurify 3.5.1 | Apache-2.0 or MPL-2.0 | <https://github.com/cure53/DOMPurify> |
| `hljs/` | highlight.js 11.13.0 | BSD-3-Clause | <https://github.com/highlightjs/highlight.js> |
| `katex/` | KaTeX 0.19.1 | MIT | <https://github.com/KaTeX/KaTeX> |
| `mermaid.min.js` | Mermaid 11.17.2 | MIT | <https://github.com/mermaid-js/mermaid> |
| `prettier/` | Prettier 3.10.3 | MIT | <https://github.com/prettier/prettier> |
| `prettier/php.js` | @prettier/plugin-php 0.26 | MIT | <https://github.com/prettier/plugin-php> |
| `prettier/xml.js` | @prettier/plugin-xml 3.4 | MIT | <https://github.com/prettier/plugin-xml> |
| `json-schema/` | @cfworker/json-schema 4.2.0 | MIT | <https://github.com/cfworker/cfworker> |

`prettier/xml.js` and `json-schema/json-schema.js` are packed from the npm packages of those versions with
[esbuild](https://esbuild.github.io), because their authors don't publish a file that browsers can load directly.
