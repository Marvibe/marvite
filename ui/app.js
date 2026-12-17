(function () {
  'use strict';

  const TAURI = window.__TAURI__;
  const invoke = TAURI.core.invoke;
  const appWindow = TAURI.window.getCurrentWindow();
  const R = window.ParchmentRender;
  const $ = (sel) => document.querySelector(sel);

  const PANELS = ['tree', 'editor', 'preview'];
  const MD_EXT = /\.(md|markdown|mdown|mkd|mdx)$/i;
  const JSON_EXT = /\.json$/i;
  const DOC_EXT = /\.(md|markdown|mdown|mkd|mdx|json)$/i;
  const kindOf = (path) => (JSON_EXT.test(path) ? 'json' : 'markdown');
  const MODES = {
    markdown: { name: 'gfm', highlightFormatting: true, fencedCodeBlockHighlighting: true },
    json: { name: 'javascript', json: true },
  };
  const PREFS_KEY = 'parchment.prefs';

  const defaults = {
    panels: { tree: true, editor: true, preview: true },
    treeWidth: 260,
    split: 0.5,
    dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    autosave: false,
    jsonMode: 'tree',
  };
  const prefs = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return { ...defaults, ...saved, panels: { ...defaults.panels, ...(saved.panels || {}) } };
    } catch (_) {
      return { ...defaults };
    }
  })();
  if (!PANELS.some((p) => prefs.panels[p])) prefs.panels.editor = true;
  const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

  const state = {
    project: null,
    tree: [],
    expanded: new Set(),
    selected: null,
    file: null,
    cleanGen: 0,
  };

  // ---------- path helpers ----------
  const sepOf = (p) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
  const basename = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
  const dirname = (p) => {
    const sep = sepOf(p);
    const i = p.lastIndexOf(sep);
    return i <= 0 ? sep : p.slice(0, i);
  };
  const isInside = (child, parent) => child === parent || child.startsWith(parent + sepOf(parent));
  function resolvePath(base, rel) {
    const sep = sepOf(base);
    const parts = (rel.startsWith('/') ? rel : base + sep + rel).split(/[\\/]/);
    const out = [];
    for (const part of parts) {
      if (part === '' || part === '.') continue;
      if (part === '..') out.pop();
      else out.push(part);
    }
    return (sep === '/' ? '/' : '') + out.join(sep);
  }
  const relToProject = (p) =>
    state.project && isInside(p, state.project.path) ? p.slice(state.project.path.length + 1) : p;

  // ---------- small UI helpers ----------
  let statusTimer = null;
  function status(msg, isError = false) {
    const el = $('#status-msg');
    el.textContent = msg;
    el.classList.toggle('error', isError);
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => (el.textContent = ''), isError ? 6000 : 2500);
  }
  const fail = (e) => status(String(e), true);
  window.addEventListener('error', (e) => fail(e.message));
  window.addEventListener('unhandledrejection', (e) => fail(e.reason));

  function debounce(fn, ms) {
    let t = null;
    const d = (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), typeof ms === 'function' ? ms() : ms);
    };
    d.cancel = () => clearTimeout(t);
    return d;
  }

  // ---------- context menu ----------
  const menuEl = $('#menu');
  function showMenu(x, y, items) {
    menuEl.innerHTML = '';
    for (const item of items) {
      if (item === '-') {
        menuEl.appendChild(Object.assign(document.createElement('div'), { className: 'menu-sep' }));
        continue;
      }
      const btn = document.createElement('button');
      btn.className = 'menu-item' + (item.danger ? ' danger' : '');
      btn.textContent = item.label;
      if (item.hint) {
        const hint = document.createElement('span');
        hint.className = 'menu-hint';
        hint.textContent = item.hint;
        btn.appendChild(hint);
      }
      btn.disabled = !!item.disabled;
      btn.addEventListener('click', () => {
        hideMenu();
        item.action();
      });
      menuEl.appendChild(btn);
    }
    menuEl.classList.remove('hidden');
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
    menuEl.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
  }
  const hideMenu = () => menuEl.classList.add('hidden');
  document.addEventListener('mousedown', (e) => {
    if (!menuEl.contains(e.target)) hideMenu();
  });
  window.addEventListener('blur', hideMenu);

  // ---------- modal dialogs ----------
  let modalResolve = null;
  function openModal({ title, text = '', fields = [], okLabel = 'OK', danger = false }) {
    if (modalResolve) modalResolve(null);
    $('#modal-title').textContent = title;
    $('#modal-text').textContent = text;
    $('#modal-text').classList.toggle('hidden', !text);
    const ok = $('#modal-ok');
    ok.textContent = okLabel;
    ok.classList.toggle('danger', danger);
    const host = $('#modal-fields');
    host.innerHTML = '';
    const inputs = {};
    for (const f of fields) {
      const label = document.createElement('label');
      if (f.type === 'checkbox') {
        label.className = 'field check';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!f.value;
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + f.label));
        if (f.help) label.appendChild(Object.assign(document.createElement('small'), { textContent: f.help }));
        host.appendChild(label);
        inputs[f.id] = { input, field: f };
        continue;
      }
      label.className = 'field';
      label.innerHTML = `<span>${R.escapeHtml(f.label)}</span>`;
      const row = document.createElement('div');
      row.className = 'field-row';
      let input;
      if (f.type === 'select') {
        input = document.createElement('select');
        for (const [value, text] of f.options) {
          input.appendChild(Object.assign(document.createElement('option'), { value, textContent: text }));
        }
        input.value = f.value;
      } else {
        input = document.createElement('input');
        input.type = 'text';
        input.value = f.value || '';
        input.spellcheck = false;
        if (f.placeholder) input.placeholder = f.placeholder;
      }
      row.appendChild(input);
      if (f.type === 'folder') {
        const browse = document.createElement('button');
        browse.type = 'button';
        browse.textContent = 'Browse…';
        browse.addEventListener('click', async () => {
          const picked = await pickFolder(f.label);
          if (picked) input.value = picked;
        });
        row.appendChild(browse);
      }
      label.appendChild(row);
      if (f.help) label.appendChild(Object.assign(document.createElement('small'), { textContent: f.help }));
      host.appendChild(label);
      inputs[f.id] = { input, field: f };
    }
    $('#modal-backdrop').classList.remove('hidden');
    const first = fields.length ? inputs[fields[0].id] : null;
    setTimeout(() => {
      if (first) {
        first.input.focus();
        const sel = first.field.select;
        if (first.input.type !== 'text') return;
        if (sel) first.input.setSelectionRange(sel[0], sel[1]);
        else first.input.select();
      } else ok.focus();
    }, 0);
    return new Promise((resolve) => {
      modalResolve = (val) => {
        modalResolve = null;
        $('#modal-backdrop').classList.add('hidden');
        resolve(val);
      };
      modalResolve.collect = () =>
        Object.fromEntries(
          Object.entries(inputs).map(([k, v]) => [k, v.input.type === 'checkbox' ? v.input.checked : v.input.value.trim()])
        );
    });
  }
  $('#modal').addEventListener('submit', (e) => {
    e.preventDefault();
    if (modalResolve) modalResolve(modalResolve.collect());
  });
  $('#modal-cancel').addEventListener('click', () => modalResolve && modalResolve(null));
  $('#modal-backdrop').addEventListener('mousedown', (e) => {
    if (e.target.id === 'modal-backdrop' && modalResolve) modalResolve(null);
  });

  async function prompt(title, value, opts = {}) {
    const res = await openModal({ title, fields: [{ id: 'v', label: opts.label || 'Name', value, select: opts.select }], okLabel: opts.okLabel });
    return res && res.v ? res.v : null;
  }
  async function confirm(title, text, okLabel = 'OK', danger = false) {
    return (await openModal({ title, text, okLabel, danger })) !== null;
  }

  async function pickFolder(title) {
    try {
      const picked = await invoke('plugin:dialog|open', { options: { directory: true, multiple: false, title } });
      return Array.isArray(picked) ? picked[0] : picked;
    } catch (e) {
      fail(e);
      return null;
    }
  }

  // ---------- editor ----------
  const cm = CodeMirror($('#editor-host'), {
    mode: MODES.markdown,
    lineWrapping: true,
    styleActiveLine: true,
    indentUnit: 2,
    tabSize: 4,
    indentWithTabs: false,
    inputStyle: 'contenteditable',
    spellcheck: true,
    extraKeys: {
      Enter: 'newlineAndIndentContinueMarkdownList',
      Tab: (ed) => (ed.somethingSelected() ? ed.indentSelection('add') : ed.replaceSelection('  ')),
      'Shift-Tab': 'indentLess',
    },
  });

  const isDirty = () => !!state.file && !cm.isClean(state.cleanGen);

  function updateTitle() {
    const dirty = isDirty();
    $('#dirty-dot').classList.toggle('hidden', !dirty);
    $('#doc-title').textContent = state.file ? basename(state.file.path) : '';
    const parts = [];
    if (state.file) parts.push(basename(state.file.path) + (dirty ? ' •' : ''));
    if (state.project) parts.push(state.project.name);
    parts.push('Parchment');
    appWindow.setTitle(parts.join(' — ')).catch(() => {});
  }

  function updateCounts() {
    const text = cm.getValue();
    if (state.file && state.file.kind === 'json') {
      $('#status-words').textContent = `${cm.lineCount()} lines · ${text.length} chars`;
      return;
    }
    const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu) || []).length;
    $('#status-words').textContent = state.file ? `${words} words · ${text.length} chars` : '';
  }

  function updateCursor() {
    const c = cm.getCursor();
    $('#status-pos').textContent = state.file ? `Ln ${c.line + 1}, Col ${c.ch + 1}` : '';
  }

  async function save() {
    if (!state.file) return true;
    const gen = cm.changeGeneration();
    try {
      await invoke('write_file', { path: state.file.path, content: cm.getValue() });
      state.cleanGen = gen;
      updateTitle();
      status('Saved');
      return true;
    } catch (e) {
      fail('Save failed: ' + e);
      return false;
    }
  }

  const autosave = debounce(() => {
    if (prefs.autosave && isDirty()) save();
  }, 1500);

  // Saves pending edits before the current document goes away. Returns false to abort.
  async function settleCurrent() {
    if (!isDirty()) return true;
    if (await save()) return true;
    return confirm('Discard changes?', `"${basename(state.file.path)}" could not be saved.`, 'Discard', true);
  }

  function showWelcome(show) {
    $('#welcome').classList.toggle('hidden', !show);
    $('#editor-host').classList.toggle('hidden', show);
    if (show) renderWelcome();
  }

  async function openFile(path, { focusEditor = true } = {}) {
    if (state.file && state.file.path === path) return;
    if (!(await settleCurrent())) return;
    let content;
    try {
      content = await invoke('read_file', { path });
    } catch (e) {
      fail(e);
      return;
    }
    const kind = kindOf(path);
    cm.swapDoc(CodeMirror.Doc(content, MODES[kind]));
    cm.setOption('spellcheck', kind === 'markdown');
    state.cleanGen = cm.changeGeneration(true);
    state.file = { path, kind };
    showPreviewKind(kind);
    if (kind === 'json') jsonView.load(content);
    state.selected = path;
    if (state.project && isInside(path, state.project.path)) {
      localStorage.setItem('parchment.lastFile.' + state.project.path, path);
    }
    for (let d = dirname(path); state.project && isInside(d, state.project.path) && d !== state.project.path; d = dirname(d)) {
      state.expanded.add(d);
    }
    showWelcome(false);
    renderTree();
    updateTitle();
    updateCounts();
    updateCursor();
    $('#status-path').textContent = relToProject(path);
    renderPreview(true);
    cm.refresh();
    if (prefs.panels.editor && focusEditor) cm.focus();
  }

  function closeFile() {
    state.file = null;
    showPreviewKind('markdown');
    cm.swapDoc(CodeMirror.Doc('', MODES.markdown));
    state.cleanGen = cm.changeGeneration(true);
    $('#status-path').textContent = state.project ? state.project.path : '';
    showWelcome(true);
    updateTitle();
    updateCounts();
    updateCursor();
    renderPreview(true);
  }

  cm.on('changes', () => {
    updateTitle();
    renderPreviewSoon();
    autosave();
  });
  cm.on('cursorActivity', updateCursor);
  // ---------- preview ----------
  const previewEl = $('#preview');
  const previewPane = $('#panel-preview');
  const jsonHost = $('#json-view');

  function showPreviewKind(kind) {
    previewEl.classList.toggle('hidden', kind === 'json');
    jsonHost.classList.toggle('hidden', kind !== 'json');
    previewPane.scrollTop = 0;
  }

  /** Puts text produced by the JSON view into the editor as one undoable change. */
  function applyEditorText(text) {
    const { left, top } = cm.getScrollInfo();
    const cursor = cm.getCursor();
    cm.operation(() => {
      cm.replaceRange(text, CodeMirror.Pos(cm.firstLine(), 0), CodeMirror.Pos(cm.lastLine()), 'jsonview');
      cm.setCursor(cursor);
      cm.scrollTo(left, top);
    });
  }

  let revealMark = null;
  function revealLine(line, ch = 0) {
    if (!prefs.panels.editor) return;
    cm.setCursor({ line, ch });
    const y = cm.heightAtLine(line, 'local');
    cm.scrollTo(null, Math.max(0, y - cm.getScrollInfo().clientHeight / 3));
    if (revealMark !== null) cm.removeLineClass(revealMark, 'background', 'reveal-line');
    revealMark = cm.addLineClass(line, 'background', 'reveal-line');
    const mark = revealMark;
    setTimeout(() => {
      cm.removeLineClass(mark, 'background', 'reveal-line');
      if (revealMark === mark) revealMark = null;
    }, 1200);
  }

  const jsonView = window.ParchmentJson.create(jsonHost, {
    mode: prefs.jsonMode,
    onModeChange: (mode) => {
      prefs.jsonMode = mode;
      savePrefs();
    },
    onEdit: applyEditorText,
    onReveal: revealLine,
    onUndo: () => cm.undo(),
    onRedo: () => cm.redo(),
    showMenu: (x, y, items) => showMenu(x, y, items),
    status,
  });
  let renderSeq = 0;
  let lineAnchors = [];
  let lastRenderMs = 0;
  const debugTimings = localStorage.getItem('parchment.debug') === '1';

  // Large documents get a longer pause before re-rendering, scaled by how long the last render took.
  const renderPreviewSoon = debounce(
    () => renderPreview(),
    () => Math.min(800, Math.max(cm.getValue().length > 60000 ? 250 : 100, lastRenderMs * 2))
  );

  // Attributes that change when lines shift; blocks are compared without them.
  const VOLATILE_ATTRS = /\s(?:data-line|data-task-line|data-mermaid)="[^"]*"/g;
  const VOLATILE_SELECTOR = '[data-line], [data-task-line], [data-mermaid]';

  function blockKey(el, sources) {
    if (el.classList.contains('mermaid-block')) return 'mermaid\0' + sources[+el.dataset.mermaid];
    return el.outerHTML.replace(VOLATILE_ATTRS, '');
  }

  function copyVolatileAttrs(from, to) {
    const src = [from, ...from.querySelectorAll(VOLATILE_SELECTOR)];
    const dst = [to, ...to.querySelectorAll(VOLATILE_SELECTOR)];
    if (src.length !== dst.length) return false;
    for (let i = 0; i < src.length; i++) {
      for (const name of ['data-line', 'data-task-line', 'data-mermaid']) {
        const v = src[i].getAttribute(name);
        if (v !== null && dst[i].getAttribute(name) !== v) dst[i].setAttribute(name, v);
      }
    }
    return true;
  }

  /**
   * Replaces only the run of top-level blocks that changed, so rendered diagrams, loaded images
   * and the layout of untouched blocks survive each keystroke. Returns the inserted nodes.
   */
  function patchPreview(html, sources) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    for (const n of Array.from(tpl.content.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) {
        const span = document.createElement('span');
        n.replaceWith(span);
        span.appendChild(n);
      }
    }
    const next = Array.from(tpl.content.children);
    const prev = Array.from(previewEl.children);
    if (!prev.length || prev.some((el) => el._key === undefined)) {
      previewEl.replaceChildren(...next);
      next.forEach((el) => (el._key = blockKey(el, sources)));
      return next;
    }
    const keys = next.map((el) => blockKey(el, sources));
    let head = 0;
    while (head < prev.length && head < next.length && prev[head]._key === keys[head] && copyVolatileAttrs(next[head], prev[head])) head++;
    let tail = 0;
    while (
      tail < prev.length - head &&
      tail < next.length - head &&
      prev[prev.length - 1 - tail]._key === keys[next.length - 1 - tail] &&
      copyVolatileAttrs(next[next.length - 1 - tail], prev[prev.length - 1 - tail])
    ) {
      tail++;
    }
    const inserted = next.slice(head, next.length - tail);
    inserted.forEach((el, i) => (el._key = keys[head + i]));
    const before = prev[prev.length - tail] || null;
    const removed = prev.slice(head, prev.length - tail);
    // A diagram being edited keeps showing its last good render until the new source renders.
    const oldDiagrams = removed.filter((el) => el._svg);
    const newDiagrams = inserted.filter((el) => el.classList.contains('mermaid-block'));
    if (oldDiagrams.length === newDiagrams.length) newDiagrams.forEach((el, i) => R.showStaleMermaid(el, oldDiagrams[i]._svg));
    for (const el of removed) el.remove();
    for (const el of inserted) previewEl.insertBefore(el, before);
    return inserted;
  }

  async function renderPreview(resetScroll = false, full = resetScroll) {
    renderPreviewSoon.cancel();
    updateCounts();
    const seq = ++renderSeq;
    if (!state.file) {
      previewEl.innerHTML = '<div class="preview-empty">Nothing to preview</div>';
      lineAnchors = [];
      return;
    }
    if (state.file.kind === 'json') {
      lineAnchors = [];
      jsonView.update(cm.getValue());
      return;
    }
    const t0 = performance.now();
    const out = R.toHtml(cm.getValue());
    if (full) previewEl.replaceChildren();
    const inserted = patchPreview(out.html, out.mermaid);
    fixLocalRefs(inserted);
    if (resetScroll) previewPane.scrollTop = 0;
    collectAnchors();
    syncFrom('editor');
    lastRenderMs = performance.now() - t0;
    if (debugTimings) status(`Preview: ${Math.round(lastRenderMs)} ms, ${inserted.length}/${previewEl.children.length} blocks rebuilt`);
    const t1 = performance.now();
    await R.renderMermaid(previewEl, out.mermaid, {
      viewport: previewPane,
      isStale: () => seq !== renderSeq,
      onProgress: () => {
        collectAnchors();
        syncFrom('editor');
      },
    });
    if (debugTimings && seq === renderSeq && out.mermaid.length) {
      status(`Preview: ${Math.round(lastRenderMs)} ms, diagrams: ${Math.round(performance.now() - t1)} ms`);
    }
  }

  function fixLocalRefs(nodes) {
    const base = dirname(state.file.path);
    const imgs = nodes.flatMap((n) => (n.matches('img[src]') ? [n] : Array.from(n.querySelectorAll('img[src]'))));
    imgs.forEach((img) => {
      const src = img.getAttribute('src');
      if (/^(https?:|data:|blob:|asset:)/i.test(src)) return;
      let decoded = src;
      try {
        decoded = decodeURI(src);
      } catch (_) {}
      img.src = TAURI.core.convertFileSrc(resolvePath(base, decoded.split(/[?#]/)[0]));
    });
  }

  /**
   * Collects (source line, preview offset) pairs from every block stamped with a source line,
   * kept strictly increasing on both axes so they form a piecewise-linear scroll map.
   */
  function collectAnchors() {
    lineAnchors = [];
    if (!state.file) return;
    const top = previewPane.getBoundingClientRect().top - previewPane.scrollTop;
    const lastLine = cm.lastLine();
    const raw = Array.from(previewEl.querySelectorAll('[data-line]'))
      .map((el) => ({ line: +el.dataset.line, p: el.getBoundingClientRect().top - top }))
      .filter((a) => a.line <= lastLine)
      .sort((a, b) => a.line - b.line || a.p - b.p);
    let prev = { line: 0, p: 0 };
    lineAnchors.push(prev);
    for (const a of raw) {
      if (a.line > prev.line && a.p > prev.p) {
        prev = a;
        lineAnchors.push(a);
      }
    }
    const end = { line: Infinity, p: previewPane.scrollHeight };
    if (end.p > prev.p) lineAnchors.push(end);
  }

  // Editor heights are read live: CodeMirror only estimates wrapped lines it hasn't drawn yet
  // and corrects them as they scroll into view.
  function editorHeight(anchor) {
    return anchor.line === Infinity ? cm.getScrollInfo().height : cm.heightAtLine(anchor.line, 'local');
  }

  function mapAnchors(value, toPreview) {
    const pts = lineAnchors;
    const pos = toPreview ? editorHeight : (a) => a.p;
    let lo = 0;
    let hi = pts.length - 1;
    if (value <= pos(pts[lo])) return toPreview ? pts[lo].p : editorHeight(pts[lo]);
    if (value >= pos(pts[hi])) return toPreview ? pts[hi].p : editorHeight(pts[hi]);
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pos(pts[mid]) <= value) lo = mid;
      else hi = mid;
    }
    const a = { e: editorHeight(pts[lo]), p: pts[lo].p };
    const b = { e: editorHeight(pts[hi]), p: pts[hi].p };
    const [from, to] = toPreview ? ['e', 'p'] : ['p', 'e'];
    if (b[from] <= a[from]) return a[to];
    return a[to] + ((value - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
  }

  // Scroll positions this code set itself, so the echoing scroll event doesn't sync back.
  let expectedPreviewTop = -1;
  let expectedEditorTop = -1;
  let syncFrame = 0;
  let syncSource = null;
  const SYNC_OFFSET = 8;

  function syncFrom(source) {
    if (!prefs.panels.editor || !prefs.panels.preview || !state.file || lineAnchors.length < 2) return;
    const info = cm.getScrollInfo();
    const previewMax = previewPane.scrollHeight - previewPane.clientHeight;
    if (source === 'editor') {
      let target;
      if (info.top <= 0) target = 0;
      else if (info.top + info.clientHeight >= info.height - 2) target = previewMax;
      else target = mapAnchors(info.top + SYNC_OFFSET, true) - SYNC_OFFSET;
      target = Math.round(Math.max(0, Math.min(previewMax, target)));
      if (Math.abs(previewPane.scrollTop - target) < 1) return;
      previewPane.scrollTop = target;
      expectedPreviewTop = previewPane.scrollTop;
    } else {
      const editorMax = info.height - info.clientHeight;
      const pTop = previewPane.scrollTop;
      let target;
      if (pTop <= 0) target = 0;
      else if (pTop >= previewMax - 2) target = editorMax;
      else target = mapAnchors(pTop + SYNC_OFFSET, false) - SYNC_OFFSET;
      target = Math.round(Math.max(0, Math.min(editorMax, target)));
      if (Math.abs(info.top - target) < 1) return;
      cm.scrollTo(null, target);
      expectedEditorTop = cm.getScrollInfo().top;
    }
  }

  function scheduleSync(source) {
    syncSource = source;
    if (syncFrame) return;
    syncFrame = requestAnimationFrame(() => {
      syncFrame = 0;
      syncFrom(syncSource);
    });
  }

  cm.on('scroll', () => {
    const top = cm.getScrollInfo().top;
    if (expectedEditorTop >= 0 && Math.abs(top - expectedEditorTop) < 2) return;
    expectedEditorTop = -1;
    scheduleSync('editor');
  });
  previewPane.addEventListener('scroll', () => {
    if (expectedPreviewTop >= 0 && Math.abs(previewPane.scrollTop - expectedPreviewTop) < 2) return;
    expectedPreviewTop = -1;
    scheduleSync('preview');
  }, { passive: true });
  // Images change the layout as they load; re-measure once the burst settles.
  const remeasureSoon = debounce(() => {
    collectAnchors();
    syncFrom('editor');
  }, 100);
  previewEl.addEventListener('load', (e) => {
    if (e.target.tagName === 'IMG') remeasureSoon();
  }, true);

  previewEl.addEventListener('click', (e) => {
    const box = e.target.closest('input.task-list-item-checkbox');
    if (box) {
      toggleTask(box);
      return;
    }
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href');
    if (href.startsWith('#')) {
      const target = previewEl.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (/^(https?:|mailto:)/i.test(href)) {
      invoke('plugin:opener|open_url', { url: href }).catch(fail);
    } else if (state.file) {
      let rel = href.split('#')[0];
      try {
        rel = decodeURI(rel);
      } catch (_) {}
      const target = resolvePath(dirname(state.file.path), rel);
      if (DOC_EXT.test(target)) openFile(target);
      else status('Only markdown and JSON files can be opened from links');
    }
  });

  function toggleTask(box) {
    const li = box.closest('[data-task-line]');
    if (!li) return;
    const line = +li.dataset.taskLine;
    const text = cm.getLine(line);
    const m = text && text.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/);
    if (!m) return;
    const ch = m[1].length;
    cm.replaceRange(m[2] === ' ' ? 'x' : ' ', { line, ch }, { line, ch: ch + 1 }, '+task');
  }

  // ---------- file tree ----------
  const treeEl = $('#tree');
  const ICONS = {
    chevron: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
    md: '<svg viewBox="0 0 24 24"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M8.5 16v-4l2 2.2 2-2.2v4M15.5 12v4m-1.3-1.3 1.3 1.3 1.3-1.3"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/></svg>',
    json: '<svg viewBox="0 0 24 24"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M10 11.5c-1 0-1.3.5-1.3 1.2v.6c0 .5-.3.8-.9.8.6 0 .9.3.9.8v.6c0 .7.3 1.2 1.3 1.2M14 11.5c1 0 1.3.5 1.3 1.2v.6c0 .5.3.8.9.8-.6 0-.9.3-.9.8v.6c0 .7-.3 1.2-1.3 1.2"/></svg>',
  };

  async function refreshTree() {
    if (!state.project) return;
    const project = state.project.path;
    try {
      const listing = await invoke('list_tree');
      if (!state.project || state.project.path !== project) return;
      state.tree = listing.nodes;
      state.treeTruncated = listing.truncated;
      state.treeLoaded = true;
    } catch (e) {
      fail(e);
      return;
    }
    renderTree();
  }
  const refreshTreeSoon = debounce(refreshTree, 150);

  function renderTree() {
    treeEl.innerHTML = '';
    if (!state.project) {
      treeEl.innerHTML = '<div class="tree-empty">Open a folder to see its files.</div>';
      return;
    }
    if (!state.treeLoaded) {
      treeEl.innerHTML = '<div class="tree-empty">Scanning folder…</div>';
      return;
    }
    if (!state.tree.length) {
      treeEl.innerHTML = '<div class="tree-empty">This project is empty.<br>Create a file to get started.</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        const row = document.createElement('div');
        row.className = 'tree-row' + (node.isDir ? ' dir' : DOC_EXT.test(node.name) ? ' md' : ' other');
        row.dataset.path = node.path;
        row.dataset.dir = node.isDir ? '1' : '';
        row.style.paddingLeft = 10 + depth * 14 + 'px';
        const open = node.isDir && state.expanded.has(node.path);
        if (open) row.classList.add('open');
        if (state.file && node.path === state.file.path) row.classList.add('active');
        if (node.path === state.selected) row.classList.add('selected');
        row.innerHTML =
          `<span class="twisty">${node.isDir ? ICONS.chevron : ''}</span>` +
          `<span class="ficon">${node.isDir ? ICONS.folder : MD_EXT.test(node.name) ? ICONS.md : JSON_EXT.test(node.name) ? ICONS.json : ICONS.file}</span>`;
        const label = document.createElement('span');
        label.className = 'fname';
        label.textContent = node.name;
        row.appendChild(label);
        row.title = relToProject(node.path);
        frag.appendChild(row);
        if (open) walk(node.children, depth + 1);
      }
    };
    walk(state.tree, 0);
    if (state.treeTruncated) {
      const note = document.createElement('div');
      note.className = 'tree-empty';
      note.textContent = 'Large folder: only the first 20,000 entries are shown. Exclude folders in Project settings.';
      frag.appendChild(note);
    }
    treeEl.appendChild(frag);
  }

  const rowOf = (e) => e.target.closest('.tree-row');

  treeEl.addEventListener('click', (e) => {
    const row = rowOf(e);
    if (!row) {
      state.selected = null;
      renderTree();
      return;
    }
    const path = row.dataset.path;
    state.selected = path;
    if (row.dataset.dir) {
      if (state.expanded.has(path)) state.expanded.delete(path);
      else state.expanded.add(path);
      renderTree();
    } else {
      openFile(path, { focusEditor: false });
    }
  });

  treeEl.addEventListener('dblclick', (e) => {
    const row = rowOf(e);
    if (row && !row.dataset.dir) cm.focus();
  });

  treeEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!state.project) return;
    const row = rowOf(e);
    const path = row ? row.dataset.path : state.project.path;
    const isDir = row ? !!row.dataset.dir : true;
    const isRoot = !row;
    state.selected = row ? path : null;
    renderTree();
    const dir = isDir ? path : dirname(path);
    showMenu(e.clientX, e.clientY, [
      { label: 'New file…', hint: 'Ctrl+N', action: () => newEntry(dir, false) },
      { label: 'New folder…', action: () => newEntry(dir, true) },
      '-',
      ...(isDir || isRoot ? [] : [{ label: 'Open', action: () => openFile(path) }]),
      { label: 'Rename…', hint: 'F2', disabled: isRoot, action: () => renameEntry(path) },
      { label: 'Copy path', action: () => navigator.clipboard.writeText(path).then(() => status('Path copied')) },
      '-',
      { label: 'Move to trash', hint: 'Del', danger: true, disabled: isRoot, action: () => deleteEntry(path) },
    ]);
  });

  treeEl.addEventListener('keydown', (e) => {
    if (!state.selected) return;
    if (e.key === 'F2') {
      e.preventDefault();
      renameEntry(state.selected);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      deleteEntry(state.selected);
    }
  });

  function targetDir() {
    if (!state.project) return null;
    const sel = state.selected;
    if (!sel) return state.project.path;
    const row = treeEl.querySelector(`.tree-row[data-path="${CSS.escape(sel)}"]`);
    return row && row.dataset.dir ? sel : dirname(sel);
  }

  async function newEntry(dir, isDir) {
    if (!state.project) {
      status('Open a project first');
      return;
    }
    dir = dir || targetDir();
    const name = await prompt(isDir ? 'New folder' : 'New file', isDir ? '' : 'untitled.md', {
      select: isDir ? null : [0, 8],
      okLabel: 'Create',
    });
    if (!name) return;
    try {
      const path = await invoke(isDir ? 'create_dir' : 'create_file', { dir, name });
      if (dir !== state.project.path) state.expanded.add(dir);
      state.selected = path;
      await refreshTree();
      if (isDir) state.expanded.add(path);
      else await openFile(path);
      renderTree();
    } catch (e) {
      fail(e);
    }
  }

  function remapPath(p, from, to) {
    return isInside(p, from) ? to + p.slice(from.length) : p;
  }

  async function renameEntry(path) {
    const name = basename(path);
    const dot = name.lastIndexOf('.');
    const newName = await prompt('Rename', name, { select: [0, dot > 0 ? dot : name.length], okLabel: 'Rename' });
    if (!newName || newName === name) return;
    try {
      const dest = await invoke('rename_path', { path, newName });
      if (state.file && isInside(state.file.path, path)) {
        state.file.path = remapPath(state.file.path, path, dest);
        $('#status-path').textContent = relToProject(state.file.path);
        localStorage.setItem('parchment.lastFile.' + state.project.path, state.file.path);
      }
      state.expanded = new Set([...state.expanded].map((p) => remapPath(p, path, dest)));
      state.selected = dest;
      updateTitle();
      await refreshTree();
    } catch (e) {
      fail(e);
    }
  }

  async function deleteEntry(path) {
    const ok = await confirm('Move to trash?', `"${relToProject(path)}" will be moved to the system trash.`, 'Move to trash', true);
    if (!ok) return;
    try {
      await invoke('delete_path', { path });
      if (state.file && isInside(state.file.path, path)) closeFile();
      state.selected = null;
      await refreshTree();
      status('Moved to trash');
    } catch (e) {
      fail(e);
    }
  }

  // ---------- projects ----------
  const README_RE = /^readme\.md$/i;

  async function activateProject(info) {
    state.project = info;
    state.expanded = new Set();
    state.selected = null;
    state.tree = [];
    state.treeLoaded = false;
    state.treeTruncated = false;
    closeFile();
    $('#project-name').textContent = info.name;
    $('#tree-title').textContent = info.name;
    renderTree();
    const [settings] = await Promise.all([invoke('get_project_settings').catch(() => null), refreshTree()]);
    if (!state.tree.some((n) => !n.isDir)) {
      state.tree.filter((n) => n.isDir).forEach((n) => state.expanded.add(n.path));
      renderTree();
    }
    const startup = settings ? settings.startup : 'last';
    let toOpen = null;
    if (startup === 'last') {
      const last = localStorage.getItem('parchment.lastFile.' + info.path);
      if (last && isInside(last, info.path) && (await invoke('path_kind', { path: last })) === 'file') toOpen = last;
    } else if (startup === 'readme') {
      const readme = state.tree.find((n) => !n.isDir && README_RE.test(n.name));
      if (readme) toOpen = readme.path;
    }
    if (toOpen) await openFile(toOpen, { focusEditor: false });
  }

  async function openProject(path) {
    if (!(await settleCurrent())) return;
    try {
      await activateProject(await invoke('open_project', { path }));
    } catch (e) {
      fail(e);
    }
  }

  async function openProjectDialog() {
    const path = await pickFolder('Open folder as project');
    if (path) openProject(path);
  }

  async function newProjectDialog() {
    const res = await openModal({
      title: 'New project',
      text: 'The chosen folder itself becomes the project. It is created if it does not exist; existing files are kept.',
      fields: [
        { id: 'path', label: 'Project folder', value: '', type: 'folder', placeholder: '/home/you/notes/my-project' },
        { id: 'readme', label: 'Add a README.md', value: false, type: 'checkbox', help: 'Only if the folder has none yet.' },
      ],
      okLabel: 'Create',
    });
    if (!res) return;
    if (!res.path) {
      fail('Choose a folder for the project');
      return;
    }
    if (!(await settleCurrent())) return;
    try {
      await activateProject(await invoke('init_project', { path: res.path, createReadme: res.readme }));
    } catch (e) {
      fail(e);
    }
  }

  async function projectSettingsDialog() {
    if (!state.project) return;
    let current;
    try {
      current = await invoke('get_project_settings');
    } catch (e) {
      fail(e);
      return;
    }
    const res = await openModal({
      title: 'Project settings',
      text: `Saved in ${state.project.name}/.parchment/settings.json`,
      fields: [
        {
          id: 'startup',
          label: 'When the project opens',
          type: 'select',
          value: current.startup,
          options: [
            ['last', 'Reopen the last edited file'],
            ['readme', 'Open README.md automatically'],
            ['none', 'Open nothing'],
          ],
        },
        { id: 'markdownOnly', label: 'Show only markdown and JSON files in the tree', type: 'checkbox', value: current.markdownOnly },
        { id: 'exclude', label: 'Folders to skip (comma-separated)', value: current.exclude.join(', ') },
      ],
      okLabel: 'Save',
    });
    if (!res) return;
    const settings = {
      startup: res.startup,
      markdownOnly: res.markdownOnly,
      exclude: res.exclude.split(',').map((x) => x.trim()).filter(Boolean),
    };
    try {
      await invoke('save_project_settings', { settings });
      status('Project settings saved');
      await refreshTree();
    } catch (e) {
      fail(e);
    }
  }

  async function closeProject() {
    if (!(await settleCurrent())) return;
    await invoke('close_project');
    state.project = null;
    state.tree = [];
    closeFile();
    $('#project-name').textContent = 'No project';
    $('#tree-title').textContent = 'Files';
    renderTree();
  }

  // Opens any file: project files normally, others as standalone documents.
  async function openAnyFile(path) {
    if (state.project && isInside(path, state.project.path)) {
      await openFile(path);
      return;
    }
    try {
      await openFile(await invoke('open_external_file', { path }));
    } catch (e) {
      fail(e);
    }
  }

  async function openFileDialog() {
    try {
      const picked = await invoke('plugin:dialog|open', {
        options: {
          multiple: false,
          directory: false,
          title: 'Open markdown file',
          filters: [
            { name: 'Markdown and JSON', extensions: ['md', 'markdown', 'mdown', 'mkd', 'mdx', 'json', 'txt'] },
            { name: 'All files', extensions: ['*'] },
          ],
        },
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (path) await openAnyFile(path);
    } catch (e) {
      fail(e);
    }
  }

  async function projectMenu() {
    const recent = await invoke('recent_projects').catch(() => []);
    const r = $('#project-btn').getBoundingClientRect();
    const others = recent.filter((p) => !state.project || p.path !== state.project.path).slice(0, 8);
    showMenu(r.left, r.bottom + 4, [
      { label: 'Open folder…', hint: 'Ctrl+O', action: openProjectDialog },
      { label: 'New project…', hint: 'Ctrl+Shift+N', action: newProjectDialog },
      { label: 'Open file…', hint: 'Ctrl+Shift+O', action: openFileDialog },
      ...(others.length ? ['-', ...others.map((p) => ({ label: p.name, hint: shortPath(dirname(p.path)), action: () => openProject(p.path) }))] : []),
      ...(state.project
        ? ['-', { label: 'Project settings…', action: projectSettingsDialog }, { label: 'Close project', action: closeProject }]
        : []),
    ]);
  }

  // ---------- drag & drop, external changes ----------
  const dropOverlay = $('#drop-overlay');
  TAURI.webview.getCurrentWebview().onDragDropEvent(async (event) => {
    const { type, paths } = event.payload;
    if (type === 'enter') dropOverlay.classList.toggle('hidden', !(paths && paths.length));
    else if (type === 'leave') dropOverlay.classList.add('hidden');
    else if (type === 'drop') {
      dropOverlay.classList.add('hidden');
      await openPaths(paths);
    }
  });

  // Folders open as projects, files as documents (from drag & drop or the command line).
  async function openPaths(paths) {
    if (!paths || !paths.length) return;
    const first = paths[0];
    const kind = await invoke('path_kind', { path: first });
    if (kind === 'dir') await openProject(first);
    else if (kind === 'file') await openAnyFile(first);
    if (paths.length > 1) status(`Opened ${basename(first)}; only one document can be open at a time`);
  }

  TAURI.event.listen('open-paths', (event) => openPaths(event.payload));

  async function reloadFromDisk() {
    const path = state.file.path;
    if (isDirty()) {
      status(`${basename(path)} changed on disk; your unsaved edits are kept`);
      return;
    }
    let content;
    try {
      content = await invoke('read_file', { path });
    } catch (_) {
      status(`${basename(path)} was moved or deleted on disk`, true);
      return;
    }
    if (!state.file || state.file.path !== path || isDirty() || content === cm.getValue()) return;
    const cursor = cm.getCursor();
    const scroll = cm.getScrollInfo();
    cm.setValue(content);
    state.cleanGen = cm.changeGeneration(true);
    cm.setCursor(cursor);
    cm.scrollTo(scroll.left, scroll.top);
    updateTitle();
    status(`Reloaded ${basename(path)} (changed on disk)`);
  }

  TAURI.event.listen('fs-changed', (event) => {
    refreshTreeSoon();
    if (state.file && event.payload.includes(state.file.path)) reloadFromDisk();
  });

  function shortPath(p) {
    return p.length > 38 ? '…' + p.slice(-37) : p;
  }

  async function renderWelcome() {
    const host = $('#welcome-recent');
    $('#welcome-hint').textContent = state.project
      ? 'Pick a file from the tree, create one with Ctrl+N, or drop a file here.'
      : 'Ctrl+O opens a folder · Ctrl+Shift+N creates a project · or drop a file or folder here';
    host.innerHTML = '';
    if (state.project) return;
    const recent = await invoke('recent_projects').catch(() => []);
    if (!recent.length) return;
    const title = document.createElement('div');
    title.className = 'recent-title';
    title.textContent = 'Recent projects';
    host.appendChild(title);
    for (const p of recent) {
      const row = document.createElement('div');
      row.className = 'recent-row';
      row.innerHTML = `<button class="recent-open"><strong></strong><span class="muted"></span></button><button class="icon-btn sm recent-forget" title="Remove from list">×</button>`;
      row.querySelector('strong').textContent = p.name;
      row.querySelector('.muted').textContent = p.path;
      row.querySelector('.recent-open').addEventListener('click', () => openProject(p.path));
      row.querySelector('.recent-forget').addEventListener('click', async () => {
        await invoke('forget_project', { path: p.path });
        renderWelcome();
      });
      host.appendChild(row);
    }
  }

  // ---------- panels ----------
  const panelEls = { tree: $('#panel-tree'), editor: $('#panel-editor'), preview: $('#panel-preview') };

  function applyPanels() {
    const v = prefs.panels;
    const visible = PANELS.filter((p) => v[p]);
    for (const p of PANELS) {
      panelEls[p].classList.toggle('collapsed', !v[p]);
      const btn = document.querySelector(`.panel-toggle[data-panel="${p}"]`);
      btn.classList.toggle('active', v[p]);
      const locked = v[p] && visible.length === 1;
      btn.classList.toggle('locked', locked);
      btn.setAttribute('aria-pressed', String(v[p]));
    }
    $('#split-tree').classList.toggle('hidden', !(v.tree && (v.editor || v.preview)));
    $('#split-main').classList.toggle('hidden', !(v.editor && v.preview));
    panelEls.tree.style.flex = v.editor || v.preview ? `0 0 ${prefs.treeWidth}px` : '1 1 0';
    panelEls.editor.style.flex = `${v.preview ? prefs.split : 1} 1 0`;
    panelEls.preview.style.flex = `${v.editor ? 1 - prefs.split : 1} 1 0`;
    document.body.classList.toggle('preview-only', !v.editor && v.preview);
    cm.refresh();
    if (v.preview) {
      collectAnchors();
      syncFrom('editor');
    }
  }

  function togglePanel(name) {
    const visible = PANELS.filter((p) => prefs.panels[p]);
    if (prefs.panels[name] && visible.length === 1) {
      status('At least one panel must stay visible');
      const btn = document.querySelector(`.panel-toggle[data-panel="${name}"]`);
      btn.classList.remove('shake');
      void btn.offsetWidth;
      btn.classList.add('shake');
      return;
    }
    prefs.panels[name] = !prefs.panels[name];
    savePrefs();
    applyPanels();
    if (name === 'editor' && prefs.panels.editor && state.file) cm.focus();
  }

  document.querySelectorAll('.panel-toggle').forEach((btn) =>
    btn.addEventListener('click', () => togglePanel(btn.dataset.panel))
  );

  document.querySelectorAll('.splitter').forEach((sp) => {
    sp.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      sp.setPointerCapture(e.pointerId);
      sp.classList.add('dragging');
      document.body.classList.add('resizing');
      const ws = $('#workspace').getBoundingClientRect();
      const move = (ev) => {
        if (sp.dataset.split === 'tree') {
          prefs.treeWidth = Math.round(Math.min(Math.max(ev.clientX - ws.left, 160), Math.min(640, ws.width - 240)));
        } else {
          const left = panelEls.editor.getBoundingClientRect().left;
          const right = panelEls.preview.getBoundingClientRect().right;
          prefs.split = Math.min(Math.max((ev.clientX - left) / (right - left), 0.15), 0.85);
        }
        applyPanels();
      };
      const up = () => {
        sp.removeEventListener('pointermove', move);
        sp.removeEventListener('pointerup', up);
        sp.classList.remove('dragging');
        document.body.classList.remove('resizing');
        savePrefs();
      };
      sp.addEventListener('pointermove', move);
      sp.addEventListener('pointerup', up);
    });
    sp.addEventListener('dblclick', () => {
      if (sp.dataset.split === 'tree') prefs.treeWidth = defaults.treeWidth;
      else prefs.split = 0.5;
      savePrefs();
      applyPanels();
    });
  });

  // ---------- theme ----------
  function applyTheme() {
    document.body.classList.toggle('dark', prefs.dark);
    $('#hljs-light').disabled = prefs.dark;
    $('#hljs-dark').disabled = !prefs.dark;
    R.setTheme(prefs.dark);
  }
  $('#theme-btn').addEventListener('click', () => {
    prefs.dark = !prefs.dark;
    savePrefs();
    applyTheme();
    renderPreview(false, true);
  });

  // ---------- wiring ----------
  $('#project-btn').addEventListener('click', projectMenu);
  $('#welcome-open').addEventListener('click', openProjectDialog);
  $('#welcome-new').addEventListener('click', newProjectDialog);
  $('#new-file-btn').addEventListener('click', () => newEntry(null, false));
  $('#new-folder-btn').addEventListener('click', () => newEntry(null, true));
  $('#refresh-btn').addEventListener('click', refreshTree);
  $('#settings-btn').addEventListener('click', projectSettingsDialog);
  $('#collapse-btn').addEventListener('click', () => {
    state.expanded.clear();
    renderTree();
  });
  const autosaveBox = $('#autosave-toggle');
  autosaveBox.checked = prefs.autosave;
  autosaveBox.addEventListener('change', () => {
    prefs.autosave = autosaveBox.checked;
    savePrefs();
    if (prefs.autosave && isDirty()) save();
  });

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') hideMenu();
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const handlers = {
        s: () => save(),
        o: () => (e.shiftKey ? openFileDialog() : openProjectDialog()),
        n: () => (e.shiftKey ? newProjectDialog() : newEntry(null, false)),
        1: () => togglePanel('tree'),
        2: () => togglePanel('editor'),
        3: () => togglePanel('preview'),
      };
      if (e.code && /^Digit[123]$/.test(e.code)) {
        e.preventDefault();
        handlers[e.code.slice(5)]();
      } else if (handlers[k] && !(k === 's' && e.shiftKey)) {
        e.preventDefault();
        handlers[k]();
      }
    },
    true
  );

  window.addEventListener('focus', refreshTreeSoon);
  window.addEventListener('resize', debounce(() => {
    collectAnchors();
    syncFrom('editor');
  }, 150));

  appWindow.onCloseRequested(async (event) => {
    if (!isDirty()) return;
    if (await save()) return;
    event.preventDefault();
    if (await confirm('Quit without saving?', 'Your latest changes could not be saved.', 'Quit', true)) {
      appWindow.destroy();
    }
  });

  // ---------- boot ----------
  applyTheme();
  applyPanels();
  renderTree();
  closeFile();
  (async () => {
    const launch = await invoke('take_launch_paths').catch(() => []);
    const launchKind = launch.length ? await invoke('path_kind', { path: launch[0] }) : null;
    const recent = await invoke('recent_projects').catch(() => []);
    if (recent.length && launchKind !== 'dir') await openProject(recent[0].path);
    await openPaths(launch);
  })();

  window.Parchment = { state, openProject, openFile, togglePanel, prefs };
})();
