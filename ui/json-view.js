(function () {
  'use strict';

  // ---------- model ----------
  // Nodes: {t:'object', entries:[{k, v, line}]}, {t:'array', items:[node]}, {t:'string', v},
  // {t:'number', raw}, {t:'bool', v}, {t:'null'}; every node has the 0-based `line` it starts on.
  // A hand-written parser keeps member order (JSON.parse moves integer-like keys first),
  // duplicate keys and the exact text of numbers.

  function parse(text) {
    const n = text.length;
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    let line = 0;
    let lineStart = 0;
    const fail = (msg) => {
      const e = new Error(msg);
      e.line = line;
      e.col = i - lineStart;
      throw e;
    };
    const ws = () => {
      while (i < n) {
        const c = text.charCodeAt(i);
        if (c === 10) {
          i++;
          line++;
          lineStart = i;
        } else if (c === 32 || c === 9 || c === 13) i++;
        else break;
      }
    };
    const ESC = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    const str = () => {
      i++;
      let out = '';
      let start = i;
      for (;;) {
        if (i >= n) fail('Unterminated string');
        const c = text.charCodeAt(i);
        if (c === 34) {
          out += text.slice(start, i);
          i++;
          return out;
        }
        if (c === 92) {
          out += text.slice(start, i);
          const e = text[i + 1];
          if (e === 'u') {
            const hex = text.substr(i + 2, 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('Invalid \\u escape');
            out += String.fromCharCode(parseInt(hex, 16));
            i += 6;
          } else if (e in ESC) {
            out += ESC[e];
            i += 2;
          } else {
            i++;
            fail('Invalid escape sequence');
          }
          start = i;
          continue;
        }
        if (c < 32) fail(c === 10 ? 'Unterminated string' : 'Control character in string');
        i++;
      }
    };
    const NUM = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    // Records where each node's text starts and ends, plus the indentation of its first line,
    // so unchanged nodes can be written back verbatim.
    const value = () => {
      ws();
      const start = i;
      const pad = /^[ \t]*/.exec(text.slice(lineStart, i))[0];
      const node = valueAt();
      node.s = start;
      node.e = i;
      node.pad = pad;
      return node;
    };
    const valueAt = () => {
      if (i >= n) fail('Unexpected end of input');
      const c = text[i];
      const at = line;
      if (c === '{') {
        i++;
        const entries = [];
        ws();
        if (text[i] === '}') {
          i++;
          return { t: 'object', entries, line: at };
        }
        for (;;) {
          ws();
          if (text[i] !== '"') fail('Expected a property name in double quotes');
          const keyLine = line;
          const k = str();
          ws();
          if (text[i] !== ':') fail("Expected ':' after the property name");
          i++;
          entries.push({ k, v: value(), line: keyLine });
          ws();
          if (text[i] === ',') {
            i++;
            continue;
          }
          if (text[i] === '}') {
            i++;
            return { t: 'object', entries, line: at };
          }
          fail("Expected ',' or '}'");
        }
      }
      if (c === '[') {
        i++;
        const items = [];
        ws();
        if (text[i] === ']') {
          i++;
          return { t: 'array', items, line: at };
        }
        for (;;) {
          items.push(value());
          ws();
          if (text[i] === ',') {
            i++;
            continue;
          }
          if (text[i] === ']') {
            i++;
            return { t: 'array', items, line: at };
          }
          fail("Expected ',' or ']'");
        }
      }
      if (c === '"') return { t: 'string', v: str(), line: at };
      if (text.startsWith('true', i)) {
        i += 4;
        return { t: 'bool', v: true, line: at };
      }
      if (text.startsWith('false', i)) {
        i += 5;
        return { t: 'bool', v: false, line: at };
      }
      if (text.startsWith('null', i)) {
        i += 4;
        return { t: 'null', line: at };
      }
      NUM.lastIndex = i;
      const m = NUM.exec(text);
      if (m && m[0]) {
        i += m[0].length;
        return { t: 'number', raw: m[0], line: at };
      }
      fail(`Unexpected character '${c}'`);
    };
    const root = value();
    ws();
    if (i < n) fail('Unexpected text after the JSON value');
    return root;
  }

  /** Indentation and line endings of the source, so edits keep the file's style. */
  function detectFormat(text) {
    const body = text.trim();
    const m = /\n([ \t]+)\S/.exec(body);
    let indent = '  ';
    if (!body.includes('\n') && body.length > 2) indent = '';
    else if (m) indent = m[1][0] === '\t' ? '\t' : m[1];
    return { indent, crlf: text.includes('\r\n'), trailingNewline: /\n$/.test(text) };
  }

  /**
   * Writes `root` in the file's style. With `source` (the text `root` was parsed from), nodes not
   * marked `dirty` keep their original text, so an edit only reformats the containers it touched.
   */
  function serialize(root, format, source) {
    const { indent } = format;
    const nl = indent ? '\n' : '';
    const colon = indent ? ': ' : ':';
    const out = [];
    const write = (node, pad) => {
      if (source !== undefined && !node.dirty && node.s !== undefined) {
        let slice = source.slice(node.s, node.e).replace(/\r\n/g, '\n');
        if (node.pad !== pad) slice = slice.split('\n' + node.pad).join('\n' + pad);
        out.push(slice);
        return;
      }
      if (node.t === 'object' || node.t === 'array') {
        const list = node.t === 'object' ? node.entries : node.items;
        const [open, close] = node.t === 'object' ? ['{', '}'] : ['[', ']'];
        if (!list.length) {
          out.push(open + close);
          return;
        }
        const inner = pad + indent;
        out.push(open);
        list.forEach((item, idx) => {
          out.push((idx ? ',' : '') + nl + inner);
          if (node.t === 'object') {
            out.push(JSON.stringify(item.k) + colon);
            write(item.v, inner);
          } else write(item, inner);
        });
        out.push(nl + pad + close);
      } else if (node.t === 'string') out.push(JSON.stringify(node.v));
      else if (node.t === 'number') out.push(node.raw);
      else if (node.t === 'bool') out.push(String(node.v));
      else out.push('null');
    };
    write(root, '');
    let text = out.join('');
    if (format.trailingNewline) text += '\n';
    return format.crlf ? text.replace(/\n/g, '\r\n') : text;
  }

  /**
   * The whole text laid out again, one item per line, or on a single line if `indent` is empty.
   * Order, duplicate keys and the spelling of numbers stay as they are.
   */
  function layout(source, indent) {
    return serialize(parse(source), { indent, crlf: false, trailingNewline: /\n$/.test(source) || !!indent });
  }

  const isContainer = (node) => node.t === 'object' || node.t === 'array';
  const childList = (node) => (node.t === 'object' ? node.entries : node.items);
  const childNode = (node, i) => (node.t === 'object' ? node.entries[i].v : node.items[i]);
  const size = (node) => childList(node).length;

  function nodeAt(root, path) {
    let node = root;
    for (const i of path) node = childNode(node, i);
    return node;
  }

  const isPrefix = (prefix, path) => prefix.length <= path.length && prefix.every((v, i) => path[i] === v);
  const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
  const TYPES = ['string', 'number', 'boolean', 'null', 'object', 'array'];
  const typeName = (node) => (node.t === 'bool' ? 'boolean' : node.t);

  function uniqueKey(obj, base) {
    const taken = new Set(obj.entries.map((e) => e.k));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`;
  }

  /** Drops source positions from a node parsed from text other than the document. */
  function detach(node) {
    delete node.s;
    if (isContainer(node)) childList(node).forEach((item) => detach(node.t === 'object' ? item.v : item));
    return node;
  }

  /** Text typed into an empty or null slot: JSON literals keep their type, anything else is a string. */
  function inferValue(text) {
    const s = text.trim();
    if (NUMBER_RE.test(s)) return { t: 'number', raw: s };
    if (s === 'true' || s === 'false') return { t: 'bool', v: s === 'true' };
    if (s === 'null') return { t: 'null' };
    if (/^[[{"]/.test(s)) {
      try {
        return detach(parse(s));
      } catch (_) {}
    }
    return { t: 'string', v: text };
  }

  function convert(node, type) {
    const text = node.t === 'string' ? node.v : node.t === 'number' ? node.raw : node.t === 'bool' ? String(node.v) : '';
    switch (type) {
      case 'string':
        return { t: 'string', v: isContainer(node) ? '' : text };
      case 'number':
        return { t: 'number', raw: NUMBER_RE.test(text.trim()) ? text.trim() : node.t === 'bool' ? (node.v ? '1' : '0') : '0' };
      case 'boolean':
        return { t: 'bool', v: node.t === 'bool' ? node.v : !!text && text !== '0' && text !== 'false' };
      case 'null':
        return { t: 'null' };
      case 'object':
        if (node.t === 'array') return { t: 'object', entries: node.items.map((v, i) => ({ k: String(i), v })) };
        return { t: 'object', entries: [] };
      case 'array':
        if (node.t === 'object') return { t: 'array', items: node.entries.map((e) => e.v) };
        return { t: 'array', items: [] };
    }
    return node;
  }

  const clone = (node) => JSON.parse(JSON.stringify(node));
  const blank = (type) => convert({ t: 'null' }, type);

  // ---------- view ----------
  const ICON = {
    chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
    grip: '<svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/></svg>',
    // Mode switch: an indented hierarchy for Tree, a table for Grid.
    modeTree: '<svg viewBox="0 0 24 24"><rect x="3" y="3.5" width="6" height="4.5" rx="1"/><rect x="12" y="10" width="9" height="4" rx="1"/><rect x="12" y="16.5" width="9" height="4" rx="1"/><path d="M6 8v10.5h6M6 12h6"/></svg>',
    modeGrid: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 14.75h18M9.5 4v16"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7"/></svg>',
  };

  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  };
  const text = (tag, cls, value) => {
    const e = el(tag, cls);
    e.textContent = value;
    return e;
  };

  function summary(node) {
    if (node.t === 'object') {
      const keys = node.entries.slice(0, 4).map((e) => e.k);
      return `{${keys.join(', ')}${node.entries.length > 4 ? ', …' : ''}}`;
    }
    return `[${node.items.length} item${node.items.length === 1 ? '' : 's'}]`;
  }

  function valueLabel(node) {
    if (node.t === 'string') return node.v;
    if (node.t === 'number') return node.raw;
    if (node.t === 'bool') return String(node.v);
    if (node.t === 'null') return 'null';
    return summary(node);
  }

  const GRID_ROW_LIMIT = 500;
  const TREE_CHILD_LIMIT = 500;
  const EXPAND_ALL_LIMIT = 5000;

  /**
   * Tree/Grid editor for one JSON document. Edits produce new document text through `onEdit`;
   * the host feeds text back through `update`, which is a no-op for text this view produced.
   * opts: { onEdit(text), onReveal(line), onUndo(), onRedo(), showMenu(x, y, items), status(msg, isError),
   *         mode, onModeChange(mode) }
   */
  function create(host, opts) {
    host.innerHTML = '';
    host.classList.add('jv');
    // Focusable so Ctrl+Z reaches the view after clicking a row.
    host.tabIndex = -1;
    const bar = el('div', 'jv-bar');
    const modes = el('div', 'seg jv-modes');
    const modeBtns = {};
    for (const m of ['tree', 'grid']) {
      const b = el('button', 'jv-mode', m === 'tree' ? ICON.modeTree : ICON.modeGrid);
      const label = m === 'tree' ? 'Tree view' : 'Grid view';
      b.title = label;
      b.setAttribute('aria-label', label);
      b.dataset.mode = m;
      modes.appendChild(b);
      modeBtns[m] = b;
    }
    const crumbs = el('div', 'jv-crumbs');
    const spacer = el('span', 'jv-spacer');
    const expandBtn = text('button', 'jv-tool', 'Expand all');
    const collapseBtn = text('button', 'jv-tool', 'Collapse all');
    const formatBtn = text('button', 'jv-tool', 'Format');
    formatBtn.title = 'Put every item on its own line';
    const minifyBtn = text('button', 'jv-tool', 'Minify');
    minifyBtn.title = 'Remove all spaces and line breaks';
    const schemaBtn = text('button', 'jv-tool jv-schema', 'Schema');
    schemaBtn.addEventListener('click', () => opts.onSchema(schemaBtn));
    bar.append(modes, crumbs, spacer, expandBtn, collapseBtn, formatBtn, minifyBtn, schemaBtn);
    const errorEl = el('div', 'jv-error hidden');
    const problemsEl = el('div', 'jv-problems hidden');
    const body = el('div', 'jv-body');
    const indicator = el('div', 'jv-drop hidden');
    body.appendChild(indicator);
    host.append(bar, errorEl, problemsEl, body);

    let model = null;
    let format = { indent: '  ', crlf: false, trailingNewline: true };
    let source = '';
    let lastText = null;
    let mode = opts.mode === 'grid' ? 'grid' : 'tree';
    let expanded = new Set();
    // Grid focus as keys/indexes rather than child positions, so it survives re-parsing.
    let gridSteps = [];
    let gridShowAll = false;
    let treeShowAll = new Set();
    let editing = null;

    // Expansion ids use keys for object members and positions for array items.
    const childId = (parentId, node, i) => parentId + (node.t === 'object' ? '.' + JSON.stringify(node.entries[i].k) : `[${i}]`);

    formatBtn.addEventListener('click', opts.onFormat);
    minifyBtn.addEventListener('click', minify);

    function minify() {
      if (!model || body.classList.contains('stale')) {
        opts.status('Fix the JSON first', true);
        return;
      }
      opts.onEdit(layout(source, ''));
    }

    /**
     * Shows the result of a schema check: null for no schema, or { name, problems: [{path, message}] },
     * or { name, error }. `hint` is the button's tooltip without a schema.
     */
    function showSchema(result, hint = 'Check this file against a JSON schema') {
      const problems = (result && result.problems) || [];
      schemaBtn.classList.toggle('ok', !!result && !result.error && !problems.length);
      schemaBtn.classList.toggle('bad', !!result && (!!result.error || problems.length > 0));
      schemaBtn.textContent = !result ? 'Schema' : result.error ? 'Schema !' : problems.length ? `Schema: ${problems.length}` : 'Schema ✓';
      schemaBtn.title = !result ? hint : `${result.name}: ${result.error || (problems.length ? `${problems.length} problem${problems.length === 1 ? '' : 's'}` : 'no problems')}`;
      problemsEl.replaceChildren();
      problemsEl.classList.toggle('hidden', !result || (!result.error && !problems.length));
      if (result && result.error) problemsEl.append(text('div', 'jv-problem-note', `${result.name}: ${result.error}`));
      for (const p of problems.slice(0, 100)) {
        const line = lineOf(p.path);
        const row = el('button', 'jv-problem');
        row.append(text('span', 'jv-problem-line', `${line + 1}`), text('span', 'jv-problem-path', p.path.join(' › ') || '(whole file)'), text('span', '', p.message));
        row.title = p.message;
        row.addEventListener('click', () => opts.onReveal(line, 0));
        problemsEl.append(row);
      }
      if (problems.length > 100) problemsEl.append(text('div', 'jv-problem-note', `${problems.length - 100} more problems are not listed.`));
    }

    /** The line of the value that a list of keys and indexes leads to, or of its closest parent. */
    function lineOf(keys) {
      let node = model;
      let line = node ? node.line : 0;
      for (const key of keys) {
        if (!node || !isContainer(node)) break;
        // Of duplicate keys the last one counts.
        const entry = node.t === 'object' ? node.entries.findLast((e) => e.k === key) : node.items[+key];
        if (!entry) break;
        line = entry.line;
        node = node.t === 'object' ? entry.v : entry;
      }
      return line;
    }

    /** Marks the containers along `path` (root first) as changed, so they are rewritten. */
    function touch(path) {
      let node = model;
      node.dirty = true;
      for (const i of path) {
        node = childNode(node, i);
        node.dirty = true;
      }
    }

    function commit() {
      const next = serialize(model, format, source);
      // Re-parse so positions and line numbers match the new text.
      model = parse(next);
      source = next;
      lastText = next;
      render();
      opts.onEdit(next);
    }

    function defaultExpansion() {
      expanded = new Set(['$']);
      if (!model || !isContainer(model)) return;
      const kids = childList(model);
      if (kids.length <= 50) {
        kids.forEach((_, i) => {
          if (isContainer(childNode(model, i))) expanded.add(childId('$', model, i));
        });
      }
    }

    function load(doc) {
      lastText = null;
      model = null;
      gridSteps = [];
      treeShowAll = new Set();
      gridShowAll = false;
      update(doc, true);
    }

    function update(doc, fresh = false) {
      if (doc === lastText && !fresh) return;
      lastText = doc;
      try {
        const hadModel = !!model;
        model = parse(doc);
        source = doc;
        format = detectFormat(doc);
        errorEl.classList.add('hidden');
        body.classList.remove('stale');
        if (fresh || !hadModel) defaultExpansion();
        render();
      } catch (e) {
        if (e.line === undefined) throw e;
        showError(e);
      }
    }

    function showError(e) {
      errorEl.innerHTML = '';
      errorEl.append(text('span', '', `Invalid JSON at line ${e.line + 1}, column ${e.col + 1}: ${e.message}. `));
      const go = text('button', 'jv-link', 'Show in editor');
      go.addEventListener('click', () => opts.onReveal(e.line, e.col));
      errorEl.appendChild(go);
      if (model) errorEl.append(text('span', '', ' Editing here is paused until it parses again.'));
      errorEl.classList.remove('hidden');
      body.classList.add('stale');
      if (!model) {
        body.querySelectorAll(':scope > :not(.jv-drop)').forEach((n) => n.remove());
      }
    }

    function setMode(m) {
      mode = m;
      if (opts.onModeChange) opts.onModeChange(m);
      render();
    }

    // ---------- edits ----------
    function parentOf(path) {
      return nodeAt(model, path.slice(0, -1));
    }

    function editValue(path, raw) {
      const node = nodeAt(model, path);
      let next;
      if (node.t === 'string') next = { t: 'string', v: raw };
      else if (node.t === 'number') {
        if (!NUMBER_RE.test(raw.trim())) {
          opts.status(`"${raw}" is not a valid JSON number`, true);
          return false;
        }
        next = { t: 'number', raw: raw.trim() };
      } else next = inferValue(raw);
      replaceNode(path, next);
      return true;
    }

    function replaceNode(path, next) {
      if (!path.length) model = next;
      else {
        touch(path.slice(0, -1));
        const parent = parentOf(path);
        const i = path[path.length - 1];
        if (parent.t === 'object') parent.entries[i].v = next;
        else parent.items[i] = next;
      }
      commit();
    }

    function renameKey(path, key) {
      const parent = parentOf(path);
      const i = path[path.length - 1];
      if (parent.entries[i].k === key) return true;
      if (parent.entries.some((e, j) => j !== i && e.k === key)) {
        opts.status(`Key "${key}" already exists here`, true);
        return false;
      }
      const oldId = idOf(path);
      touch(path.slice(0, -1));
      parent.entries[i].k = key;
      const newId = idOf(path);
      expanded = new Set(
        Array.from(expanded, (id) => (id === oldId || id.startsWith(oldId + '.') || id.startsWith(oldId + '[') ? newId + id.slice(oldId.length) : id))
      );
      commit();
      return true;
    }

    function insert(parentPath, index, node, key) {
      const parent = nodeAt(model, parentPath);
      touch(parentPath);
      if (parent.t === 'object') parent.entries.splice(index, 0, { k: uniqueKey(parent, key || 'key'), v: node });
      else parent.items.splice(index, 0, node);
      return [...parentPath, index];
    }

    function addChild(path) {
      const node = nodeAt(model, path);
      const id = idOf(path);
      expanded.add(id);
      const newPath = insert(path, size(node), blank('string'));
      commit();
      startEditFor(newPath, node.t === 'object' ? 'key' : 'value');
    }

    function addAfter(path) {
      const parentPath = path.slice(0, -1);
      const newPath = insert(parentPath, path[path.length - 1] + 1, blank('string'));
      commit();
      startEditFor(newPath, parentOf(newPath).t === 'object' ? 'key' : 'value');
    }

    function duplicate(path) {
      const parent = parentOf(path);
      const i = path[path.length - 1];
      if (parent.t === 'object') insert(path.slice(0, -1), i + 1, clone(parent.entries[i].v), parent.entries[i].k);
      else insert(path.slice(0, -1), i + 1, clone(parent.items[i]));
      commit();
    }

    function remove(path) {
      touch(path.slice(0, -1));
      childList(parentOf(path)).splice(path[path.length - 1], 1);
      commit();
    }

    /** Moves the node at `from` before/after/into the node at `target`. */
    function move(from, target, where) {
      const destParentPath = where === 'into' ? target : target.slice(0, -1);
      if (isPrefix(from, destParentPath) || (where !== 'into' && !target.length)) return;
      const destParent = nodeAt(model, destParentPath);
      let index = where === 'into' ? size(destParent) : target[target.length - 1] + (where === 'after' ? 1 : 0);
      const srcParent = parentOf(from);
      const srcIndex = from[from.length - 1];
      if (srcParent === destParent && (index === srcIndex || index === srcIndex + 1)) return;
      touch(from.slice(0, -1));
      touch(destParentPath);
      const [item] = childList(srcParent).splice(srcIndex, 1);
      if (srcParent === destParent && srcIndex < index) index--;
      const value = srcParent.t === 'object' ? item.v : item;
      if (destParent.t === 'object') {
        const key = srcParent === destParent ? item.k : uniqueKey(destParent, srcParent.t === 'object' ? item.k : 'key');
        destParent.entries.splice(index, 0, { k: key, v: value });
      } else destParent.items.splice(index, 0, value);
      if (where === 'into') expanded.add(idOf(destParentPath));
      commit();
    }

    function idOf(path) {
      let id = '$';
      let node = model;
      for (const i of path) {
        id = childId(id, node, i);
        node = childNode(node, i);
      }
      return id;
    }

    // ---------- inline editing ----------
    function startEdit(target, initial, onCommit) {
      if (editing) editing.finish(false);
      const input = document.createElement('input');
      input.className = 'jv-input';
      input.value = initial;
      input.spellcheck = false;
      const prev = target.textContent;
      target.textContent = '';
      target.appendChild(input);
      target.classList.add('editing');
      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        editing = null;
        if (save && input.value !== initial) {
          if (onCommit(input.value) === false) {
            done = false;
            editing = { finish };
            input.focus();
            return;
          }
        } else {
          target.classList.remove('editing');
          target.textContent = prev;
        }
      };
      editing = { finish };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      });
      input.addEventListener('blur', () => finish(true));
      input.addEventListener('mousedown', (e) => e.stopPropagation());
      input.focus();
      input.select();
    }

    function startEditFor(path, part) {
      const id = idOf(path);
      const row = body.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (!row) return;
      const target = row.querySelector(part === 'key' ? '.jv-key' : '.jv-val');
      if (target) beginEdit(target, path, part);
    }

    function beginEdit(target, path, part) {
      if (part === 'key') {
        const parent = parentOf(path);
        startEdit(target, parent.entries[path[path.length - 1]].k, (v) => renameKey(path, v));
        return;
      }
      const node = nodeAt(model, path);
      if (node.t === 'bool') {
        replaceNode(path, { t: 'bool', v: !node.v });
        return;
      }
      if (isContainer(node)) return;
      startEdit(target, node.t === 'null' ? '' : valueLabel(node), (v) => editValue(path, v));
    }

    function typeMenu(e, path) {
      const node = nodeAt(model, path);
      opts.showMenu(
        e.clientX,
        e.clientY,
        TYPES.map((t) => ({
          label: t,
          hint: typeName(node) === t ? 'current' : '',
          disabled: typeName(node) === t,
          action: () => replaceNode(path, convert(node, t)),
        }))
      );
    }

    function rowMenu(e, path) {
      const node = nodeAt(model, path);
      const items = [];
      if (isContainer(node)) items.push({ label: node.t === 'object' ? 'Add property' : 'Add item', action: () => addChild(path) });
      if (path.length) {
        items.push({ label: 'Insert after', action: () => addAfter(path) });
        items.push({ label: 'Duplicate', action: () => duplicate(path) });
      }
      items.push('-');
      for (const t of TYPES) {
        if (t !== typeName(node)) items.push({ label: `Convert to ${t}`, action: () => replaceNode(path, convert(node, t)) });
      }
      items.push('-', {
        label: 'Copy value',
        action: () =>
          navigator.clipboard
            .writeText(serialize(node, { ...format, trailingNewline: false }))
            .then(() => opts.status('Copied'), (err) => opts.status(String(err), true)),
      });
      if (isContainer(node) && mode === 'tree') items.push({ label: 'Open in grid', action: () => openInGrid(path) });
      if (path.length) items.push('-', { label: 'Delete', danger: true, action: () => remove(path) });
      opts.showMenu(e.clientX, e.clientY, items);
    }

    function openInGrid(path) {
      const steps = [];
      let node = model;
      for (const i of path) {
        steps.push(node.t === 'object' ? { k: node.entries[i].k } : { i });
        node = childNode(node, i);
      }
      gridSteps = steps;
      gridShowAll = false;
      setMode('grid');
    }

    // ---------- rendering ----------
    function render() {
      if (editing) editing.finish(false);
      for (const m in modeBtns) {
        modeBtns[m].classList.toggle('active', m === mode);
        modeBtns[m].setAttribute('aria-pressed', String(m === mode));
      }
      expandBtn.classList.toggle('hidden', mode !== 'tree');
      collapseBtn.classList.toggle('hidden', mode !== 'tree');
      crumbs.classList.toggle('hidden', mode !== 'grid');
      body.querySelectorAll(':scope > :not(.jv-drop)').forEach((n) => n.remove());
      if (!model) return;
      body.appendChild(mode === 'tree' ? renderTree() : renderGrid());
    }

    function actions(path, node) {
      const box = el('span', 'jv-actions');
      if (isContainer(node)) box.appendChild(actionBtn('add-child', node.t === 'object' ? 'Add property' : 'Add item', ICON.plus));
      else if (path.length) box.appendChild(actionBtn('add-after', 'Insert after', ICON.plus));
      if (path.length) {
        box.appendChild(actionBtn('duplicate', 'Duplicate', ICON.copy));
        box.appendChild(actionBtn('delete', 'Delete', ICON.trash));
      }
      return box;
    }

    function actionBtn(action, title, icon) {
      const b = el('button', 'jv-act', icon);
      b.dataset.action = action;
      b.title = title;
      b.tabIndex = -1;
      return b;
    }

    function renderTree() {
      const wrap = el('div', 'jv-tree');
      const walk = (node, path, id, label, depth, line) => {
        const row = el('div', 'jv-row');
        row.dataset.id = id;
        row._path = path;
        row._line = line;
        row.style.paddingLeft = 6 + depth * 16 + 'px';
        row.appendChild(path.length ? el('span', 'jv-handle', ICON.grip) : el('span', 'jv-handle none'));
        const container = isContainer(node);
        const open = container && expanded.has(id);
        row.appendChild(el('span', 'jv-twisty' + (container ? '' : ' none') + (open ? ' open' : ''), container ? ICON.chevron : ''));
        if (label.kind === 'key') row.appendChild(text('span', 'jv-key', label.text));
        else row.appendChild(text('span', label.kind === 'index' ? 'jv-index' : 'jv-root', label.text));
        row.appendChild(text('span', 'jv-colon', ':'));
        if (container) row.appendChild(text('span', 'jv-summary', open ? (node.t === 'object' ? `{${size(node)}}` : `[${size(node)}]`) : summary(node)));
        else row.appendChild(text('span', `jv-val jv-${node.t}`, valueLabel(node)));
        const badge = text('span', 'jv-type', typeName(node));
        badge.title = 'Change type';
        row.appendChild(badge);
        row.appendChild(actions(path, node));
        wrap.appendChild(row);
        if (!open) return;
        const kids = childList(node);
        const limit = treeShowAll.has(id) ? kids.length : Math.min(kids.length, TREE_CHILD_LIMIT);
        for (let i = 0; i < limit; i++) {
          const item = kids[i];
          const child = node.t === 'object' ? item.v : item;
          const childLabel = node.t === 'object' ? { kind: 'key', text: item.k } : { kind: 'index', text: String(i) };
          walk(child, [...path, i], childId(id, node, i), childLabel, depth + 1, node.t === 'object' ? item.line : child.line);
        }
        if (limit < kids.length) {
          const more = text('button', 'jv-tool jv-more', `Show all ${kids.length} items (${kids.length - limit} hidden)`);
          more.style.marginLeft = 6 + (depth + 1) * 16 + 36 + 'px';
          more.addEventListener('click', () => {
            treeShowAll.add(id);
            render();
          });
          wrap.appendChild(more);
        }
        if (!size(node)) {
          const empty = text('div', 'jv-empty', node.t === 'object' ? 'empty object' : 'empty array');
          empty.style.paddingLeft = 6 + (depth + 1) * 16 + 36 + 'px';
          wrap.appendChild(empty);
        }
      };
      walk(model, [], '$', { kind: 'root', text: 'root' }, 0, model.line);
      return wrap;
    }

    function resolveGrid() {
      let node = model;
      const path = [];
      const crumbsList = [{ label: 'root', steps: [] }];
      const steps = [];
      for (const step of gridSteps) {
        if (!isContainer(node)) break;
        let i = -1;
        if ('k' in step && node.t === 'object') i = node.entries.findIndex((e) => e.k === step.k);
        else if ('i' in step && node.t === 'array' && step.i < node.items.length) i = step.i;
        if (i < 0) break;
        const child = childNode(node, i);
        if (!isContainer(child)) break;
        steps.push(step);
        crumbsList.push({ label: 'k' in step ? step.k : `[${step.i}]`, steps: steps.slice() });
        path.push(i);
        node = child;
      }
      gridSteps = steps;
      return { node, path, crumbsList };
    }

    function renderGrid() {
      const { node, path, crumbsList } = resolveGrid();
      crumbs.innerHTML = '';
      crumbsList.forEach((c, idx) => {
        if (idx) crumbs.appendChild(text('span', 'jv-crumb-sep', '›'));
        const b = text('button', 'jv-crumb' + (idx === crumbsList.length - 1 ? ' current' : ''), c.label);
        b.addEventListener('click', () => {
          gridSteps = c.steps;
          gridShowAll = false;
          render();
        });
        crumbs.appendChild(b);
      });
      const wrap = el('div', 'jv-grid-wrap');
      if (!isContainer(node)) {
        wrap.appendChild(text('div', 'jv-empty', `${typeName(node)}: ${valueLabel(node)}`));
        return wrap;
      }
      const table = el('table', 'jv-grid');
      const thead = el('thead');
      const tbody = el('tbody');
      const headRow = el('tr');
      thead.appendChild(headRow);
      table.append(thead, tbody);
      const list = childList(node);
      const objectRows = node.t === 'array' && list.some((item) => item.t === 'object');
      const columns = [];
      if (objectRows) {
        const seen = new Set();
        for (const item of list) {
          if (item.t !== 'object') continue;
          for (const e of item.entries) {
            if (!seen.has(e.k)) {
              seen.add(e.k);
              columns.push(e.k);
            }
          }
        }
      }
      const th = (label, cls) => headRow.appendChild(text('th', cls || '', label));
      th('', 'jv-gh');
      if (node.t === 'object') {
        th('Key');
        th('Value');
        th('Type', 'jv-gtype');
      } else if (objectRows) {
        th('#', 'jv-gidx');
        for (const c of columns) {
          const h = th(c, 'jv-col');
          h.title = 'Double-click to rename this key in every row';
          h._column = c;
        }
      } else {
        th('#', 'jv-gidx');
        th('Value');
        th('Type', 'jv-gtype');
      }
      th('', 'jv-gact');

      const limit = gridShowAll ? list.length : Math.min(list.length, GRID_ROW_LIMIT);
      for (let i = 0; i < limit; i++) {
        const tr = el('tr', 'jv-grow');
        const rowPath = [...path, i];
        tr._path = rowPath;
        tr._line = node.t === 'object' ? node.entries[i].line : childNode(node, i).line;
        tr.dataset.id = idOf(rowPath);
        const handle = el('td', 'jv-gh', ICON.grip);
        handle.classList.add('jv-handle');
        tr.appendChild(handle);
        const item = childNode(node, i);
        if (node.t === 'object') {
          const k = text('td', 'jv-key', node.entries[i].k);
          k._path = rowPath;
          tr.append(k, valueCell(item, rowPath), typeCell(item, rowPath));
        } else if (objectRows) {
          tr.appendChild(text('td', 'jv-gidx', String(i)));
          if (item.t !== 'object') {
            const cell = valueCell(item, rowPath);
            cell.colSpan = columns.length || 1;
            tr.appendChild(cell);
          } else {
            for (const c of columns) {
              const idx = item.entries.findIndex((e) => e.k === c);
              if (idx < 0) {
                const cell = el('td', 'jv-val jv-missing');
                cell._missing = { rowPath, key: c };
                tr.appendChild(cell);
              } else tr.appendChild(valueCell(item.entries[idx].v, [...rowPath, idx]));
            }
          }
        } else {
          tr.appendChild(text('td', 'jv-gidx', String(i)));
          tr.append(valueCell(item, rowPath), typeCell(item, rowPath));
        }
        const act = el('td', 'jv-gact');
        act.appendChild(actionBtn('duplicate', 'Duplicate', ICON.copy));
        act.appendChild(actionBtn('delete', 'Delete', ICON.trash));
        tr.appendChild(act);
        tbody.appendChild(tr);
      }
      wrap.appendChild(table);
      if (!list.length) wrap.appendChild(text('div', 'jv-empty', node.t === 'object' ? 'empty object' : 'empty array'));
      const footer = el('div', 'jv-grid-footer');
      if (limit < list.length) {
        const more = text('button', 'jv-tool', `Show all ${list.length} rows`);
        more.addEventListener('click', () => {
          gridShowAll = true;
          render();
        });
        footer.appendChild(more);
      }
      const addRow = text('button', 'jv-tool', node.t === 'object' ? 'Add property' : 'Add row');
      addRow.addEventListener('click', () => {
        let value = blank('string');
        if (objectRows) value = { t: 'object', entries: columns.map((k) => ({ k, v: { t: 'null' } })) };
        const newPath = insert(path, list.length, value);
        gridShowAll = true;
        commit();
        startEditFor(newPath, node.t === 'object' ? 'key' : 'value');
      });
      footer.appendChild(addRow);
      if (objectRows) {
        const addCol = text('button', 'jv-tool', 'Add column');
        addCol.addEventListener('click', () => {
          const base = 'column';
          let key = base;
          for (let n = 2; columns.includes(key); n++) key = `${base}${n}`;
          touch(path);
          for (const item of list) {
            if (item.t !== 'object') continue;
            item.dirty = true;
            item.entries.push({ k: key, v: { t: 'null' } });
          }
          commit();
          const h = Array.from(body.querySelectorAll('th.jv-col')).find((x) => x._column === key);
          if (h) renameColumn(h, path, key);
        });
        footer.appendChild(addCol);
      }
      wrap.appendChild(footer);
      return wrap;
    }

    function valueCell(node, path) {
      if (isContainer(node)) {
        const td = el('td', 'jv-val');
        const chip = text('button', 'jv-chip', node.t === 'object' ? `{${size(node)}}` : `[${size(node)}]`);
        chip.title = 'Open';
        chip.dataset.action = 'drill';
        td.appendChild(chip);
        td._path = path;
        return td;
      }
      const td = text('td', `jv-val jv-${node.t}`, valueLabel(node));
      td._path = path;
      return td;
    }

    function typeCell(node, path) {
      const td = el('td', 'jv-gtype');
      const badge = text('span', 'jv-type', typeName(node));
      badge._path = path;
      td.appendChild(badge);
      return td;
    }

    function renameColumn(th, path, oldKey) {
      startEdit(th, oldKey, (key) => {
        if (!key || key === oldKey) return true;
        const arr = nodeAt(model, path);
        const clash = arr.items.some((item) => item.t === 'object' && item.entries.some((e) => e.k === key));
        if (clash) {
          opts.status(`Some rows already have a "${key}" key`, true);
          return false;
        }
        touch(path);
        for (const item of arr.items) {
          if (item.t !== 'object') continue;
          const e = item.entries.find((x) => x.k === oldKey);
          if (e) {
            e.k = key;
            item.dirty = true;
          }
        }
        commit();
        return true;
      });
    }

    // ---------- events ----------
    modes.addEventListener('click', (e) => {
      const b = e.target.closest('.jv-mode');
      if (b && b.dataset.mode !== mode) setMode(b.dataset.mode);
    });
    expandBtn.addEventListener('click', () => {
      if (!model) return;
      let rows = 0;
      const queue = [[model, '$']];
      for (let q = 0; q < queue.length; q++) {
        const [node, id] = queue[q];
        if (!isContainer(node)) continue;
        const n = Math.min(size(node), TREE_CHILD_LIMIT);
        if (rows + n > EXPAND_ALL_LIMIT) {
          opts.status(`Expanded as much as fits in ${EXPAND_ALL_LIMIT} rows`);
          break;
        }
        rows += n;
        expanded.add(id);
        for (let i = 0; i < n; i++) queue.push([childNode(node, i), childId(id, node, i)]);
      }
      render();
    });
    collapseBtn.addEventListener('click', () => {
      expanded = new Set(['$']);
      render();
    });

    const pathOf = (node) => {
      for (let n = node; n && n !== body; n = n.parentElement) if (n._path) return n._path;
      return null;
    };
    const live = () => model && !body.classList.contains('stale');

    body.addEventListener('click', (e) => {
      if (!live() || dragState) return;
      const act = e.target.closest('[data-action]');
      const row = e.target.closest('.jv-row, .jv-grow');
      if (act) {
        const path = pathOf(act) || (row && row._path);
        if (!path) return;
        const action = act.dataset.action;
        if (action === 'add-child') addChild(path);
        else if (action === 'add-after') addAfter(path);
        else if (action === 'duplicate') duplicate(row._path);
        else if (action === 'delete') remove(row._path);
        else if (action === 'drill') openInGrid(path);
        return;
      }
      const missing = e.target.closest('.jv-missing');
      if (missing) {
        const { rowPath, key } = missing._missing;
        startEdit(missing, '', (v) => {
          if (!v.trim()) return true;
          touch(rowPath);
          nodeAt(model, rowPath).entries.push({ k: key, v: inferValue(v) });
          commit();
          return true;
        });
        return;
      }
      const th = e.target.closest('th.jv-col');
      if (th) return;
      const badge = e.target.closest('.jv-type');
      if (badge) {
        typeMenu(e, badge._path || row._path);
        return;
      }
      const twisty = e.target.closest('.jv-twisty:not(.none), .jv-summary');
      if (twisty && row) {
        const id = row.dataset.id;
        if (expanded.has(id)) expanded.delete(id);
        else expanded.add(id);
        render();
        return;
      }
      const key = e.target.closest('.jv-key');
      if (key) {
        beginEdit(key, key._path || row._path, 'key');
        return;
      }
      const val = e.target.closest('.jv-val');
      if (val && (val._path || row)) {
        beginEdit(val, val._path || row._path, 'value');
        return;
      }
      if (row && row._line !== undefined) opts.onReveal(row._line, 0);
    });

    body.addEventListener('dblclick', (e) => {
      const th = e.target.closest('th.jv-col');
      if (th && live()) renameColumn(th, resolveGrid().path, th._column);
    });

    body.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.jv-row, .jv-grow');
      if (!row || !live()) return;
      e.preventDefault();
      rowMenu(e, pathOf(e.target) || row._path);
    });

    host.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) opts.onRedo();
        else opts.onUndo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        opts.onRedo();
      }
    });

    // Reordering with plain mouse events: HTML5 drag & drop is taken over by the window's file drop.
    let dragState = null;
    body.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !live()) return;
      const handle = e.target.closest('.jv-handle:not(.none)');
      const row = handle && handle.closest('.jv-row, .jv-grow');
      if (!row) return;
      e.preventDefault();
      dragState = { row, from: row._path, x: e.clientX, y: e.clientY, active: false, drop: null };
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragState) return;
      if (!dragState.active) {
        if (Math.abs(e.clientY - dragState.y) + Math.abs(e.clientX - dragState.x) < 4) return;
        dragState.active = true;
        dragState.row.classList.add('dragging');
        document.body.classList.add('jv-dragging');
      }
      const over = document.elementFromPoint(e.clientX, e.clientY);
      const target = over && over.closest('.jv-row, .jv-grow');
      if (!target || !body.contains(target) || !target._path) {
        dragState.drop = null;
        indicator.classList.add('hidden');
        return;
      }
      const r = target.getBoundingClientRect();
      const node = nodeAt(model, target._path);
      const rel = (e.clientY - r.top) / r.height;
      let where = rel < 0.5 ? 'before' : 'after';
      if (mode === 'tree' && isContainer(node) && rel > 0.3 && rel < 0.7) where = 'into';
      if (mode === 'grid' && target._path.length !== dragState.from.length) where = null;
      if (!target._path.length && where !== 'into') where = null;
      if (where && isPrefix(dragState.from, where === 'into' ? target._path : target._path.slice(0, -1))) where = null;
      dragState.drop = where ? { target: target._path, where } : null;
      if (!where) {
        indicator.classList.add('hidden');
        return;
      }
      const b = body.getBoundingClientRect();
      indicator.classList.remove('hidden');
      indicator.classList.toggle('into', where === 'into');
      const keyEl = target.querySelector('.jv-key, .jv-index, .jv-gidx') || target;
      const left = mode === 'tree' ? keyEl.getBoundingClientRect().left - b.left : 0;
      indicator.style.left = left + 'px';
      indicator.style.width = Math.max(40, r.right - b.left - left) + 'px';
      if (where === 'into') {
        indicator.style.top = r.top - b.top + body.scrollTop + 'px';
        indicator.style.height = r.height + 'px';
      } else {
        indicator.style.top = (where === 'before' ? r.top : r.bottom) - b.top + body.scrollTop - 1 + 'px';
        indicator.style.height = '';
      }
    });
    const endDrag = (apply) => {
      if (!dragState) return;
      const { drop, active, row, from } = dragState;
      row.classList.remove('dragging');
      document.body.classList.remove('jv-dragging');
      indicator.classList.add('hidden');
      // Let the click that follows mouseup see the drag before it is cleared.
      setTimeout(() => (dragState = null), 0);
      if (apply && active && drop) move(from, drop.target, drop.where);
    };
    window.addEventListener('mouseup', () => endDrag(true));
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && dragState) endDrag(false);
    });

    return { load, update, setMode, showSchema };
  }

  window.MarviteJson = { create, parse, serialize, detectFormat, layout };
})();
