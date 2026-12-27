/* The find and replace bar for the open file. Exposes window.MarviteFind. */
(function () {
  'use strict';

  const MAX_MATCHES = 20000;
  const escapeRe = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

  /** Builds the search expression; throws if the user's expression is invalid. */
  function pattern({ text, matchCase, wholeWord, regex }) {
    const flags = 'gm' + (matchCase ? '' : 'i');
    if (!wholeWord) return new RegExp(regex ? text : escapeRe(text), flags);
    if (regex) return new RegExp(`\\b(?:${text})\\b`, flags);
    try {
      return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(text)}(?![\\p{L}\\p{N}_])`, flags + 'u');
    } catch (_) {
      // WebKit before 16.4 has no lookbehind.
      return new RegExp(`\\b${escapeRe(text)}\\b`, flags);
    }
  }

  function create(bar, cm, opts) {
    bar.innerHTML = `
      <div class="find-row">
        <div class="find-box"><input type="text" class="find-input" placeholder="Find" aria-label="Find" spellcheck="false" />
          <button type="button" class="find-opt" data-opt="matchCase" title="Match case">Aa</button>
          <button type="button" class="find-opt" data-opt="wholeWord" title="Whole word"><u>ab</u></button>
          <button type="button" class="find-opt" data-opt="regex" title="Regular expression">.*</button></div>
        <span class="find-count" aria-live="polite"></span>
        <button type="button" class="icon-btn sm" data-act="prev" title="Previous match (Shift+Enter)"><svg viewBox="0 0 24 24"><path d="m6 14 6-6 6 6"/></svg></button>
        <button type="button" class="icon-btn sm" data-act="next" title="Next match (Enter)"><svg viewBox="0 0 24 24"><path d="m6 10 6 6 6-6"/></svg></button>
        <button type="button" class="icon-btn sm" data-act="close" title="Close (Esc)"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
      </div>
      <div class="find-row replace-row">
        <div class="find-box"><input type="text" class="replace-input" placeholder="Replace with" aria-label="Replace with" spellcheck="false" /></div>
        <button type="button" data-act="replace">Replace</button>
        <button type="button" data-act="all">Replace all</button>
      </div>`;
    const input = bar.querySelector('.find-input');
    const replaceInput = bar.querySelector('.replace-input');
    const count = bar.querySelector('.find-count');
    const options = { matchCase: false, wholeWord: false, regex: false };
    let re = null;
    // [start, end] offsets into the document's text.
    let matches = [];
    let current = -1;
    let overlay = null;
    let timer = null;

    const isOpen = () => !bar.classList.contains('hidden');

    function setOverlay() {
      if (overlay) cm.removeOverlay(overlay);
      overlay = null;
      if (!re) return;
      const line = new RegExp(re.source, re.flags);
      overlay = {
        token(stream) {
          line.lastIndex = stream.pos;
          const m = line.exec(stream.string);
          if (m && m.index === stream.pos && m[0]) {
            stream.pos += m[0].length;
            return 'searching';
          }
          if (m && m.index > stream.pos) stream.pos = m.index;
          else if (m) stream.next();
          else stream.skipToEnd();
          return null;
        },
      };
      cm.addOverlay(overlay);
    }

    function collect() {
      matches = [];
      if (!re) return;
      const text = cm.getValue();
      re.lastIndex = 0;
      let m;
      while (matches.length < MAX_MATCHES && (m = re.exec(text))) {
        if (m[0]) matches.push([m.index, m.index + m[0].length]);
        else re.lastIndex++;
      }
    }

    function showCount() {
      const more = matches.length === MAX_MATCHES ? '+' : '';
      count.classList.toggle('none', !!input.value && !matches.length);
      count.textContent = !input.value ? '' : !re ? 'Invalid expression' : !matches.length ? 'No matches' : `${current >= 0 ? current + 1 : '–'} of ${matches.length}${more}`;
    }

    /** The match that is selected in the editor, if any. */
    function locate() {
      const from = cm.indexFromPos(cm.getCursor('from'));
      const to = cm.indexFromPos(cm.getCursor('to'));
      current = matches.findIndex(([a, b]) => a === from && b === to);
    }

    function refresh() {
      clearTimeout(timer);
      re = null;
      if (input.value) {
        try {
          re = pattern({ text: input.value, ...options });
        } catch (_) {}
      }
      input.classList.toggle('invalid', !!input.value && !re);
      setOverlay();
      collect();
      locate();
      showCount();
    }

    function go(i) {
      if (!matches.length) return;
      current = (i + matches.length) % matches.length;
      const [a, b] = matches[current];
      const from = cm.posFromIndex(a);
      cm.setSelection(from, cm.posFromIndex(b), { scroll: false });
      const y = cm.charCoords(from, 'local').top;
      const { top, clientHeight } = cm.getScrollInfo();
      if (y < top + 30 || y > top + clientHeight - 60) cm.scrollTo(null, Math.max(0, y - clientHeight / 3));
      cm.scrollIntoView(from);
      showCount();
    }

    function step(dir) {
      if (!isOpen()) {
        open();
        if (!input.value) return;
      }
      if (timer) refresh();
      const at = cm.indexFromPos(cm.getCursor(dir > 0 ? 'to' : 'from'));
      if (dir > 0) {
        const i = matches.findIndex(([a]) => a >= at);
        go(i < 0 ? 0 : i);
      } else {
        let i = matches.length - 1;
        while (i >= 0 && matches[i][1] > at) i--;
        go(i < 0 ? matches.length - 1 : i);
      }
    }

    // "$1" only means something for a regular expression.
    const replacement = () => (options.regex ? replaceInput.value : replaceInput.value.replace(/\$/g, '$$$$'));

    function replaceOne() {
      refresh();
      if (current < 0) {
        step(1);
        return;
      }
      const text = cm.getValue();
      const [start, end] = matches[current];
      re.lastIndex = start;
      let out = null;
      // Replacing within the whole text keeps lookarounds and anchors working.
      text.replace(re, (...args) => {
        const groups = typeof args[args.length - 1] === 'object' ? args.pop() : null;
        const at = args[args.length - 2];
        if (at !== start) return '';
        out = expand(replacement(), args.slice(0, -2), text, start, end, groups);
        return '';
      });
      cm.replaceRange(out ?? '', cm.posFromIndex(start), cm.posFromIndex(end), '*replace');
      cm.setCursor(cm.posFromIndex(start + (out ?? '').length));
      refresh();
      step(1);
    }

    function expand(tpl, m, text, start, end, groups) {
      return tpl.replace(/\$(\$|&|`|'|\d{1,2}|<([^>]+)>)/g, (all, k, name) => {
        if (k === '$') return '$';
        if (k === '&') return m[0];
        if (k === '`') return text.slice(0, start);
        if (k === "'") return text.slice(end);
        if (name) return groups ? groups[name] ?? '' : all;
        return +k > 0 && +k < m.length ? m[+k] ?? '' : all;
      });
    }

    function replaceAll() {
      refresh();
      if (!re || !matches.length) return;
      const text = cm.getValue();
      let n = 0;
      text.replace(re, () => (n++, ''));
      re.lastIndex = 0;
      opts.replaceText(text.replace(re, replacement()));
      refresh();
      opts.status(`Replaced ${n} ${n === 1 ? 'match' : 'matches'}`);
    }

    function open({ replace = false } = {}) {
      const sel = cm.getSelection();
      if (sel && !sel.includes('\n')) input.value = options.regex ? escapeRe(sel) : sel;
      bar.classList.remove('hidden');
      if (replace) bar.classList.add('replacing');
      else if (document.activeElement !== replaceInput) bar.classList.remove('replacing');
      refresh();
      input.focus();
      input.select();
    }

    function close() {
      if (!isOpen()) return;
      bar.classList.add('hidden');
      clearTimeout(timer);
      if (overlay) cm.removeOverlay(overlay);
      overlay = null;
      cm.focus();
    }

    const refreshSoon = () => {
      if (!isOpen()) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 200);
    };

    input.addEventListener('input', () => {
      refresh();
      // Jump to the first match from where the cursor was.
      const at = cm.indexFromPos(cm.getCursor('from'));
      const i = matches.findIndex(([a]) => a >= at);
      if (matches.length) go(i < 0 ? 0 : i);
    });
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Enter' && e.target === replaceInput) {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) replaceAll();
        else replaceOne();
      }
    });
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.opt) {
        options[b.dataset.opt] = !options[b.dataset.opt];
        b.classList.toggle('active', options[b.dataset.opt]);
        b.setAttribute('aria-pressed', String(options[b.dataset.opt]));
        refresh();
        input.focus();
      }
      ({ prev: () => step(-1), next: () => step(1), close, replace: replaceOne, all: replaceAll })[b.dataset.act]?.();
    });
    cm.on('changes', refreshSoon);
    cm.on('swapDoc', () => isOpen() && refresh());
    cm.on('cursorActivity', () => {
      if (!isOpen() || timer) return;
      locate();
      showCount();
    });

    return { open, close, step, isOpen };
  }

  window.MarviteFind = { create, pattern };
})();
