/* Search in all files, and the "Go to file" box. Exposes window.MarviteSearch. */
(function () {
  'use strict';

  const F = window.MarviteFormats;
  const TOGGLES = [
    ['matchCase', 'Aa', 'Match case'],
    ['wholeWord', '<u>ab</u>', 'Whole word'],
    ['regex', '.*', 'Regular expression'],
  ];
  const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });

  /**
   * The Search view of the side panel.
   *
   * opts.search(query)  → promise of the backend's results
   * opts.cancel()       → stop a running search
   * opts.open(path, match) · opts.relative(path) · opts.icon(name) · opts.hasProject()
   */
  function createView(host, opts) {
    host.innerHTML = `
      <div class="search-form">
        <div class="find-box"><input type="text" class="search-input" placeholder="Search in all files" aria-label="Search in all files" spellcheck="false" />
          ${TOGGLES.map(([id, label, title]) => `<button type="button" class="find-opt" data-opt="${id}" title="${title}">${label}</button>`).join('')}</div>
        <select class="search-type" aria-label="File type"><option value="">All file types</option>${F.list.map((f) => `<option value="${f.id}">${f.name}</option>`).join('')}</select>
      </div>
      <div class="search-summary" aria-live="polite"></div>
      <div class="search-results" tabindex="0"></div>`;
    const input = host.querySelector('.search-input');
    const type = host.querySelector('.search-type');
    const summary = host.querySelector('.search-summary');
    const list = host.querySelector('.search-results');
    const options = { matchCase: false, wholeWord: false, regex: false };
    const collapsed = new Set();
    let results = null;
    let seq = 0;
    let timer = null;

    function query() {
      const f = F.list.find((x) => x.id === type.value);
      return { text: input.value, ...options, names: f ? [...f.exts, ...(f.names || [])] : [] };
    }

    async function run() {
      clearTimeout(timer);
      const id = ++seq;
      input.classList.remove('invalid');
      if (!input.value || !opts.hasProject()) {
        opts.cancel();
        results = null;
        list.replaceChildren();
        summary.textContent = opts.hasProject() ? '' : 'Open a folder to search its files.';
        return;
      }
      const slow = setTimeout(() => id === seq && (summary.textContent = 'Searching…'), 250);
      try {
        const r = await opts.search(query());
        if (id !== seq || r.cancelled) return;
        results = r;
        render();
      } catch (e) {
        if (id !== seq) return;
        results = null;
        list.replaceChildren();
        input.classList.toggle('invalid', options.regex);
        summary.textContent = String(e);
      } finally {
        clearTimeout(slow);
      }
    }

    function render() {
      const { files, total, limited } = results;
      const n = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
      summary.textContent = !total
        ? 'No matches'
        : limited
          ? `Showing the first ${n(total, 'match', 'matches')}. Narrow the search to see the rest.`
          : `${n(total, 'match', 'matches')} in ${n(files.length, 'file', 'files')}`;
      const frag = document.createDocumentFragment();
      files.forEach((file, fi) => {
        const rel = opts.relative(file.path);
        const name = rel.split(/[\\/]/).pop();
        const row = document.createElement('div');
        row.className = 'search-file' + (collapsed.has(file.path) ? '' : ' open');
        row.dataset.file = fi;
        row.title = rel;
        row.innerHTML = `<span class="twisty"><svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg></span><span class="ficon">${opts.icon(name)}</span>`;
        row.append(span('fname', name), span('sdir', rel.slice(0, -name.length - 1)), span('scount', file.matches.length + (file.more ? '+' : '')));
        frag.append(row);
        if (collapsed.has(file.path)) return;
        file.matches.forEach((m, mi) => {
          const hit = document.createElement('div');
          hit.className = 'search-hit';
          hit.dataset.file = fi;
          hit.dataset.match = mi;
          hit.title = `Line ${m.line + 1}`;
          const text = span('stext', '');
          text.append(m.before, Object.assign(document.createElement('mark'), { textContent: m.text }), m.after);
          hit.append(span('sline', m.line + 1), text);
          frag.append(hit);
        });
      });
      const top = list.scrollTop;
      list.replaceChildren(frag);
      list.scrollTop = top;
    }

    const runSoon = (ms = 250) => {
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    };
    input.addEventListener('input', () => {
      list.scrollTop = 0;
      runSoon();
    });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && run());
    type.addEventListener('change', run);
    host.addEventListener('click', (e) => {
      const opt = e.target.closest('.find-opt');
      if (opt) {
        options[opt.dataset.opt] = !options[opt.dataset.opt];
        opt.classList.toggle('active', options[opt.dataset.opt]);
        opt.setAttribute('aria-pressed', String(options[opt.dataset.opt]));
        run();
        return;
      }
      const row = e.target.closest('.search-file, .search-hit');
      if (!row || !results) return;
      const file = results.files[+row.dataset.file];
      if (row.dataset.match === undefined) {
        if (!collapsed.delete(file.path)) collapsed.add(file.path);
        render();
        return;
      }
      list.querySelector('.search-hit.current')?.classList.remove('current');
      row.classList.add('current');
      opts.open(file.path, file.matches[+row.dataset.match]);
    });

    return {
      focus(text) {
        if (text) input.value = text;
        input.focus();
        input.select();
        if (text || !results) run();
      },
      /** Searches again after files or edits changed. */
      refresh: () => input.value && runSoon(600),
      reset() {
        collapsed.clear();
        results = null;
        list.replaceChildren();
        run();
      },
    };
  }

  /** How well `path` matches typed letters: higher is better, null if they don't all appear in order. */
  function score(path, letters) {
    const lower = path.toLowerCase();
    const nameAt = Math.max(lower.lastIndexOf('/'), lower.lastIndexOf('\\')) + 1;
    const name = lower.slice(nameAt);
    const direct = name.indexOf(letters);
    if (direct >= 0) return { score: 1000 - direct * 4 - name.length, at: Array.from(letters, (_, i) => nameAt + direct + i) };
    const inPath = lower.indexOf(letters);
    if (inPath >= 0) return { score: 500 - path.length, at: Array.from(letters, (_, i) => inPath + i) };
    // Letters in order, matched from the end so the file name counts before its folders.
    const at = [];
    let i = lower.length - 1;
    for (let k = letters.length - 1; k >= 0; k--) {
      i = lower.lastIndexOf(letters[k], i);
      if (i < 0) return null;
      at.unshift(i--);
    }
    let points = 200 - path.length;
    at.forEach((p, k) => {
      if (k && p === at[k - 1] + 1) points += 10;
      if (p === 0 || /[\\/._\- ]/.test(lower[p - 1])) points += 12;
      if (p >= nameAt) points += 4;
    });
    return { score: points, at };
  }

  /** opts.files() → promise of paths · opts.recent() → open files first · opts.open(path) · opts.relative · opts.icon */
  function createGoTo(host, opts) {
    host.innerHTML = '<div class="goto"><input type="text" placeholder="Go to file" aria-label="Go to file" spellcheck="false" /><div class="goto-list"></div></div>';
    const input = host.querySelector('input');
    const list = host.querySelector('.goto-list');
    let files = [];
    let shown = [];
    let selected = 0;
    let seq = 0;

    function filter() {
      const letters = input.value.trim().toLowerCase().replace(/\s+/g, '');
      if (!letters) {
        const recent = opts.recent();
        shown = [...recent, ...files.filter((f) => !recent.includes(f))].slice(0, 50).map((path) => ({ path, rel: opts.relative(path), at: [] }));
      } else {
        shown = [];
        for (const path of files) {
          const rel = opts.relative(path);
          const s = score(rel, letters);
          if (s) shown.push({ path, rel, ...s });
        }
        shown.sort((a, b) => b.score - a.score || (a.rel < b.rel ? -1 : 1));
        shown.length = Math.min(shown.length, 50);
      }
      selected = 0;
      render();
    }

    function render() {
      list.replaceChildren(
        ...shown.map((f, i) => {
          const row = document.createElement('div');
          row.className = 'goto-row' + (i === selected ? ' selected' : '');
          row.dataset.index = i;
          const cut = Math.max(f.rel.lastIndexOf('/'), f.rel.lastIndexOf('\\')) + 1;
          const marked = (from, to, cls) => {
            const el = span(cls, '');
            for (let k = from; k < to; k++) el.append(f.at.includes(k) ? Object.assign(document.createElement('b'), { textContent: f.rel[k] }) : f.rel[k]);
            return el;
          };
          row.innerHTML = `<span class="ficon">${opts.icon(f.rel.slice(cut))}</span>`;
          row.append(marked(cut, f.rel.length, 'fname'), marked(0, Math.max(0, cut - 1), 'sdir'));
          return row;
        })
      );
      if (!shown.length) list.innerHTML = '<div class="tree-empty">No matching files</div>';
      list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    }

    function close() {
      host.classList.add('hidden');
      seq++;
    }
    function choose(i) {
      const f = shown[i];
      close();
      if (f) opts.open(f.path);
    }

    async function open() {
      const id = ++seq;
      host.classList.remove('hidden');
      input.value = '';
      filter();
      input.focus();
      const fresh = await opts.files();
      if (id !== seq) return;
      files = fresh;
      filter();
    }

    input.addEventListener('input', filter);
    host.addEventListener('keydown', (e) => {
      const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (move && shown.length) {
        selected = (selected + move + shown.length) % shown.length;
        render();
      } else if (e.key === 'Enter') choose(selected);
      else if (e.key === 'Escape') close();
      else return;
      e.preventDefault();
    });
    host.addEventListener('mousedown', (e) => {
      const row = e.target.closest('.goto-row');
      if (row) {
        e.preventDefault();
        choose(+row.dataset.index);
      } else if (e.target === host) close();
    });

    return { open, close, isOpen: () => !host.classList.contains('hidden'), reset: () => (files = []) };
  }

  window.MarviteSearch = { createView, createGoTo, score };
})();
