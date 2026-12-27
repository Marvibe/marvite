(function () {
  'use strict';

  const TAURI = window.__TAURI__;
  const invoke = TAURI.core.invoke;
  const appWindow = TAURI.window.getCurrentWindow();
  const R = window.MarviteRender;
  const F = window.MarviteFormats;
  const MD = window.MarviteMarkdown;
  const $ = (sel) => document.querySelector(sel);

  const PANELS = ['tree', 'editor', 'preview'];
  const PREFS_KEY = 'marvite.prefs';

  // The app was called Parchment before; carry its saved state over once.
  const OLD_PREFIX = 'parchment.';
  for (const key of Object.keys(localStorage).filter((k) => k.startsWith(OLD_PREFIX))) {
    const renamed = 'marvite.' + key.slice(OLD_PREFIX.length);
    if (localStorage.getItem(renamed) === null) localStorage.setItem(renamed, localStorage.getItem(key));
    localStorage.removeItem(key);
  }

  const defaults = {
    panels: { tree: true, editor: true, preview: true },
    treeWidth: 260,
    split: 0.5,
    dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    autosave: false,
    jsonMode: 'tree',
    sideView: 'files',
    // Line numbers, for prose and for code.
    numbersInText: false,
    numbersInCode: true,
    spelling: true,
    // Dictionaries to use; null for those that fit the system's language.
    spellingLanguages: null,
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
    // The open project's settings (see ProjectSettings in fsops.rs).
    settings: null,
    // Open documents, in tab order; see newTab().
    tabs: [],
    // The active tab, or null when nothing is open.
    file: null,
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
  const inProject = (p) => !!state.project && isInside(p, state.project.path);
  const relToProject = (p) =>
    inProject(p) ? p.slice(state.project.path.length + 1) : p;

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

  /** Short fingerprint of a text (cyrb53), to tell whether a file is still the one that was edited. */
  function fingerprint(text) {
    let a = 0xdeadbeef;
    let b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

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
      btn.className = 'menu-item' + (item.danger ? ' danger' : '') + (item.checked ? ' checked' : '');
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
    menuEl.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
  }
  // Keeps the caret and selection in the editor while choosing.
  menuEl.addEventListener('mousedown', (e) => e.preventDefault());
  const hideMenu = () => menuEl.classList.add('hidden');
  document.addEventListener('mousedown', (e) => {
    if (!menuEl.contains(e.target)) hideMenu();
  });
  window.addEventListener('blur', hideMenu);

  // ---------- modal dialogs ----------
  let modalResolve = null;
  // Resolves with the field values on OK, null on Cancel, or ALT when the optional third button
  // (altLabel) is pressed.
  const ALT = Object.freeze({ alt: true });
  function openModal({ title, text = '', fields = [], okLabel = 'OK', danger = false, altLabel = null, cancelLabel = 'Cancel' }) {
    if (modalResolve) modalResolve(null);
    $('#modal-title').textContent = title;
    $('#modal-text').textContent = text;
    $('#modal-text').classList.toggle('hidden', !text);
    const ok = $('#modal-ok');
    ok.textContent = okLabel;
    ok.classList.toggle('danger', danger);
    $('#modal-alt').textContent = altLabel || '';
    $('#modal-alt').classList.toggle('hidden', !altLabel);
    $('#modal-cancel').textContent = cancelLabel;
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
        inputs[f.id] = { input, field: f, read: () => input.checked };
        continue;
      }
      if (f.type === 'list') {
        inputs[f.id] = listField(host, f);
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
      inputs[f.id] = { input, field: f, read: () => input.value.trim() };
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
      modalResolve.collect = () => Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.read()]));
    });
  }

  /** A modal field holding a list of short texts, each with a remove button. */
  function listField(host, f) {
    const values = [...f.value];
    const el = document.createElement('div');
    el.className = 'field';
    el.innerHTML = `<span>${R.escapeHtml(f.label)}</span><div class="field-list"></div>
      <div class="field-row"><input type="text" spellcheck="false" placeholder="${R.escapeHtml(f.placeholder || '')}" /><button type="button">Add</button></div>
      <small>${R.escapeHtml(f.help || '')}</small>`;
    const list = el.querySelector('.field-list');
    const input = el.querySelector('input');
    const draw = () => {
      list.replaceChildren(
        ...values.map((v) => {
          const row = document.createElement('div');
          row.innerHTML = '<code></code><button type="button" class="icon-btn sm"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>';
          row.querySelector('code').textContent = v;
          const btn = row.querySelector('button');
          btn.title = 'Remove ' + v;
          btn.addEventListener('click', () => {
            values.splice(values.indexOf(v), 1);
            draw();
          });
          return row;
        })
      );
      if (!values.length) list.innerHTML = '<div class="muted">None</div>';
    };
    const add = () => {
      const v = input.value.trim();
      if (v && !values.includes(v)) values.push(v);
      input.value = '';
      draw();
    };
    el.querySelector('.field-row button').addEventListener('click', add);
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      e.preventDefault();
      add();
    });
    draw();
    host.appendChild(el);
    return {
      input,
      field: f,
      read: () => {
        add();
        return values;
      },
    };
  }
  $('#modal').addEventListener('submit', (e) => {
    e.preventDefault();
    if (modalResolve) modalResolve(modalResolve.collect());
  });
  $('#modal-cancel').addEventListener('click', () => modalResolve && modalResolve(null));
  $('#modal-alt').addEventListener('click', () => modalResolve && modalResolve(ALT));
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
  const isMarkdownOpen = () => !!state.file && state.file.kind === 'markdown';

  const cm = CodeMirror($('#editor-host'), {
    mode: F.forPath('.md').mode,
    lineWrapping: true,
    styleActiveLine: true,
    indentUnit: 2,
    tabSize: 4,
    indentWithTabs: false,
    inputStyle: 'contenteditable',
    // The app checks spelling itself; see spell.js.
    spellcheck: false,
    extraKeys: {
      Enter: (ed) => {
        if (!(isMarkdownOpen() && MD.nextRow(ed))) ed.execCommand('newlineAndIndentContinueMarkdownList');
      },
      Tab: (ed) => {
        if (isMarkdownOpen() && MD.nextCell(ed, 1)) return;
        if (ed.somethingSelected()) ed.indentSelection('add');
        else ed.replaceSelection(ed.getOption('indentWithTabs') ? '\t' : ' '.repeat(ed.getOption('indentUnit')));
      },
      'Shift-Tab': (ed) => {
        if (!(isMarkdownOpen() && MD.nextCell(ed, -1))) ed.execCommand('indentLess');
      },
    },
  });

  const findBar = window.MarviteFind.create($('#find-bar'), cm, { replaceText: (text) => applyEditorText(text), status: (msg) => status(msg) });

  const tabDirty = (tab) => !!tab && (tab.metaDirty || !tab.doc.isClean(tab.cleanGen));
  const isDirty = () => tabDirty(state.file);
  const anyDirty = () => state.tabs.some(tabDirty);
  const tabFor = (path) => state.tabs.find((t) => t.path === path) || null;

  function updateTitle() {
    const dirty = isDirty();
    $('#dirty-dot').classList.toggle('hidden', !dirty);
    $('#doc-title').textContent = state.file ? basename(state.file.path) : '';
    const parts = [];
    if (state.file) parts.push(basename(state.file.path) + (dirty ? ' •' : ''));
    if (state.project) parts.push(state.project.name);
    parts.push('Marvite');
    appWindow.setTitle(parts.join(' — ')).catch(() => {});
  }

  function updateCounts() {
    const text = cm.getValue();
    if (state.file && !state.file.fmt.prose) {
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

  /** Line endings a tab is saved with: the project's setting, or what the file has, or what most files have. */
  async function eolFor(tab) {
    if (!inProject(tab.path)) return tab.eol || 'lf';
    const setting = state.settings ? state.settings.lineEndings : 'auto';
    if (setting !== 'auto') return setting;
    return tab.eol || invoke('project_eol').catch(() => 'lf');
  }

  /** Writes one tab (the active one by default) to disk. `quiet` never asks anything (autosave). */
  async function save(tab = state.file, { quiet = false } = {}) {
    if (!tab) return true;
    const name = basename(tab.path);
    if (tab.lossy) {
      const text = `Some characters in ${name} can't be read as ${encodingName(tab.encoding)} and show as \uFFFD. Saving replaces them for good. Reopening the file with another encoding (status bar) may show them correctly.`;
      if (quiet) {
        status(`${name} is not saved automatically: some characters can't be read`, true);
        return false;
      }
      if (!(await confirm('Save with unreadable characters?', text, 'Save anyway', true))) return false;
      tab.lossy = false;
    }
    const gen = tab.doc.changeGeneration();
    const content = tab.doc.getValue();
    const { encoding, bom } = tab;
    try {
      const eol = await eolFor(tab);
      await invoke('write_file', { path: tab.path, content, encoding, bom, eol });
      tab.cleanGen = gen;
      tab.base = fingerprint(content);
      tab.eol = eol;
      tab.mixed = false;
      if (tab.encoding === encoding) tab.metaDirty = false;
      await syncDraft(tab);
      updateTitle();
      updateDirtyMarks();
      updateFormatStatus();
      status('Saved ' + name);
      return true;
    } catch (e) {
      const unmappable = String(e).startsWith('unmappable: ');
      const reason = String(e).replace(/^unmappable: /, '');
      if (!unmappable || quiet) {
        fail(`${name} was not saved: ${reason}`);
        return false;
      }
      const ok = await confirm('Save as UTF-8?', `${name} can't be saved in its encoding: ${reason}. UTF-8 can store every character.`, 'Save as UTF-8');
      if (!ok) return false;
      setEncoding(tab, 'UTF-8');
      return save(tab);
    }
  }

  async function saveAll() {
    let ok = true;
    for (const tab of state.tabs.filter(tabDirty)) ok = (await save(tab)) && ok;
    return ok;
  }

  const autosave = debounce(() => {
    if (prefs.autosave && isDirty()) save(state.file, { quiet: true });
  }, 1500);

  /**
   * Saves every tab with unsaved edits before all documents go away (project switch, quit).
   * Returns false to abort.
   */
  async function settleAll() {
    if (!anyDirty()) return true;
    if (await saveAll()) return true;
    const names = state.tabs.filter(tabDirty).map((t) => basename(t.path)).join(', ');
    return confirm('Discard changes?', `Could not save: ${names}.`, 'Discard', true);
  }

  // ---------- crash recovery ----------
  // Unsaved edits are copied to the app's data folder while typing. A copy is removed as soon as its
  // tab is saved or closed, so any that are found on start were left by a crash.
  const SESSION = crypto.randomUUID().slice(0, 8);
  let draftCount = 0;

  /** Queues work on a tab's copy, so writing and deleting it never overtake each other. */
  function draftJob(tab, job) {
    tab.draftQueue = tab.draftQueue.then(job).catch((e) => fail('Could not back up unsaved changes: ' + e));
    return tab.draftQueue;
  }

  /** Brings a tab's copy up to date: writes it if there are unsaved edits, removes it if not. */
  function syncDraft(tab, open = true) {
    clearTimeout(tab.draftTimer);
    tab.draftTimer = null;
    if (!open || !tabDirty(tab)) {
      if (!tab.hasDraft) return tab.draftQueue;
      tab.hasDraft = false;
      return draftJob(tab, () => invoke('delete_draft', { id: tab.draftId }));
    }
    tab.hasDraft = true;
    const draft = {
      id: tab.draftId,
      path: tab.path,
      project: inProject(tab.path) ? state.project.path : null,
      text: tab.doc.getValue(),
      encoding: tab.encoding,
      bom: tab.bom,
      eol: tab.eol,
      base: tab.base,
      savedAt: Date.now(),
    };
    return draftJob(tab, () => invoke('save_draft', { draft }));
  }

  function syncDraftSoon(tab) {
    if (tab.draftTimer) return;
    tab.draftTimer = setTimeout(() => syncDraft(tab), cm.lineCount() > 20000 ? 4000 : 800);
  }

  let externalDraftsOffered = false;
  /** Offers unsaved edits left by a crash, for the open project and once for files outside any project. */
  async function offerDrafts() {
    const project = state.project ? state.project.path : null;
    const all = (await invoke('list_drafts').catch(() => []))
      .filter((d) => !d.id.startsWith(SESSION + '-'))
      .filter((d) => (d.project ? d.project === project : !externalDraftsOffered));
    externalDraftsOffered = true;
    if (!all.length) return;
    const newest = new Map(all.map((d) => [d.path, d]));
    const res = await openModal({
      title: 'Restore unsaved changes?',
      text: `Marvite closed before these edits were saved:\n${[...newest.values()].map((d) => `${relToProject(d.path)} (${new Date(d.savedAt).toLocaleString()})`).join('\n')}`,
      okLabel: 'Restore',
      altLabel: 'Discard',
      cancelLabel: 'Not now',
    });
    if (res === null || (state.project ? state.project.path : null) !== project) return;
    const changed = [];
    if (res !== ALT) {
      for (const d of newest.values()) if (await restoreDraft(d)) changed.push(basename(d.path));
    }
    for (const d of all) await invoke('delete_draft', { id: d.id }).catch(fail);
    if (res === ALT) status('Unsaved changes discarded');
    else if (changed.length) {
      openModal({
        title: 'Changed since',
        text: `${changed.join(', ')} changed on disk after the restored edits were made. Compare before saving: Undo shows the version on disk.`,
        cancelLabel: 'Close',
      });
    } else status('Restored. The changes are not saved yet.');
  }

  /** Puts a recovered text into its tab, unsaved. Returns whether the file on disk is not the one that was edited. */
  async function restoreDraft(d) {
    let { path } = d;
    const exists = (await invoke('path_kind', { path })) === 'file';
    if (exists && !inProject(path)) path = await invoke('open_external_file', { path });
    let tab = tabFor(path);
    if (!tab) {
      if (exists) tab = await loadTab(path);
      else state.tabs.push((tab = newTab(path, { text: '', encoding: d.encoding, bom: d.bom, eol: d.eol })));
    }
    const changed = exists && tab.base !== d.base;
    tab.doc.replaceRange(d.text, CodeMirror.Pos(0, 0), CodeMirror.Pos(tab.doc.lastLine()), 'restore');
    if (tab.encoding !== d.encoding || tab.bom !== d.bom) tab.metaDirty = true;
    tab.encoding = d.encoding;
    tab.bom = d.bom;
    tab.eol = d.eol;
    if (!exists) tab.metaDirty = true;
    await syncDraft(tab);
    if (state.file === tab) state.file = null;
    activateTab(tab, { focusEditor: false });
    return changed;
  }

  function showWelcome(show) {
    $('#welcome').classList.toggle('hidden', !show);
    $('#editor-host').classList.toggle('hidden', show);
    if (show) renderWelcome();
  }

  function rememberOpenTabs() {
    if (!state.project) return;
    const inside = state.tabs.filter((t) => isInside(t.path, state.project.path)).map((t) => t.path);
    localStorage.setItem('marvite.tabs.' + state.project.path, JSON.stringify(inside));
    if (state.file && isInside(state.file.path, state.project.path)) {
      localStorage.setItem('marvite.lastFile.' + state.project.path, state.file.path);
    }
  }

  /** A tab for `file`, as returned by the read_file command. */
  function newTab(path, file) {
    const fmt = F.forPath(path);
    const doc = CodeMirror.Doc(file.text, fmt.mode);
    return {
      path,
      doc,
      // The file format, and which preview it has.
      fmt,
      kind: fmt.preview,
      // The format whose mode the document currently uses.
      docFmt: fmt,
      indent: (!fmt.prose && F.detectIndent(file.text)) || { tabs: false, unit: fmt.indent },
      cleanGen: doc.changeGeneration(true),
      wasDirty: false,
      // Set when only the encoding was changed, which the document's history doesn't know about.
      metaDirty: false,
      encoding: file.encoding,
      bom: file.bom,
      eol: file.eol,
      mixed: !!file.mixed_eol,
      lossy: !!file.lossy,
      // What the file on disk contained.
      base: fingerprint(file.text),
      lastUsed: 0,
      draftId: `${SESSION}-${++draftCount}`,
      hasDraft: false,
      draftTimer: null,
      draftQueue: Promise.resolve(),
    };
  }

  /** Loads a file into a new tab (placed after the active one) without showing it. */
  async function loadTab(path) {
    const tab = newTab(path, await invoke('read_file', { path }));
    const at = state.file ? state.tabs.indexOf(state.file) + 1 : state.tabs.length;
    state.tabs.splice(at, 0, tab);
    return tab;
  }

  /** Shows a file: switches to its tab, or opens a new tab for it. */
  async function openFile(path, { focusEditor = true } = {}) {
    let tab = tabFor(path);
    if (!tab) {
      try {
        tab = await loadTab(path);
      } catch (e) {
        fail(e);
        return;
      }
    }
    activateTab(tab, { focusEditor });
  }

  function activateTab(tab, { focusEditor = true } = {}) {
    tab.lastUsed = Date.now();
    if (state.file === tab) {
      if (shownPanels().editor && focusEditor) cm.focus();
      return;
    }
    // Leaving a tab keeps its edits in memory (it stays marked as unsaved); autosave still applies.
    if (prefs.autosave && isDirty()) save(state.file, { quiet: true });
    cm.swapDoc(tab.doc);
    state.file = tab;
    applyFormat(tab);
    const path = tab.path;
    state.selected = path;
    for (let d = dirname(path); state.project && isInside(d, state.project.path) && d !== state.project.path; d = dirname(d)) {
      state.expanded.add(d);
    }
    rememberOpenTabs();
    showWelcome(false);
    renderTree();
    renderTabs();
    scrollTabIntoView(tab);
    updateTitle();
    updateCounts();
    updateCursor();
    $('#status-path').textContent = relToProject(path);
    renderPreview(true);
    renderOutline();
    cm.refresh();
    if (shownPanels().editor && focusEditor) cm.focus();
  }

  /** Sets the editor and preview up for the active tab's format. */
  function applyFormat(tab) {
    if (tab.docFmt !== tab.fmt) {
      cm.setOption('mode', tab.fmt.mode);
      tab.docFmt = tab.fmt;
    }
    const code = !tab.fmt.prose;
    applyLineNumbers();
    // One endless line, as in minified JSON, is unreadable without wrapping.
    cm.setOption('lineWrapping', !code || tab.kind === 'json');
    cm.setOption('indentUnit', tab.indent.unit);
    cm.setOption('indentWithTabs', tab.indent.tabs);
    $('#editor-host').classList.toggle('code', code);
    showPreviewKind(tab.kind);
    if (tab.kind === 'json') jsonView.load(tab.doc.getValue());
    applyPanels();
    updateFormatStatus();
  }

  // ---------- line numbers ----------
  const numbersBox = $('#line-numbers-toggle');
  const numbersPref = () => (state.file && !state.file.fmt.prose ? 'numbersInCode' : 'numbersInText');

  function applyLineNumbers() {
    numbersBox.checked = prefs[numbersPref()];
    cm.setOption('lineNumbers', numbersBox.checked);
  }
  function toggleLineNumbers() {
    prefs[numbersPref()] = !prefs[numbersPref()];
    savePrefs();
    applyLineNumbers();
  }
  numbersBox.addEventListener('change', toggleLineNumbers);

  // ---------- spelling ----------
  let spellLanguages = { available: [], default: [] };
  const usedLanguages = () => (prefs.spellingLanguages || spellLanguages.default).filter((l) => spellLanguages.available.includes(l));
  const canSpell = () => !!state.file && !!state.file.fmt.prose;
  const spell = window.MarviteSpell.create(cm, {
    enabled: () => prefs.spelling && canSpell() && usedLanguages().length > 0,
    check: (words) => invoke('spell_check', { languages: usedLanguages(), words }),
  });
  const resetSpelling = () => {
    spell.reset(state.tabs.map((t) => t.doc));
    updateSpellStatus();
  };
  invoke('spell_languages')
    .then((found) => {
      spellLanguages = found;
      resetSpelling();
    })
    .catch(fail);

  function languageName(id) {
    try {
      return new Intl.DisplayNames(['en'], { type: 'language' }).of(id.replace(/_/g, '-')) || id;
    } catch (_) {
      return id;
    }
  }

  function updateSpellStatus() {
    const btn = $('#status-spelling');
    btn.classList.toggle('hidden', !canSpell());
    btn.textContent = prefs.spelling && usedLanguages().length ? 'Spelling: ' + usedLanguages().map((l) => l.split('_')[0]).join(', ') : 'Spelling: off';
  }

  function setSpelling(on, languages = prefs.spellingLanguages) {
    prefs.spelling = on;
    prefs.spellingLanguages = languages;
    savePrefs();
    resetSpelling();
  }

  function spellingMenu() {
    const used = usedLanguages();
    const r = $('#status-spelling').getBoundingClientRect();
    showMenu(r.left, r.top - 8, [
      { label: 'Check spelling', checked: prefs.spelling, action: () => setSpelling(!prefs.spelling) },
      '-',
      ...spellLanguages.available.map((l) => ({
        label: languageName(l),
        hint: l,
        checked: used.includes(l),
        action: () => {
          const next = used.includes(l) ? used.filter((x) => x !== l) : [...used, l];
          setSpelling(next.length > 0, next.length ? next : null);
        },
      })),
      '-',
      {
        label: 'Get more languages…',
        action: () =>
          openModal({
            title: 'More languages',
            text: 'Marvite uses the Hunspell dictionaries installed on this computer. On Ubuntu and Debian, install the package for your language, such as hunspell-uk or hunspell-de-de, and restart Marvite.\n\nWithout administrator rights, put a dictionary’s .aff and .dic files in ~/.local/share/hunspell.',
          }),
      },
    ]);
  }
  $('#status-spelling').addEventListener('click', spellingMenu);

  /** Menu entries for the misspelled word at a position, if there is one. */
  async function spellingItems(pos) {
    const at = spell.wordAt(pos);
    if (!at) return [];
    const found = await invoke('spell_suggest', { languages: usedLanguages(), word: at.word }).catch(() => []);
    const items = found.map((s) => ({ label: s, action: () => cm.replaceRange(s, at.from, at.to, '+spell') }));
    if (!items.length) items.push({ label: 'No suggestions', disabled: true, action() {} });
    items.push({
      label: `Add “${at.word}” to dictionary`,
      action: () => invoke('spell_add', { word: at.word }).then(resetSpelling, fail),
    });
    return [...items, '-'];
  }

  // ---------- formatting and tables ----------
  const FORMATS = [
    { label: 'Bold', hint: 'Ctrl+B', key: 'b', run: () => MD.toggleMark(cm, '**') },
    { label: 'Italic', hint: 'Ctrl+I', key: 'i', run: () => MD.toggleMark(cm, '*') },
    { label: 'Code', hint: 'Ctrl+E', key: 'e', run: () => MD.toggleCode(cm) },
    { label: 'Link', hint: 'Ctrl+K', key: 'k', run: () => MD.insertLink(cm) },
  ];

  const thenFocus = (run) => () => {
    showEditor();
    run();
    cm.focus();
  };

  function formatMenu(x, y) {
    showMenu(x, y, [
      ...FORMATS.map((f) => ({ label: f.label, hint: f.hint, action: thenFocus(f.run) })),
      '-',
      ...[1, 2, 3].map((n) => ({ label: `Heading ${n}`, hint: `Ctrl+Alt+${n}`, action: thenFocus(() => MD.setHeading(cm, n)) })),
      { label: 'No heading', hint: 'Ctrl+Alt+0', action: thenFocus(() => MD.setHeading(cm, 0)) },
      '-',
      { label: 'Insert table…', action: insertTableDialog },
      { label: 'Insert image…', action: insertImageDialog },
    ]);
  }

  function tableMenu(x, y) {
    const table = MD.tableAt(cm, cm.getCursor());
    if (!table) return;
    const items = MD.TABLE_GROUPS.flatMap((group) => [
      '-',
      ...group.map((id) => {
        const c = MD.TABLE_COMMANDS[id];
        return { label: c.label, checked: !!c.on && c.on(table), disabled: !!c.can && !c.can(table), action: thenFocus(() => MD.runTable(cm, id)) };
      }),
    ]);
    showMenu(x, y, items.slice(1));
  }

  async function insertTableDialog() {
    const res = await openModal({
      title: 'Insert table',
      text: 'In a table, Tab goes to the next cell and Enter to the next row.',
      fields: [
        { id: 'columns', label: 'Columns', value: '3' },
        { id: 'rows', label: 'Rows below the header', value: '2' },
      ],
      okLabel: 'Insert',
    });
    if (!res || !isMarkdownOpen()) return;
    const number = (text, most, otherwise) => Math.min(most, Math.max(1, parseInt(text, 10) || otherwise));
    thenFocus(() => MD.insertTable(cm, number(res.columns, 30, 3), number(res.rows, 200, 2)))();
  }

  function updateTableStatus() {
    $('#status-table').classList.toggle('hidden', !isMarkdownOpen() || !MD.tableAt(cm, cm.getCursor()));
  }
  const above = (id, menu) => $(id).addEventListener('click', () => {
    const r = $(id).getBoundingClientRect();
    menu(r.left, r.top - 8);
  });
  above('#status-table', tableMenu);
  above('#status-markdown', formatMenu);

  /** The editor's right-click menu. */
  cm.getWrapperElement().addEventListener(
    'contextmenu',
    async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!state.file) return;
      const { clientX: x, clientY: y } = e;
      const pos = cm.coordsChar({ left: x, top: y }, 'window');
      const inSelection = cm.listSelections().some((s) => CodeMirror.cmpPos(s.from(), pos) <= 0 && CodeMirror.cmpPos(pos, s.to()) <= 0);
      cm.focus();
      if (!inSelection || !cm.somethingSelected()) cm.setCursor(pos);
      const selected = cm.somethingSelected();
      const items = await spellingItems(pos);
      const command = (name) => () => {
        cm.focus();
        invoke('edit_command', { name }).catch(fail);
      };
      showMenu(x, y, [
        ...items,
        { label: 'Cut', hint: 'Ctrl+X', disabled: !selected, action: command('Cut') },
        { label: 'Copy', hint: 'Ctrl+C', disabled: !selected, action: command('Copy') },
        { label: 'Paste', hint: 'Ctrl+V', action: command('Paste') },
        { label: 'Select all', hint: 'Ctrl+A', action: thenFocus(() => cm.execCommand('selectAll')) },
        '-',
        ...(isMarkdownOpen() ? [{ label: 'Format…', action: () => formatMenu(x, y) }] : []),
        ...(isMarkdownOpen() && MD.tableAt(cm, cm.getCursor()) ? [{ label: 'Table…', action: () => tableMenu(x, y) }] : []),
        ...(state.file.fmt.prettier ? [{ label: 'Prettify', hint: 'Alt+Shift+F', action: prettify }] : []),
        { label: 'Line numbers', checked: numbersBox.checked, action: toggleLineNumbers },
      ]);
    },
    true
  );

  // ---------- images ----------
  const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
  const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/avif': 'avif' };
  const takesImages = () => !!state.file && (state.file.kind === 'markdown' || state.file.kind === 'html');

  /** `path` as a link from a file in `dir`. */
  function linkTo(dir, path) {
    const from = dir.split(/[\\/]/).filter(Boolean);
    const to = path.split(/[\\/]/).filter(Boolean);
    let same = 0;
    while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
    const escape = (part) => part.replace(/[\s%#?()<>"]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
    return [...from.slice(same).map(() => '..'), ...to.slice(same).map(escape)].join('/');
  }

  /** Stores images with the functions in `store` (doc path → promise of one or more paths) and links them where `pos` was. */
  async function insertImages(store, pos) {
    const tab = state.file;
    const spot = tab.doc.setBookmark(pos || tab.doc.getCursor());
    const paths = [];
    for (const image of store) {
      try {
        paths.push(...[].concat(await image(tab.path)));
      } catch (e) {
        fail(`The image was not added: ${e}`);
      }
    }
    const at = spot.find();
    spot.clear();
    if (!paths.length || !at || !state.tabs.includes(tab)) return;
    if (!pos) tab.doc.replaceSelection('');
    const links = paths.map((p) => {
      const src = linkTo(dirname(tab.path), p);
      const alt = basename(p).replace(/\.[^.]*$/, '').replace(/[[\]"<>]/g, '');
      return tab.kind === 'html' ? `<img src="${src}" alt="${alt}">` : `![${alt}](${src})`;
    });
    tab.doc.replaceRange(links.join('\n'), at, at, 'image');
    // The description is what one would type next.
    if (links.length === 1 && tab.kind === 'markdown') {
      const alt = links[0].indexOf(']') - 2;
      tab.doc.setSelection({ line: at.line, ch: at.ch + 2 }, { line: at.line, ch: at.ch + 2 + alt });
    }
    if (state.file === tab && shownPanels().editor) cm.focus();
    status(paths.length === 1 ? `Added ${relToProject(paths[0])}` : `Added ${paths.length} images`);
  }
  const importImage = (source) => (doc) => invoke('import_image', { doc, source });

  cm.on('paste', (_, e) => {
    const data = e.clipboardData;
    // Office programs offer a picture of copied text next to the text.
    if (!takesImages() || !data) return;
    if (data.getData('text/plain')) return;
    const files = Array.from(data.items || []).filter((i) => i.kind === 'file' && IMAGE_TYPES[i.type]).map((i) => i.getAsFile()).filter(Boolean);
    // WebKitGTK reports images as nothing at all, and copied files as a list it doesn't let us read.
    const hidden = !files.length && (!data.types.length || (data.types.includes('text/uri-list') && !data.getData('text/uri-list')));
    if (!files.length && !hidden) return;
    e.preventDefault();
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    if (hidden) {
      insertImages([
        async (doc) => {
          const { images, text } = await invoke('paste_images', { doc, name: `image-${stamp}.png` });
          if (text) cm.replaceSelection(text);
          return images;
        },
      ]);
      return;
    }
    insertImages(
      files.map((file) => async (doc) => {
        // Files copied in a file manager bring their name; screenshots are all called "image.png".
        const own = file.name && !/^(image|unknown|blob)\.?\w*$/i.test(file.name) && IMAGE_EXT.test(file.name);
        const name = own ? file.name : `image-${stamp}.${IMAGE_TYPES[file.type]}`;
        return invoke('save_image', new Uint8Array(await file.arrayBuffer()), { headers: { doc: encodeURIComponent(doc), name: encodeURIComponent(name) } });
      })
    );
  });

  async function insertImageDialog() {
    const picked = await invoke('plugin:dialog|open', {
      options: { multiple: true, directory: false, title: 'Insert image', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] }] },
    }).catch(fail);
    const paths = [].concat(picked || []);
    if (paths.length && takesImages()) insertImages(paths.map(importImage));
  }

  // ---------- encoding, line endings, prettify ----------
  const ENCODINGS = [
    ['UTF-8', 'UTF-8'],
    ['UTF-16LE', 'UTF-16 LE'],
    ['UTF-16BE', 'UTF-16 BE'],
    ['windows-1252', 'Western (Windows-1252)'],
    ['windows-1250', 'Central European (Windows-1250)'],
    ['ISO-8859-2', 'Central European (ISO-8859-2)'],
    ['windows-1251', 'Cyrillic (Windows-1251)'],
    ['KOI8-R', 'Cyrillic (KOI8-R)'],
    ['windows-1253', 'Greek (Windows-1253)'],
    ['windows-1254', 'Turkish (Windows-1254)'],
    ['Shift_JIS', 'Japanese (Shift JIS)'],
    ['EUC-JP', 'Japanese (EUC-JP)'],
    ['gb18030', 'Chinese, simplified (GB18030)'],
    ['Big5', 'Chinese, traditional (Big5)'],
    ['EUC-KR', 'Korean (EUC-KR)'],
  ];
  const encodingName = (label) => label.replace(/^windows/, 'Windows').replace(/^gb/, 'GB');
  const EOL_NAMES = { lf: 'LF', crlf: 'CRLF', cr: 'CR' };

  function updateFormatStatus() {
    const tab = state.file;
    $('#status-format').textContent = tab ? tab.fmt.name : '';
    $('#status-prettify').classList.toggle('hidden', !tab || !tab.fmt.prettier);
    $('#status-markdown').classList.toggle('hidden', !isMarkdownOpen());
    updateSpellStatus();
    updateTableStatus();
    const enc = $('#status-encoding');
    enc.classList.toggle('hidden', !tab);
    enc.classList.toggle('error', !!tab && tab.lossy);
    const eol = $('#status-eol');
    eol.classList.toggle('hidden', !tab);
    if (!tab) return;
    enc.textContent = encodingName(tab.encoding) + (tab.bom && tab.encoding === 'UTF-8' ? ' BOM' : '');
    enc.title = tab.lossy ? "Some characters can't be read in this encoding. Click to try another." : 'File encoding. Click to convert it or to read the file differently.';
    const setting = inProject(tab.path) && state.settings ? state.settings.lineEndings : 'auto';
    const shown = setting === 'auto' ? tab.eol : setting;
    eol.textContent = shown ? EOL_NAMES[shown] : 'Auto';
    eol.title =
      (tab.mixed ? 'This file mixes line endings; saving makes them all the same. ' : '') +
      (setting !== 'auto' ? 'Line endings, set for the whole project.' : shown ? 'Line endings, as found in the file.' : 'New files get the line endings most files in the project have.') +
      (inProject(tab.path) ? ' Click to change them in Project settings.' : '');
  }

  function setEncoding(tab, encoding) {
    tab.encoding = encoding;
    tab.bom = false;
    tab.metaDirty = true;
    syncDraft(tab);
    updateTitle();
    updateDirtyMarks();
    updateFormatStatus();
  }

  function encodingMenu() {
    const tab = state.file;
    if (!tab) return;
    const r = $('#status-encoding').getBoundingClientRect();
    const isUtf8 = tab.encoding === 'UTF-8';
    showMenu(r.left, r.top - 8, [
      {
        label: 'Convert to UTF-8',
        disabled: (isUtf8 && !tab.bom) || tab.lossy,
        action: () => {
          setEncoding(tab, 'UTF-8');
          autosave();
          status(`${basename(tab.path)} will be saved as UTF-8`);
        },
      },
      '-',
      ...ENCODINGS.map(([label, name]) => ({
        label: 'Read as ' + name,
        hint: label.toLowerCase() === tab.encoding.toLowerCase() ? 'current' : '',
        action: () => reopenWith(tab, label),
      })),
    ]);
  }

  async function reopenWith(tab, encoding) {
    if (tabDirty(tab) && !(await confirm('Reopen the file?', 'Its unsaved changes will be lost.', 'Reopen', true))) return;
    try {
      replaceContent(tab, await invoke('read_file', { path: tab.path, encoding }));
    } catch (e) {
      fail(e);
    }
  }

  /** Replaces a tab's content with a fresh read of its file; there is nothing to undo to after that. */
  function replaceContent(tab, file) {
    const active = tab === state.file;
    if (file.text !== tab.doc.getValue()) {
      const cursor = tab.doc.getCursor();
      const scroll = active ? cm.getScrollInfo() : null;
      tab.doc.setValue(file.text);
      tab.doc.setCursor(cursor);
      if (active) cm.scrollTo(scroll.left, scroll.top);
    }
    tab.cleanGen = tab.doc.changeGeneration(true);
    tab.metaDirty = false;
    tab.encoding = file.encoding;
    tab.bom = file.bom;
    tab.eol = file.eol;
    tab.mixed = file.mixed_eol;
    tab.lossy = file.lossy;
    tab.base = fingerprint(file.text);
    syncDraft(tab);
    if (active) {
      updateTitle();
      updateFormatStatus();
    }
    updateDirtyMarks();
  }

  /** JSON is laid out by the app's own parser, which keeps numbers exactly; null if it has comments or errors. */
  function prettyJson(text, { tabs, unit }) {
    try {
      return window.MarviteJson.layout(text, tabs ? '\t' : ' '.repeat(unit));
    } catch (_) {
      return null;
    }
  }

  async function prettify() {
    const tab = state.file;
    if (!tab) return;
    if (!tab.fmt.prettier) {
      status(`Prettify isn't available for ${tab.fmt.name} files`);
      return;
    }
    const text = tab.doc.getValue();
    let out;
    try {
      out = (tab.kind === 'json' && prettyJson(text, tab.indent)) || (await F.prettify(tab.fmt, text, tab.indent));
    } catch (e) {
      // Prettier appends a code frame after the first line.
      fail(`Can't prettify, the file has a syntax error: ${String((e && e.message) || e).split('\n')[0]}`);
      return;
    }
    if (state.file !== tab || tab.doc.getValue() !== text) return;
    if (out === text) {
      status('Already formatted');
      return;
    }
    applyEditorText(out);
    status('Formatted. Undo brings the old layout back.');
  }
  $('#status-prettify').addEventListener('click', prettify);
  $('#status-encoding').addEventListener('click', encodingMenu);
  $('#status-eol').addEventListener('click', () => state.file && inProject(state.file.path) && projectSettingsDialog());

  /** Closes one tab, asking what to do with unsaved edits. Returns false if cancelled. */
  async function closeTab(tab) {
    if (!tab) return true;
    if (tabDirty(tab)) {
      const res = await openModal({
        title: `Save changes to "${basename(tab.path)}"?`,
        text: 'Your changes will be lost if you don\u2019t save them.',
        okLabel: 'Save',
        altLabel: 'Don\u2019t save',
      });
      if (res === null) return false;
      if (res !== ALT && !(await save(tab))) return false;
    }
    dropTab(tab);
    return true;
  }

  /** Removes a tab without asking; shows a neighbour if it was the active one. */
  function dropTab(tab) {
    const i = state.tabs.indexOf(tab);
    if (i < 0) return;
    state.tabs.splice(i, 1);
    syncDraft(tab, false);
    if (state.file === tab) {
      const next = state.tabs[i] || state.tabs[i - 1];
      if (next) {
        state.file = null;
        activateTab(next, { focusEditor: false });
      } else {
        closeFile();
      }
    } else {
      renderTabs();
      renderTree();
    }
    rememberOpenTabs();
  }

  async function closeTabs(tabs) {
    for (const tab of tabs) if (!(await closeTab(tab))) return false;
    return true;
  }

  /** Forgets every tab without asking (callers settle unsaved edits first). */
  function dropAllTabs() {
    state.tabs.forEach((t) => syncDraft(t, false));
    state.tabs = [];
    closeFile();
  }

  /** Shows the empty state (no active document). */
  function closeFile() {
    state.file = null;
    findBar.close();
    showPreviewKind('markdown');
    cm.swapDoc(CodeMirror.Doc('', null));
    applyPanels();
    updateFormatStatus();
    $('#status-path').textContent = state.project ? state.project.path : '';
    showWelcome(true);
    renderTabs();
    renderTree();
    updateTitle();
    updateCounts();
    updateCursor();
    renderPreview(true);
    renderOutline();
  }

  // ---------- tab bar ----------
  const tabbarEl = $('#tabbar');
  const fileIcon = (name) => {
    const fmt = F.forPath(name);
    return ICONS[fmt.icon] || ICONS.code;
  };
  const isMarkdown = (name) => F.forPath(name).preview === 'markdown';
  const CLOSE_ICON = '<svg class="x" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg><span class="dot"></span>';

  function renderTabs() {
    tabbarEl.classList.toggle('hidden', !state.tabs.length);
    tabbarEl.innerHTML = '';
    // Same-named files get their folder shown so they can be told apart.
    const counts = new Map();
    for (const t of state.tabs) counts.set(basename(t.path), (counts.get(basename(t.path)) || 0) + 1);
    for (const tab of state.tabs) {
      const name = basename(tab.path);
      const el = document.createElement('div');
      el.className = 'tab' + (isMarkdown(name) ? ' md' : '') + (tab === state.file ? ' active' : '') + (tabDirty(tab) ? ' dirty' : '');
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', String(tab === state.file));
      el.draggable = true;
      el.title = relToProject(tab.path) + (tabDirty(tab) ? ' (unsaved changes)' : '');
      el._tab = tab;
      el.innerHTML = `<span class="ficon">${fileIcon(name)}</span><span class="tname"></span>`;
      el.querySelector('.tname').textContent = name;
      if (counts.get(name) > 1) {
        const dir = document.createElement('span');
        dir.className = 'tdir';
        dir.textContent = basename(dirname(tab.path));
        el.appendChild(dir);
      }
      const close = document.createElement('button');
      close.className = 'tab-close';
      close.title = 'Close (Ctrl+W)';
      close.setAttribute('aria-label', 'Close ' + name);
      close.innerHTML = CLOSE_ICON;
      el.appendChild(close);
      tab.wasDirty = tabDirty(tab);
      tabbarEl.appendChild(el);
    }
  }

  function scrollTabIntoView(tab) {
    const el = Array.from(tabbarEl.children).find((n) => n._tab === tab);
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /** Refreshes unsaved-change marks on tabs and tree rows after edits or saves. */
  function updateDirtyMarks() {
    let changed = false;
    for (const tab of state.tabs) {
      const d = tabDirty(tab);
      if (d !== tab.wasDirty) {
        tab.wasDirty = d;
        changed = true;
      }
    }
    if (!changed) return;
    renderTabs();
    markTreeDirty();
  }

  const tabOf = (e) => {
    const el = e.target.closest('.tab');
    return el ? el._tab : null;
  };

  tabbarEl.addEventListener('mousedown', (e) => {
    // Middle click closes; preventing default stops the autoscroll cursor.
    if (e.button === 1 && tabOf(e)) e.preventDefault();
  });
  tabbarEl.addEventListener('auxclick', (e) => {
    const tab = tabOf(e);
    if (e.button === 1 && tab) closeTab(tab);
  });
  tabbarEl.addEventListener('click', (e) => {
    const tab = tabOf(e);
    if (!tab) return;
    if (e.target.closest('.tab-close')) closeTab(tab);
    else activateTab(tab);
  });
  tabbarEl.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      tabbarEl.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });
  tabbarEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const tab = tabOf(e);
    if (!tab) return;
    const others = state.tabs.filter((t) => t !== tab);
    const i = state.tabs.indexOf(tab);
    showMenu(e.clientX, e.clientY, [
      { label: 'Close', hint: 'Ctrl+W', action: () => closeTab(tab) },
      { label: 'Close others', disabled: !others.length, action: () => closeTabs(others) },
      { label: 'Close tabs to the right', disabled: i === state.tabs.length - 1, action: () => closeTabs(state.tabs.slice(i + 1)) },
      { label: 'Close saved', disabled: !state.tabs.some((t) => !tabDirty(t)), action: () => closeTabs(state.tabs.filter((t) => !tabDirty(t))) },
      { label: 'Close all', action: () => closeTabs([...state.tabs]) },
      '-',
      { label: 'Save', hint: 'Ctrl+S', disabled: !tabDirty(tab), action: () => save(tab) },
      { label: 'Copy path', action: () => navigator.clipboard.writeText(tab.path).then(() => status('Path copied')) },
      { label: 'Reveal in file tree', disabled: !inProject(tab.path), action: () => revealInTree(tab.path) },
    ]);
  });

  // Drag a tab to reorder.
  let dragTab = null;
  const clearDropMarks = () => tabbarEl.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  tabbarEl.addEventListener('dragstart', (e) => {
    const el = e.target.closest('.tab');
    if (!el) return;
    dragTab = el._tab;
    el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragTab.path);
  });
  tabbarEl.addEventListener('dragover', (e) => {
    if (!dragTab) return;
    const el = e.target.closest('.tab');
    e.preventDefault();
    clearDropMarks();
    if (!el || el._tab === dragTab) return;
    const r = el.getBoundingClientRect();
    el.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
  });
  tabbarEl.addEventListener('drop', (e) => {
    if (!dragTab) return;
    e.preventDefault();
    const el = e.target.closest('.tab');
    if (el && el._tab !== dragTab) {
      const after = el.classList.contains('drop-after');
      state.tabs.splice(state.tabs.indexOf(dragTab), 1);
      state.tabs.splice(state.tabs.indexOf(el._tab) + (after ? 1 : 0), 0, dragTab);
      rememberOpenTabs();
    }
    renderTabs();
  });
  tabbarEl.addEventListener('dragend', () => {
    dragTab = null;
    clearDropMarks();
    tabbarEl.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
  });

  function cycleTab(step) {
    if (state.tabs.length < 2 || !state.file) return;
    const i = state.tabs.indexOf(state.file);
    activateTab(state.tabs[(i + step + state.tabs.length) % state.tabs.length]);
  }

  cm.on('changes', () => {
    updateTitle();
    updateDirtyMarks();
    renderPreviewSoon();
    renderOutlineSoon();
    autosave();
    if (state.file) syncDraftSoon(state.file);
    // Another tab may be checked with the file being edited.
    if (state.file && state.file.kind === 'json') schemas.delete(state.file.path);
    if (prefs.sideView === 'search') searchView.refresh();
  });
  cm.on('cursorActivity', () => {
    updateCursor();
    updateTableStatus();
    highlightOutlineSoon();
  });
  // ---------- preview ----------
  const previewEl = $('#preview');
  const previewPane = $('#panel-preview');
  const jsonHost = $('#json-view');

  const htmlHost = $('#html-view');

  function showPreviewKind(kind) {
    previewEl.classList.toggle('hidden', kind !== 'markdown');
    jsonHost.classList.toggle('hidden', kind !== 'json');
    htmlHost.classList.toggle('hidden', kind !== 'html');
    $('#export-btn').classList.toggle('hidden', !exportsFor(state.file).length);
    if (kind !== 'html') htmlView.clear();
    previewPane.scrollTop = 0;
  }

  /** Puts a new version of the whole text into the editor as one undoable change. */
  function applyEditorText(text) {
    const { left, top } = cm.getScrollInfo();
    const cursor = cm.getCursor();
    cm.operation(() => {
      cm.replaceRange(text, CodeMirror.Pos(cm.firstLine(), 0), CodeMirror.Pos(cm.lastLine()), 'rewrite');
      cm.setCursor(cursor);
      cm.scrollTo(left, top);
    });
  }

  let revealMark = null;
  function revealLine(line, ch = 0) {
    if (!shownPanels().editor) return;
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

  const jsonView = window.MarviteJson.create(jsonHost, {
    mode: prefs.jsonMode,
    onModeChange: (mode) => {
      prefs.jsonMode = mode;
      savePrefs();
    },
    onEdit: applyEditorText,
    onReveal: revealLine,
    onUndo: () => cm.undo(),
    onRedo: () => cm.redo(),
    onFormat: () => prettify(),
    onSchema: (btn) => schemaMenu(btn),
    showMenu: (x, y, items) => showMenu(x, y, items),
    status,
  });

  // In a web page a leading slash means the site's root; the project folder is the best guess for it.
  function pageFile(rel) {
    const path = localPath(rel);
    const { path: page } = state.file;
    return path.startsWith('/') && inProject(page) ? resolvePath(state.project.path, path.slice(1)) : resolvePath(dirname(page), path);
  }
  const htmlView = window.MarviteHtml.create(htmlHost, {
    resolve: (rel) => TAURI.core.convertFileSrc(pageFile(rel)),
    read: async (rel) => (await invoke('read_file', { path: pageFile(rel) })).text,
    onLink: (href) => openLink(href, pageFile),
  });

  // ---------- export ----------
  const fileUrl = (path) => 'file://' + path.split('/').map(encodeURIComponent).join('/');
  // Builds pages for printing; its own frame is never shown.
  const printView = window.MarviteHtml.create(document.createElement('div'), {
    resolve: (rel) => fileUrl(pageFile(rel)),
    read: async (rel) => (await invoke('read_file', { path: pageFile(rel) })).text,
    keepLinks: true,
  });
  const EXPORTS = {
    html: { label: 'Export to HTML…', name: 'HTML page', from: ['markdown'] },
    pdf: { label: 'Export to PDF…', name: 'PDF document', from: ['markdown', 'html'] },
  };
  const exportsFor = (tab) => Object.keys(EXPORTS).filter((type) => tab && EXPORTS[type].from.includes(tab.kind));

  /** Writes the open document, unsaved edits included, to `target` as `type` ('html' or 'pdf'). */
  async function exportTo(type, target) {
    const { path: doc, kind } = state.file;
    status(`Exporting to ${basename(target)}…`);
    const text = cm.getValue();
    const out =
      kind === 'html'
        ? { ...(await printView.build(text)), missing: [], web: [] }
        : await window.MarviteExport.markdown(text, {
            title: basename(doc).replace(/\.[^.]+$/, ''),
            path: (link) => resolvePath(dirname(doc), localPath(link)),
            read: (path) => invoke('read_asset', { path }),
          });
    if (type === 'pdf') await invoke('export_pdf', { path: target, html: out.html, doc });
    else await invoke('export_html', { path: target, html: out.html });
    const files = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
    const notes = [];
    if (out.missing.length) notes.push(`${files(out.missing.length, 'image')} could not be found: ${out.missing.join(', ')}`);
    if (out.web.length && type === 'html') notes.push(`${files(out.web.length, 'image')} from the web still ${out.web.length === 1 ? 'needs' : 'need'} a connection`);
    status(`Exported to ${shortPath(target)}${notes.length ? `. ${notes.join('. ')}` : ''}`, out.missing.length > 0);
  }

  async function exportDialog(type) {
    const { name } = EXPORTS[type];
    try {
      let target = await invoke('plugin:dialog|save', {
        options: { title: EXPORTS[type].label.replace('…', ''), defaultPath: state.file.path.replace(/(\.[^./\\]+)?$/, `.${type}`), filters: [{ name, extensions: [type] }] },
      });
      if (!target) return;
      if (!/\.[^./\\]+$/.test(target)) {
        // The dialog only asked about the name without the extension.
        target += `.${type}`;
        if ((await invoke('path_kind', { path: target })) !== 'missing' && !(await confirm('Replace file?', `${basename(target)} already exists.`, 'Replace', true))) return;
      }
      await exportTo(type, target);
    } catch (e) {
      fail(e);
    }
  }
  $('#export-btn').addEventListener('click', () => {
    const r = $('#export-btn').getBoundingClientRect();
    showMenu(r.left, r.bottom + 6, exportsFor(state.file).map((type) => ({ label: EXPORTS[type].label, action: () => exportDialog(type) })));
  });

  // ---------- JSON schemas ----------
  // Schema path → promise of { files, validate }.
  const schemas = new Map();
  let schemaSeq = 0;
  const projectPath = (path) => '/' + relSlashes(path);

  /** The schema of a JSON file: { path, chosen } or { hint } if there is none that can be used. */
  function schemaOf(tab, value) {
    const chosen = inProject(tab.path) && state.settings && state.settings.schemas[projectPath(tab.path)];
    if (chosen) return { path: resolvePath(state.project.path, chosen.slice(1)), chosen: true };
    const own = value && typeof value === 'object' && !Array.isArray(value) && value.$schema;
    if (typeof own !== 'string' || !own || window.MarviteSchema.isMeta(own)) return {};
    if (window.MarviteSchema.isWeb(own)) return { hint: `The schema of this file is on the web (${own}). Marvite doesn’t download it; choose a local copy.` };
    return { path: resolvePath(dirname(tab.path), safeDecode(own.replace(/^file:\/\//, '').split('#')[0])) };
  }

  async function readForSchema(path) {
    const tab = tabFor(path);
    if (tab) return tab.doc.getValue();
    return (await invoke('read_file', { path: inProject(path) ? path : await invoke('open_external_file', { path }) })).text;
  }

  async function checkSchema() {
    const id = ++schemaSeq;
    const tab = state.file;
    let value;
    try {
      value = JSON.parse(cm.getValue().replace(/^\ufeff/, ''));
    } catch (_) {
      jsonView.showSchema(null);
      return;
    }
    const { path, hint } = schemaOf(tab, value);
    if (!path) {
      jsonView.showSchema(null, hint);
      return;
    }
    if (!schemas.has(path)) schemas.set(path, window.MarviteSchema.load(path, { read: readForSchema, resolve: (file, rel) => resolvePath(dirname(file), rel) }));
    const result = { name: basename(path) };
    try {
      result.problems = (await schemas.get(path)).validate(value);
    } catch (e) {
      result.error = String((e && e.message) || e);
    }
    if (id === schemaSeq && state.file === tab) jsonView.showSchema(result);
  }

  function forgetSchemas() {
    schemas.clear();
    if (state.file && state.file.kind === 'json') checkSchema();
  }

  async function setSchema(tab, path) {
    try {
      const settings = await invoke('get_project_settings');
      const next = { ...settings.schemas };
      if (path) next[projectPath(tab.path)] = projectPath(path);
      else delete next[projectPath(tab.path)];
      await saveSettings({ ...settings, schemas: next });
      forgetSchemas();
    } catch (e) {
      fail(e);
    }
  }

  function schemaMenu(btn) {
    const tab = state.file;
    let value = null;
    try {
      value = JSON.parse(cm.getValue());
    } catch (_) {}
    const { path, chosen } = schemaOf(tab, value);
    const r = btn.getBoundingClientRect();
    const outside = !inProject(tab.path);
    showMenu(r.left, r.bottom + 4, [
      { label: 'Choose schema file…', disabled: outside, hint: outside ? 'project files only' : '', action: () => chooseSchema(tab) },
      { label: path ? `Open ${basename(path)}` : 'Open schema', disabled: !path, action: () => openAnyFile(path) },
      { label: 'Stop checking', disabled: !chosen, action: () => setSchema(tab, null) },
    ]);
  }

  async function chooseSchema(tab) {
    const picked = await invoke('plugin:dialog|open', {
      options: { multiple: false, directory: false, title: 'Choose a JSON schema', defaultPath: dirname(tab.path), filters: [{ name: 'JSON', extensions: ['json'] }] },
    }).catch(fail);
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    if (inProject(path)) setSchema(tab, path);
    else status('Put the schema file inside the project first', true);
  }

  let renderSeq = 0;
  let lineAnchors = [];
  let lastRenderMs = 0;
  const debugTimings = localStorage.getItem('marvite.debug') === '1';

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
    if (state.file.kind !== 'markdown') {
      lineAnchors = [];
      if (state.file.kind === 'json') {
        jsonView.update(cm.getValue());
        checkSchema();
      }
      if (state.file.kind === 'html') htmlView.update(cm.getValue(), state.file);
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
      img.src = TAURI.core.convertFileSrc(resolvePath(base, localPath(src)));
    });
  }

  /**
   * Collects (source line, preview offset) pairs from every block stamped with a source line,
   * kept strictly increasing on both axes so they form a piecewise-linear scroll map.
   */
  function collectAnchors() {
    lineAnchors = [];
    if (!state.file || state.file.kind !== 'markdown') return;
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
    const shown = shownPanels();
    if (!shown.editor || !shown.preview || !state.file || lineAnchors.length < 2) return;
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
    } else if (state.file) {
      openLink(href, (rel) => resolvePath(dirname(state.file.path), localPath(rel)));
    }
  });

  function safeDecode(url) {
    try {
      return decodeURIComponent(url);
    } catch (_) {
      return url;
    }
  }
  /** The file a relative link names, without its query and fragment. */
  const localPath = (link) => safeDecode(link.split(/[?#]/)[0]);

  /** Follows a link of the previewed document: web links in the browser, files in a tab, folders in the tree. */
  async function openLink(href, toPath) {
    if (href.startsWith('//')) href = 'https:' + href;
    if (/^(https?:|mailto:|tel:)/i.test(href)) {
      invoke('plugin:opener|open_url', { url: href }).catch(fail);
      return;
    }
    if (/^[a-z][a-z0-9+.-]+:/i.test(href)) {
      status("Links of this kind can't be opened: " + href);
      return;
    }
    const path = toPath(href);
    const kind = await invoke('path_kind', { path });
    if (kind === 'file') openAnyFile(path);
    else if (kind === 'dir' && inProject(path)) revealInTree(path);
    else status(`${relToProject(path)} ${kind === 'dir' ? 'is a folder outside the project' : "doesn't exist"}`, true);
  }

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
    code: '<svg viewBox="0 0 24 24"><path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.3 6l-2.6 12"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/></svg>',
    json: '<svg viewBox="0 0 24 24"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5M10 11.5c-1 0-1.3.5-1.3 1.2v.6c0 .5-.3.8-.9.8.6 0 .9.3.9.8v.6c0 .7.3 1.2 1.3 1.2M14 11.5c1 0 1.3.5 1.3 1.2v.6c0 .5.3.8.9.8-.6 0-.9.3-.9.8v.6c0 .7-.3 1.2-1.3 1.2"/></svg>',
  };

  async function refreshTree() {
    if (!state.project) return;
    const project = state.project.path;
    try {
      const listing = await invoke('list_tree', { docExts: F.docExts });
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
    const { dirtyFiles, dirtyDirs } = dirtySets();
    const frag = document.createDocumentFragment();
    const walk = (nodes, depth) => {
      for (const node of nodes) {
        const row = document.createElement('div');
        row.className = 'tree-row' + (node.isDir ? ' dir' : isMarkdown(node.name) || F.forPath(node.name).doc ? ' md' : F.known(node.name) ? '' : ' other');
        if (node.excluded) row.classList.add('excluded');
        row.dataset.path = node.path;
        row.dataset.dir = node.isDir ? '1' : '';
        row.style.paddingLeft = 10 + depth * 14 + 'px';
        const open = node.isDir && state.expanded.has(node.path);
        if (open) row.classList.add('open');
        if (state.file && node.path === state.file.path) row.classList.add('active');
        if (node.isDir ? dirtyDirs.has(node.path) : dirtyFiles.has(node.path)) row.classList.add(node.isDir ? 'has-dirty' : 'dirty');
        if (node.path === state.selected) row.classList.add('selected');
        row.innerHTML =
          `<span class="twisty">${node.isDir && !node.excluded ? ICONS.chevron : ''}</span>` +
          `<span class="ficon">${node.isDir ? ICONS.folder : fileIcon(node.name)}</span>`;
        const label = document.createElement('span');
        label.className = 'fname';
        label.textContent = node.name;
        row.appendChild(label);
        row.title = relToProject(node.path) + (node.excluded ? ' (excluded from search)' : row.classList.contains('dirty') ? ' (unsaved changes)' : '');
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

  /** Paths of open files with unsaved edits, and of the project folders that contain them. */
  function dirtySets() {
    const dirtyFiles = new Set(state.tabs.filter(tabDirty).map((t) => t.path));
    const dirtyDirs = new Set();
    if (state.project) {
      for (const f of dirtyFiles) {
        for (let d = dirname(f); isInside(d, state.project.path) && d !== state.project.path; d = dirname(d)) dirtyDirs.add(d);
      }
    }
    return { dirtyFiles, dirtyDirs };
  }

  /** Updates unsaved-change marks on the rows already drawn, without rebuilding the tree. */
  function markTreeDirty() {
    const { dirtyFiles, dirtyDirs } = dirtySets();
    for (const row of treeEl.querySelectorAll('.tree-row')) {
      const p = row.dataset.path;
      if (row.dataset.dir) row.classList.toggle('has-dirty', dirtyDirs.has(p));
      else {
        const d = dirtyFiles.has(p);
        row.classList.toggle('dirty', d);
        row.title = relToProject(p) + (d ? ' (unsaved changes)' : '');
      }
    }
  }

  function revealInTree(path) {
    if (!state.project || !isInside(path, state.project.path)) return;
    for (let d = dirname(path); isInside(d, state.project.path) && d !== state.project.path; d = dirname(d)) state.expanded.add(d);
    state.selected = path;
    if (!prefs.panels.tree) togglePanel('tree');
    setSideView('files');
    renderTree();
    const row = treeEl.querySelector(`.tree-row[data-path="${CSS.escape(path)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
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
    if (row.classList.contains('excluded')) {
      renderTree();
      status('Excluded folder. Right-click it to include it again.');
    } else if (row.dataset.dir) {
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
      ...(isDir && !isRoot
        ? [row.classList.contains('excluded') ? { label: 'Include in search', action: () => includeFolder(path) } : { label: 'Exclude from search', action: () => excludeFolder(path) }]
        : []),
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

  async function saveSettings(settings) {
    await invoke('save_project_settings', { settings });
    state.settings = settings;
    updateFormatStatus();
    searchView.refresh();
    await refreshTree();
  }

  const relSlashes = (path) => relToProject(path).replace(/\\/g, '/');

  async function excludeFolder(path) {
    const rel = relSlashes(path);
    try {
      const settings = await invoke('get_project_settings');
      await saveSettings({ ...settings, exclude: [...settings.exclude, '/' + rel] });
      status(`${rel} is no longer searched`);
    } catch (e) {
      fail(e);
    }
  }

  async function includeFolder(path) {
    const rel = relSlashes(path);
    const name = basename(path);
    const plain = (x) => x.trim().replace(/^\/+|\/+$/g, '');
    try {
      const settings = await invoke('get_project_settings');
      const byName = settings.exclude.some((x) => !x.trim().startsWith('/') && plain(x) === name);
      await saveSettings({ ...settings, exclude: settings.exclude.filter((x) => plain(x) !== rel && !(plain(x) === name && !x.trim().startsWith('/'))) });
      status(byName ? `Every folder named ${name} is searched now` : `${rel} is searched now`);
    } catch (e) {
      fail(e);
    }
  }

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
      for (const tab of state.tabs) {
        if (!isInside(tab.path, path)) continue;
        tab.path = remapPath(tab.path, path, dest);
        tab.fmt = F.forPath(tab.path);
        tab.kind = tab.fmt.preview;
        syncDraft(tab);
      }
      const [from, to] = [projectPath(path), projectPath(dest)];
      const moved = Object.entries(state.settings?.schemas || {}).map((pair) => pair.map((x) => remapPath(x, from, to)));
      if (moved.some(([k, v]) => state.settings.schemas[k] !== v)) await saveSettings({ ...state.settings, schemas: Object.fromEntries(moved) });
      if (state.file && state.file.docFmt !== state.file.fmt) {
        // The new extension means another format.
        applyFormat(state.file);
        renderPreview(true);
        renderOutline();
      }
      if (state.file) $('#status-path').textContent = relToProject(state.file.path);
      rememberOpenTabs();
      renderTabs();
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
      state.tabs.filter((t) => isInside(t.path, path)).forEach(dropTab);
      state.selected = null;
      await refreshTree();
      status('Moved to trash');
    } catch (e) {
      fail(e);
    }
  }

  // ---------- outline ----------
  const outlineEl = $('#outline');
  let outlineItems = [];

  // Strips inline markdown so headings read as plain text.
  const plainHeading = (t) =>
    t
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/(\*\*|__|\*|_|~~|`)/g, '')
      .trim();

  /** ATX and setext headings of a markdown document, skipping fenced code, math blocks and front matter. */
  function markdownHeadings(doc) {
    const out = [];
    let fence = null;
    let math = false;
    let prevPara = false;
    const n = doc.lineCount();
    for (let i = 0; i < n; i++) {
      const line = doc.getLine(i);
      if (i === 0 && /^---\s*$/.test(line)) {
        // YAML front matter: skip to its closing line.
        let j = 1;
        while (j < n && !/^(---|\.\.\.)\s*$/.test(doc.getLine(j))) j++;
        if (j < n) {
          i = j;
          continue;
        }
      }
      const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = null;
        continue;
      }
      if (f) {
        fence = f[1];
        prevPara = false;
        continue;
      }
      if (/^\s*\$\$/.test(line)) {
        const single = /^\s*\$\$.*\S.*\$\$\s*$/.test(line) && line.trim().length > 4;
        if (!single) math = !math;
        prevPara = false;
        continue;
      }
      if (math) continue;
      const atx = line.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/);
      if (atx) {
        out.push({ level: atx[1].length, text: plainHeading(atx[2] || ''), line: i });
        prevPara = false;
        continue;
      }
      const setext = line.match(/^ {0,3}(=+|-+)[ \t]*$/);
      if (setext && prevPara) {
        const prev = out.length && out[out.length - 1].line === i - 1 ? null : doc.getLine(i - 1);
        if (prev !== null) out.push({ level: setext[1][0] === '=' ? 1 : 2, text: plainHeading(prev), line: i - 1 });
        prevPara = false;
        continue;
      }
      const blank = !line.trim();
      // Setext underlines only follow plain paragraph lines (not lists, quotes, tables or indented code).
      prevPara = !blank && !/^ {0,3}([-*+]\s|\d+[.)]\s|>|\|)/.test(line) && !/^( {4}|\t)/.test(line);
    }
    return out;
  }

  /** Top-level members of a JSON document (and the members of top-level objects). */
  function jsonHeadings(text) {
    let model;
    try {
      model = window.MarviteJson.parse(text);
    } catch (_) {
      return null;
    }
    const out = [];
    const add = (node, level) => {
      if (node.t === 'object') {
        for (const e of node.entries) {
          out.push({ level, text: e.k === '' ? '""' : e.k, line: e.line != null ? e.line : e.v.line });
          if (level < 2 && (e.v.t === 'object' || e.v.t === 'array')) add(e.v, level + 1);
        }
      } else if (node.t === 'array') {
        node.items.forEach((item, i) => {
          if (i < 200) out.push({ level, text: `[${i}]`, line: item.line });
        });
      }
    };
    add(model, 1);
    return out;
  }

  function renderOutline() {
    if (prefs.sideView !== 'outline') return;
    outlineEl.innerHTML = '';
    if (!state.file) {
      outlineItems = [];
      outlineEl.innerHTML = '<div class="tree-empty">Open a document to see its outline.</div>';
      return;
    }
    if (state.file.kind !== 'json' && state.file.kind !== 'markdown') {
      outlineItems = [];
      outlineEl.innerHTML = '<div class="tree-empty">There is no outline for this kind of file.</div>';
      return;
    }
    const items = state.file.kind === 'json' ? jsonHeadings(cm.getValue()) : markdownHeadings(cm.getDoc());
    if (items === null) {
      outlineEl.innerHTML = '<div class="tree-empty">The JSON doesn’t parse; fix it to see its outline.</div>';
      return;
    }
    outlineItems = items;
    if (!items.length) {
      outlineEl.innerHTML =
        state.file.kind === 'json'
          ? '<div class="tree-empty">This JSON has no keys.</div>'
          : '<div class="tree-empty">No headings yet.<br>Lines starting with # appear here.</div>';
      return;
    }
    const min = Math.min(...items.map((h) => h.level));
    const frag = document.createDocumentFragment();
    items.forEach((h, i) => {
      const row = document.createElement('div');
      row.className = `outline-row l${h.level - min + 1}`;
      row.style.paddingLeft = 6 + (h.level - min) * 14 + 'px';
      row.dataset.index = i;
      row.title = `Line ${h.line + 1}`;
      const lvl = document.createElement('span');
      lvl.className = 'olevel';
      lvl.textContent = state.file.kind === 'json' ? '' : 'H' + h.level;
      const label = document.createElement('span');
      label.className = 'otext';
      label.textContent = h.text || '(empty heading)';
      row.append(lvl, label);
      frag.appendChild(row);
    });
    outlineEl.appendChild(frag);
    highlightOutline();
  }
  const renderOutlineSoon = debounce(() => renderOutline(), 250);

  /** Marks the section the cursor is in. */
  function highlightOutline() {
    if (prefs.sideView !== 'outline' || !state.file || !outlineItems.length) return;
    const line = cm.getCursor().line;
    let cur = -1;
    for (let i = 0; i < outlineItems.length && outlineItems[i].line <= line; i++) cur = i;
    outlineEl.querySelectorAll('.outline-row.current').forEach((r) => r.classList.remove('current'));
    const row = cur >= 0 ? outlineEl.querySelector(`.outline-row[data-index="${cur}"]`) : null;
    if (row) {
      row.classList.add('current');
      row.scrollIntoView({ block: 'nearest' });
    }
  }
  const highlightOutlineSoon = debounce(highlightOutline, 80);

  outlineEl.addEventListener('click', (e) => {
    const row = e.target.closest('.outline-row');
    if (!row) return;
    const h = outlineItems[+row.dataset.index];
    if (!h) return;
    if (shownPanels().editor) {
      cm.setCursor({ line: h.line, ch: 0 });
      const y = cm.heightAtLine(h.line, 'local');
      cm.scrollTo(null, Math.max(0, y - 8));
      cm.focus();
    } else if (state.file.kind === 'markdown') {
      // Preview only: scroll it to the block that starts at or before the heading's line.
      const blocks = Array.from(previewEl.querySelectorAll('[data-line]')).filter((el) => +el.dataset.line <= h.line);
      const target = blocks.length ? blocks[blocks.length - 1] : null;
      if (target) target.scrollIntoView({ block: 'start' });
    }
    outlineEl.querySelectorAll('.outline-row.current').forEach((r) => r.classList.remove('current'));
    row.classList.add('current');
  });

  // ---------- search ----------
  const searchEl = $('#search-view');
  const searchView = window.MarviteSearch.createView(searchEl, {
    search: (query) =>
      invoke('search_project', {
        query,
        open: Object.fromEntries(state.tabs.filter((t) => tabDirty(t) && inProject(t.path)).map((t) => [t.path, t.doc.getValue()])),
      }),
    cancel: () => invoke('cancel_search').catch(() => {}),
    hasProject: () => !!state.project,
    relative: relToProject,
    icon: fileIcon,
    open: async (path, match) => {
      await openFile(path, { focusEditor: false });
      if (!state.file || state.file.path !== path) return;
      showEditor();
      revealLine(match.line);
      cm.setSelection({ line: match.line, ch: match.start }, { line: match.line, ch: match.end }, { scroll: false });
      cm.scrollIntoView({ from: { line: match.line, ch: match.start }, to: { line: match.line, ch: match.end } }, 40);
      cm.focus();
    },
  });

  const goTo = window.MarviteSearch.createGoTo($('#goto-backdrop'), {
    files: () => (state.project ? invoke('list_files').catch(() => []) : []),
    recent: () => [...state.tabs].sort((a, b) => b.lastUsed - a.lastUsed).map((t) => t.path),
    relative: relToProject,
    icon: fileIcon,
    open: (path) => openFile(path),
  });

  /** Makes the editor visible, for commands that work on the text. */
  function showEditor() {
    if (!shownPanels().editor) togglePanel('editor');
  }

  function openFind(options) {
    if (!state.file) return;
    showEditor();
    findBar.open(options);
  }

  function openSearch() {
    if (!prefs.panels.tree) togglePanel('tree');
    const sel = state.file ? cm.getSelection() : '';
    setSideView('search');
    searchView.focus(sel && !sel.includes('\n') ? sel : '');
  }

  const SIDE_VIEWS = { files: [treeEl, 'Files'], outline: [outlineEl, 'Outline'], search: [searchEl, 'Search'] };

  function setSideView(view) {
    prefs.sideView = SIDE_VIEWS[view] ? view : 'files';
    savePrefs();
    document.querySelectorAll('.side-mode').forEach((b) => {
      const on = b.dataset.view === prefs.sideView;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    for (const [name, [el]] of Object.entries(SIDE_VIEWS)) el.classList.toggle('hidden', name !== prefs.sideView);
    const files = prefs.sideView === 'files';
    $('#tree-actions').classList.toggle('hidden', !files);
    $('#tree-title').textContent = files && state.project ? state.project.name : SIDE_VIEWS[prefs.sideView][1];
    if (prefs.sideView === 'outline') renderOutline();
    if (prefs.sideView === 'search') searchView.refresh();
  }
  document.querySelectorAll('.side-mode').forEach((b) => b.addEventListener('click', () => (b.dataset.view === 'search' ? openSearch() : setSideView(b.dataset.view))));

  // ---------- projects ----------
  const README_RE = /^readme\.md$/i;

  async function activateProject(info) {
    state.project = info;
    state.expanded = new Set();
    state.selected = null;
    state.tree = [];
    state.treeLoaded = false;
    state.treeTruncated = false;
    dropAllTabs();
    $('#project-name').textContent = info.name;
    if (prefs.sideView === 'files') $('#tree-title').textContent = info.name;
    renderTree();
    state.settings = null;
    goTo.reset();
    searchView.reset();
    const [settings] = await Promise.all([invoke('get_project_settings').catch(() => null), refreshTree()]);
    state.settings = settings;
    if (!state.tree.some((n) => !n.isDir)) {
      state.tree.filter((n) => n.isDir).forEach((n) => state.expanded.add(n.path));
      renderTree();
    }
    const startup = settings ? settings.startup : 'last';
    let toOpen = null;
    if (startup === 'last') {
      // Reopen the tabs that were open last time, in order, and show the last edited one.
      let paths = [];
      try {
        paths = JSON.parse(localStorage.getItem('marvite.tabs.' + info.path) || '[]');
      } catch (_) {}
      const last = localStorage.getItem('marvite.lastFile.' + info.path);
      if (last && !paths.includes(last)) paths.push(last);
      for (const p of paths.slice(0, 30)) {
        if (!state.project || state.project.path !== info.path) return;
        if (typeof p !== 'string' || !isInside(p, info.path) || tabFor(p)) continue;
        if ((await invoke('path_kind', { path: p })) !== 'file') continue;
        try {
          const tab = await loadTab(p);
          // loadTab inserts after the active tab; keep the saved order instead.
          state.tabs.splice(state.tabs.indexOf(tab), 1);
          state.tabs.push(tab);
        } catch (_) {}
      }
      toOpen = tabFor(last) ? last : state.tabs.length ? state.tabs[0].path : null;
      renderTabs();
    } else if (startup === 'readme') {
      const readme = state.tree.find((n) => !n.isDir && README_RE.test(n.name));
      if (readme) toOpen = readme.path;
    }
    if (toOpen) await openFile(toOpen, { focusEditor: false });
    updateFormatStatus();
    offerDrafts();
  }

  async function openProject(path) {
    if (!(await settleAll())) return;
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
    if (!(await settleAll())) return;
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
      text: `Saved in ${state.project.name}/.marvite/settings.json`,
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
        {
          id: 'lineEndings',
          label: 'Line endings of saved files',
          type: 'select',
          value: current.lineEndings,
          options: [
            ['auto', 'Automatic: keep what each file has'],
            ['lf', 'LF (Linux, macOS)'],
            ['crlf', 'CRLF (Windows)'],
          ],
          help: 'With Automatic, new files get what most files in the project have.',
        },
        {
          id: 'imageFolder',
          label: 'Folder for pasted and dropped images',
          value: current.imageFolder,
          placeholder: 'images',
          help: 'Next to the document; start with / for a folder of the project.',
        },
        {
          id: 'exclude',
          label: 'Excluded folders (not searched, contents not listed)',
          type: 'list',
          value: current.exclude,
          placeholder: 'build or /docs/old',
          help: 'A name excludes every folder called that; a path starting with / excludes that one folder.',
        },
      ],
      okLabel: 'Save',
    });
    if (!res) return;
    try {
      await saveSettings({ ...current, ...res });
      status('Project settings saved');
    } catch (e) {
      fail(e);
    }
  }

  async function closeProject() {
    if (!(await settleAll())) return;
    await invoke('close_project');
    state.project = null;
    state.settings = null;
    state.tree = [];
    dropAllTabs();
    goTo.reset();
    searchView.reset();
    $('#project-name').textContent = 'No project';
    if (prefs.sideView === 'files') $('#tree-title').textContent = 'Files';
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
          title: 'Open file',
          filters: [
            { name: 'Documents and code', extensions: F.allExts },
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

  const about = window.MarviteAbout.create($('#about'), { load: () => invoke('about') });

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
      '-',
      { label: 'About Marvite', action: () => about.open().catch(fail) },
    ]);
  }

  // ---------- drag & drop, external changes ----------
  const dropOverlay = $('#drop-overlay');
  // Pictures go into the open document; an SVG opens as text if there is none to put it in.
  const asImages = (paths) => takesImages() && paths.every((p) => IMAGE_EXT.test(p));
  TAURI.webview.getCurrentWebview().onDragDropEvent((event) => handleDrop(event.payload));

  async function handleDrop({ type, paths, position }) {
    if (type === 'enter') {
      const images = !!paths && paths.length > 0 && asImages(paths);
      $('#drop-title').textContent = images ? 'Drop to insert' : 'Drop to open';
      $('#drop-text').textContent = images ? `The image goes into ${basename(state.file.path)}` : 'A file opens in the editor · a folder opens as a project';
      dropOverlay.classList.toggle('hidden', !(paths && paths.length));
    }
    else if (type === 'leave') dropOverlay.classList.add('hidden');
    else if (type === 'drop') {
      dropOverlay.classList.add('hidden');
      if (!paths.length || !asImages(paths)) {
        await openPaths(paths);
        return;
      }
      const spot = { left: position.x / window.devicePixelRatio, top: position.y / window.devicePixelRatio };
      const box = panelEls.editor.getBoundingClientRect();
      const inEditor = spot.left >= box.left && spot.left <= box.right && spot.top >= box.top && spot.top <= box.bottom;
      insertImages(paths.map(importImage), inEditor ? cm.coordsChar(spot, 'window') : cm.getCursor());
    }
  }

  // Folders open as projects, files as documents (from drag & drop or the command line).
  async function openPaths(paths) {
    if (!paths || !paths.length) return;
    const kinds = await Promise.all(paths.map((p) => invoke('path_kind', { path: p })));
    // A folder becomes the project first, then every file opens in its own tab.
    const dir = paths.find((_, i) => kinds[i] === 'dir');
    if (dir) await openProject(dir);
    for (const [i, p] of paths.entries()) {
      if (kinds[i] !== 'file') continue;
      if (IMAGE_EXT.test(p) && !/\.svg$/i.test(p)) status('Open a markdown file first, then drop the image into it', true);
      else await openAnyFile(p);
    }
  }

  TAURI.event.listen('open-paths', (event) => openPaths(event.payload));

  async function reloadFromDisk(tab) {
    const path = tab.path;
    if (tabDirty(tab)) {
      status(`${basename(path)} changed on disk; your unsaved edits are kept`);
      return;
    }
    let file;
    try {
      file = await invoke('read_file', { path });
      // Detection is a guess for anything but UTF-8, so stay with the encoding the tab already has.
      if (file.encoding !== tab.encoding && (file.encoding !== 'UTF-8' || /^[\0-\x7f]*$/.test(file.text))) {
        file = await invoke('read_file', { path, encoding: tab.encoding });
      }
    } catch (_) {
      if (tab === state.file) status(`${basename(path)} was moved or deleted on disk`, true);
      return;
    }
    if (!state.tabs.includes(tab) || tab.path !== path || tabDirty(tab)) return;
    const same = file.text === tab.doc.getValue();
    if (same && file.encoding === tab.encoding && file.eol === tab.eol) return;
    replaceContent(tab, file);
    if (same) return;
    status(`Reloaded ${basename(path)} (changed on disk)`);
  }

  TAURI.event.listen('fs-changed', (event) => {
    refreshTreeSoon();
    if (schemas.size) forgetSchemas();
    if (prefs.sideView === 'search') searchView.refresh();
    for (const tab of state.tabs) if (event.payload.includes(tab.path)) reloadFromDisk(tab);
  });

  function shortPath(p) {
    return p.length > 38 ? '…' + p.slice(-37) : p;
  }

  async function renderWelcome() {
    const host = $('#welcome-recent');
    $('#welcome-hint').textContent = state.project
      ? 'Pick a file from the tree, create one with Ctrl+N, or drop files here.'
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

  /** The panels on screen. A file without a preview gives all the room to the editor. */
  function shownPanels() {
    const v = prefs.panels;
    if (!state.file || state.file.kind) return v;
    return { tree: v.tree, editor: v.editor || v.preview, preview: false };
  }

  function applyPanels() {
    const v = shownPanels();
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
    $('#doc-area').classList.toggle('collapsed', !(v.editor || v.preview));
    panelEls.tree.style.flex = v.editor || v.preview ? `0 0 ${prefs.treeWidth}px` : '1 1 0';
    panelEls.editor.style.flex = `${v.preview ? prefs.split : 1} 1 0`;
    panelEls.preview.style.flex = `${v.editor ? 1 - prefs.split : 1} 1 0`;
    document.body.classList.toggle('preview-only', !v.editor && v.preview);
    const noPreview = !!state.file && !state.file.kind;
    const previewBtn = document.querySelector('.panel-toggle[data-panel="preview"]');
    previewBtn.classList.toggle('locked', noPreview || (v.preview && visible.length === 1));
    previewBtn.title = noPreview ? `There is no preview for ${state.file.fmt.name} files` : 'Toggle preview (Ctrl+3)';
    cm.refresh();
    if (v.preview) {
      collectAnchors();
      syncFrom('editor');
    }
  }

  function togglePanel(name) {
    const shown = shownPanels();
    const visible = PANELS.filter((p) => shown[p]);
    if (state.file && !state.file.kind && (name === 'preview' || (name === 'editor' && shown.editor))) {
      status(`There is no preview for ${state.file.fmt.name} files, so the editor stays open`);
      return;
    }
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
    if (name === 'editor' && shownPanels().editor && state.file) cm.focus();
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
    if (prefs.autosave && isDirty()) save(state.file, { quiet: true });
  });

  document.addEventListener(
    'keydown',
    (e) => {
      // Kept from the editor, which would otherwise pull the focus back to itself.
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (e.key === 'Escape') hideMenu();
      if ($('#about').open) return;
      if (modalResolve) {
        if (e.key === 'Escape') modalResolve(null);
        return;
      }
      if (e.key === 'F3') {
        take();
        if (state.file) showEditor();
        if (state.file) findBar.step(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyF') {
        take();
        prettify();
        return;
      }
      const heading = /^Digit([0-6])$/.exec(e.code);
      if (e.ctrlKey && e.altKey && heading && isMarkdownOpen() && cm.hasFocus()) {
        take();
        MD.setHeading(cm, +heading[1]);
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const format = !e.shiftKey && isMarkdownOpen() && cm.hasFocus() && FORMATS.find((f) => f.key === e.key.toLowerCase());
      if (format) {
        take();
        format.run();
        return;
      }
      const k = e.key.toLowerCase();
      const handlers = {
        s: () => (e.shiftKey ? saveAll() : save()),
        w: () => closeTab(state.file),
        tab: () => cycleTab(e.shiftKey ? -1 : 1),
        pagedown: () => cycleTab(1),
        pageup: () => cycleTab(-1),
        o: () => (e.shiftKey ? openFileDialog() : openProjectDialog()),
        n: () => (e.shiftKey ? newProjectDialog() : newEntry(null, false)),
        f: () => (e.shiftKey ? openSearch() : openFind()),
        h: () => openFind({ replace: true }),
        g: () => state.file && (showEditor(), findBar.step(e.shiftKey ? -1 : 1)),
        p: () => goTo.open(),
        1: () => togglePanel('tree'),
        2: () => togglePanel('editor'),
        3: () => togglePanel('preview'),
      };
      if (e.code && /^Digit[123]$/.test(e.code)) {
        take();
        handlers[e.code.slice(5)]();
      } else if (handlers[k]) {
        take();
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
    if (!anyDirty()) return;
    if (await saveAll()) return;
    event.preventDefault();
    if (await confirm('Quit without saving?', 'Some changes could not be saved. Marvite keeps a copy and offers it on the next start.', 'Quit', true)) {
      await Promise.all(state.tabs.map((t) => syncDraft(t)));
      appWindow.destroy();
    }
  });

  // ---------- boot ----------
  applyTheme();
  applyPanels();
  setSideView(prefs.sideView);
  renderTree();
  closeFile();
  (async () => {
    const launch = await invoke('take_launch_paths').catch(() => []);
    const launchKind = launch.length ? await invoke('path_kind', { path: launch[0] }) : null;
    const recent = await invoke('recent_projects').catch(() => []);
    if (recent.length && launchKind !== 'dir') await openProject(recent[0].path);
    await openPaths(launch);
    if (!state.project) offerDrafts();
  })();

  window.Marvite = { state, openProject, openFile, closeTab, togglePanel, setSideView, prefs, cm, handleDrop, exportTo };
})();
