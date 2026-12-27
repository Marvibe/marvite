/*
 * The file formats Marvite knows. Exposes window.MarviteFormats.
 *
 * To add one, add a row. If CodeMirror needs a mode that isn't loaded yet, put its file in
 * vendor/codemirror/mode/ and add a <script> for it in index.html.
 *
 *   exts      extensions, lower case; `names` are full file names without a useful extension
 *   mode      CodeMirror mode (null: plain text)
 *   indent    spaces per level, used unless the file itself shows something else
 *   preview   'markdown', 'json', 'html' or null for none
 *   prettier  parser name and plugin files in vendor/prettier/ for the Prettify command
 *   prose     text to read: spell check, word count and a narrow column instead of line numbers
 *   doc       kept by the "only markdown and JSON" tree setting
 */
(function () {
  'use strict';

  const js = { indent: 2, preview: null };
  const list = [
    {
      id: 'markdown', name: 'Markdown', exts: ['md', 'markdown', 'mdown', 'mkd', 'mdx'], icon: 'md', prose: true, doc: true, indent: 2, preview: 'markdown',
      mode: { name: 'gfm', highlightFormatting: true, fencedCodeBlockHighlighting: true },
    },
    {
      id: 'json', name: 'JSON', exts: ['json'], icon: 'json', doc: true, indent: 2, preview: 'json', mode: { name: 'javascript', json: true },
      prettier: { parser: 'json', plugins: ['babel', 'estree'] },
    },
    { id: 'html', name: 'HTML', exts: ['html', 'htm', 'xhtml'], mode: 'htmlmixed', indent: 2, preview: 'html', prettier: { parser: 'html', plugins: ['html', 'postcss', 'babel', 'estree'] } },
    { id: 'xml', name: 'XML', exts: ['xml', 'svg', 'xsd', 'xsl', 'xslt', 'rss', 'plist'], mode: 'xml', indent: 2, preview: null, prettier: { parser: 'xml', plugins: ['xml'], options: { xmlWhitespaceSensitivity: 'ignore' } } },
    // phpVersion: writes only syntax that every PHP since 5.4 runs; newer code is still understood.
    { id: 'php', name: 'PHP', exts: ['php', 'phtml', 'phtm', 'php3', 'php4', 'php5', 'php7', 'inc'], mode: 'application/x-httpd-php', indent: 4, preview: null, prettier: { parser: 'php', plugins: ['php'], options: { phpVersion: '5.4' } } },
    { ...js, id: 'javascript', name: 'JavaScript', exts: ['js', 'mjs', 'cjs'], mode: 'javascript', prettier: { parser: 'babel', plugins: ['babel', 'estree'] } },
    { ...js, id: 'jsx', name: 'JSX', exts: ['jsx'], mode: 'jsx', prettier: { parser: 'babel', plugins: ['babel', 'estree'] } },
    { ...js, id: 'typescript', name: 'TypeScript', exts: ['ts', 'mts', 'cts'], mode: { name: 'javascript', typescript: true }, prettier: { parser: 'typescript', plugins: ['typescript', 'estree'] } },
    { ...js, id: 'tsx', name: 'TSX', exts: ['tsx'], mode: { name: 'jsx', base: { name: 'javascript', typescript: true } }, prettier: { parser: 'typescript', plugins: ['typescript', 'estree'] } },
    { id: 'css', name: 'CSS', exts: ['css'], mode: 'css', indent: 2, preview: null, prettier: { parser: 'css', plugins: ['postcss'] } },
    { id: 'scss', name: 'SCSS', exts: ['scss'], mode: 'text/x-scss', indent: 2, preview: null, prettier: { parser: 'scss', plugins: ['postcss'] } },
    { id: 'less', name: 'Less', exts: ['less'], mode: 'text/x-less', indent: 2, preview: null, prettier: { parser: 'less', plugins: ['postcss'] } },
    { id: 'yaml', name: 'YAML', exts: ['yml', 'yaml'], mode: 'yaml', indent: 2, preview: null, prettier: { parser: 'yaml', plugins: ['yaml'] } },
    { id: 'python', name: 'Python', exts: ['py', 'pyw', 'pyi'], mode: 'python', indent: 4, preview: null },
    { id: 'shell', name: 'Shell', exts: ['sh', 'bash', 'zsh', 'ksh'], names: ['.bashrc', '.zshrc', '.profile', '.bash_profile'], mode: 'shell', indent: 2, preview: null },
    { id: 'rust', name: 'Rust', exts: ['rs'], mode: 'rust', indent: 4, preview: null },
    { id: 'c', name: 'C', exts: ['c', 'h'], mode: 'text/x-csrc', indent: 4, preview: null },
    { id: 'cpp', name: 'C++', exts: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx'], mode: 'text/x-c++src', indent: 4, preview: null },
    { id: 'csharp', name: 'C#', exts: ['cs'], mode: 'text/x-csharp', indent: 4, preview: null },
    { id: 'java', name: 'Java', exts: ['java'], mode: 'text/x-java', indent: 4, preview: null },
    { id: 'kotlin', name: 'Kotlin', exts: ['kt', 'kts'], mode: 'text/x-kotlin', indent: 4, preview: null },
    // Last: also stands for every extension not listed above.
    { id: 'text', name: 'Plain text', exts: ['txt', 'text', 'log'], icon: 'file', prose: true, indent: 4, preview: null, mode: null },
  ];
  const fallback = list[list.length - 1];

  const byExt = new Map();
  const byName = new Map();
  for (const f of list) {
    f.exts.forEach((e) => byExt.set(e, f));
    (f.names || []).forEach((n) => byName.set(n, f));
  }

  function find(path) {
    const name = path.split(/[\\/]/).pop().toLowerCase();
    const dot = name.lastIndexOf('.');
    return byName.get(name) || (dot >= 0 && byExt.get(name.slice(dot + 1))) || null;
  }
  const forPath = (path) => find(path) || fallback;

  /** Indentation a file already uses: { tabs, unit }, or null if it shows none. */
  function detectIndent(text) {
    let tabs = 0;
    let spaces = 0;
    const steps = new Map();
    let prev = 0;
    for (const line of text.split('\n', 2000)) {
      if (!line.trim()) continue;
      if (line[0] === '\t') {
        tabs++;
        continue;
      }
      const n = line.length - line.trimStart().length;
      // One space is alignment (as in " * comment" lines), not a level.
      if (n > 1) spaces++;
      const step = n - prev;
      if (step > 1 && step <= 8) steps.set(step, (steps.get(step) || 0) + 1);
      prev = n;
    }
    if (tabs > spaces) return { tabs: true, unit: 4 };
    if (!steps.size) return null;
    return { tabs: false, unit: [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0] };
  }

  const loaded = new Map();
  function loadScript(src) {
    if (!loaded.has(src)) {
      loaded.set(
        src,
        new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = src;
          s.onload = resolve;
          s.onerror = () => {
            loaded.delete(src);
            reject(new Error('Could not load ' + src));
          };
          document.head.appendChild(s);
        })
      );
    }
    return loaded.get(src);
  }

  /** Returns `text` prettified. Prettier is loaded on first use. */
  async function prettify(format, text, { tabs, unit }) {
    const { parser, plugins, options } = format.prettier;
    await Promise.all(['standalone', ...plugins].map((p) => loadScript(`vendor/prettier/${p}.js`)));
    return window.prettier.format(text, {
      parser,
      plugins: plugins.map((p) => window.prettierPlugins[p]),
      useTabs: tabs,
      tabWidth: unit,
      ...options,
    });
  }

  window.MarviteFormats = {
    list,
    forPath,
    known: (path) => !!find(path),
    detectIndent,
    prettify,
    docExts: list.filter((f) => f.doc).flatMap((f) => f.exts),
    allExts: list.flatMap((f) => f.exts),
  };
})();
