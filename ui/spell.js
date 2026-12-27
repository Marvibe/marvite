/* Marks misspelled words in the text on screen. Exposes window.MarviteSpell. */
(function () {
  'use strict';

  const WORD = /\p{L}[\p{L}\p{M}'’]*/gu;
  // Addresses and file names aren't words, and neither is math.
  const SKIP = /\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+|\S+@\S+|[^\s()[\]]*[\\/_][^\s()[\]]*|\$[^$\s](?:[^$]*[^$\s])?\$|[\p{L}\p{N}-]+\.[a-z][\p{L}\p{N}]*/giu;
  const SKIP_TOKEN = /comment|url|string|tag|attribute|formatting|meta|atom|keyword|builtin|\bhr\b/;
  const MARK = 'spell-error';

  /**
   * opts.check(words)   → promise of the misspelled ones
   * opts.enabled(cm)    → whether the shown document is checked
   */
  function create(cm, opts) {
    // word → whether it is spelled right
    const known = new Map();
    let timer = null;
    let seq = 0;

    /** Words of a line as [start, end, word], leaving out code, addresses, names in capitals and the like. */
    function wordsIn(line) {
      const text = cm.getLine(line);
      if (!text || !/\p{L}{2}/u.test(text)) return [];
      const covered = new Uint8Array(text.length);
      for (const m of text.matchAll(SKIP)) covered.fill(1, m.index, m.index + m[0].length);
      for (const t of cm.getLineTokens(line)) {
        const md = t.state && (t.state.base || t.state);
        if ((t.type && SKIP_TOKEN.test(t.type)) || (md && md.fencedEndRE)) covered.fill(1, t.start, t.end);
      }
      const out = [];
      for (const m of text.matchAll(WORD)) {
        const word = m[0].replace(/['’]+$/, '');
        const end = m.index + word.length;
        if (word.length < 2 || covered[m.index]) continue;
        if (/[\p{N}_]/u.test((text[m.index - 1] || '') + (text[end] || ''))) continue;
        // ACRONYMS and camelCase.
        if (/\p{Lu}/u.test(word.slice(1))) continue;
        out.push([m.index, end, word]);
      }
      return out;
    }

    async function run() {
      const id = ++seq;
      if (!opts.enabled()) return;
      const doc = cm.getDoc();
      const { from, to } = cm.getViewport();
      const found = [];
      const ask = new Set();
      for (let line = from; line < to; line++) {
        const words = wordsIn(line);
        found.push([line, words]);
        for (const [, , w] of words) if (!known.has(w)) ask.add(w);
      }
      if (ask.size) {
        const generation = doc.changeGeneration();
        const bad = new Set(await opts.check([...ask]).catch(() => []));
        for (const w of ask) known.set(w, !bad.has(w));
        if (id !== seq || cm.getDoc() !== doc) return;
        if (!doc.isClean(generation)) {
          soon();
          return;
        }
      }
      cm.operation(() => {
        for (const [line, words] of found) draw(line, words);
      });
    }

    function draw(line, words) {
      const caret = cm.hasFocus() ? cm.getCursor() : null;
      // The word being typed isn't finished yet.
      const wrong = words.filter(([a, b, w]) => !known.get(w) && !(caret && caret.line === line && caret.ch === b && a < b));
      const wanted = new Set(wrong.map(([a, b]) => a + ':' + b));
      const length = cm.getLine(line).length;
      for (const mark of cm.findMarks({ line, ch: 0 }, { line, ch: length + 1 })) {
        if (mark.className !== MARK) continue;
        const at = mark.find();
        const key = at && at.from.ch + ':' + at.to.ch;
        if (!at || at.from.line !== line || !wanted.delete(key)) mark.clear();
      }
      for (const [a, b] of wrong) {
        if (wanted.has(a + ':' + b)) cm.markText({ line, ch: a }, { line, ch: b }, { className: MARK });
      }
    }

    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 350);
    };
    cm.on('changes', soon);
    cm.on('viewportChange', soon);
    cm.on('swapDoc', soon);
    cm.on('cursorActivity', soon);
    cm.on('blur', soon);

    return {
      refresh: soon,
      /** Forgets results, after the languages or the user's own words changed. */
      reset(docs) {
        known.clear();
        for (const doc of docs) doc.getAllMarks().forEach((m) => m.className === MARK && m.clear());
        soon();
      },
      /** The misspelled word at a position: { from, to, word } or null. */
      wordAt(pos) {
        const mark = cm.findMarksAt(pos).find((m) => m.className === MARK);
        const at = mark && mark.find();
        return at ? { ...at, word: cm.getRange(at.from, at.to) } : null;
      },
    };
  }

  window.MarviteSpell = { create };
})();
