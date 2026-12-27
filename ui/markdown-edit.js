/* Formatting commands and the table editor for markdown source. Exposes window.MarviteMarkdown. */
(function () {
  'use strict';

  const Pos = CodeMirror.Pos;

  // ---------- formatting ----------
  const LINE_PREFIX = /^\s*(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/;

  /** How many `ch` characters end `before` and start `after`, counting only as many as both have. */
  function runAround(before, after, ch) {
    let n = 0;
    while (before[before.length - 1 - n] === ch && after[n] === ch) n++;
    return n;
  }
  // "***x***" is bold and italic, so a run of asterisks says which of the two are on.
  const isOn = (run, mark) => (mark === '**' ? run >= 2 : run % 2 === 1);

  /** Adds or removes `mark` around one piece of a line; returns the piece's new [from, to]. */
  function toggleOn(cm, line, from, to, mark) {
    const text = cm.getLine(line);
    const inner = text.slice(from, to);
    const n = mark.length;
    if (isOn(runAround(text.slice(0, from), text.slice(to), mark[0]), mark)) {
      cm.replaceRange('', Pos(line, to), Pos(line, to + n), '+format');
      cm.replaceRange('', Pos(line, from - n), Pos(line, from), '+format');
      return [from - n, to - n];
    }
    const lead = inner.length - inner.replace(new RegExp(`^\\${mark[0]}+`), '').length;
    const trail = inner.length - inner.replace(new RegExp(`\\${mark[0]}+$`), '').length;
    if (inner.length > 2 * n && isOn(Math.min(lead, trail), mark)) {
      cm.replaceRange(inner.slice(n, -n), Pos(line, from), Pos(line, to), '+format');
      return [from, to - 2 * n];
    }
    cm.replaceRange(mark + inner + mark, Pos(line, from), Pos(line, to), '+format');
    return [from + n, to + n];
  }

  function toggleMark(cm, mark) {
    const from = cm.getCursor('from');
    const to = cm.getCursor('to');
    cm.operation(() => {
      if (!cm.somethingSelected()) {
        const word = cm.findWordAt(from);
        const text = cm.getRange(word.anchor, word.head);
        if (!/[\p{L}\p{N}]/u.test(text) || word.head.ch === from.ch) {
          // Nothing to mark: type between the marks, or drop an empty pair.
          const [a] = toggleOn(cm, from.line, from.ch, from.ch, mark);
          cm.setCursor(Pos(from.line, a));
          return;
        }
        const [a] = toggleOn(cm, from.line, word.anchor.ch, word.head.ch, mark);
        cm.setCursor(Pos(from.line, a + from.ch - word.anchor.ch));
        return;
      }
      let start = from;
      let end = to;
      for (let line = from.line; line <= to.line; line++) {
        const text = cm.getLine(line);
        let a = line === from.line ? from.ch : 0;
        let b = line === to.line ? to.ch : text.length;
        if (from.line !== to.line) a = Math.max(a, text.match(LINE_PREFIX)[0].length);
        // Marks next to a space don't work in markdown.
        while (a < b && /\s/.test(text[a])) a++;
        while (b > a && /\s/.test(text[b - 1])) b--;
        if (a >= b) continue;
        const [x, y] = toggleOn(cm, line, a, b, mark);
        if (line === from.line) start = Pos(line, x);
        if (line === to.line) end = Pos(line, y);
      }
      cm.setSelection(start, end);
    });
  }

  function toggleCode(cm) {
    const from = cm.getCursor('from');
    const to = cm.getCursor('to');
    if (from.line === to.line) {
      toggleMark(cm, '`');
      return;
    }
    const last = to.ch === 0 ? to.line - 1 : to.line;
    const text = cm.getRange(Pos(from.line, 0), Pos(last));
    const longest = Math.max(2, ...(text.match(/`{3,}/g) || []).map((x) => x.length));
    const fence = '`'.repeat(longest + 1);
    cm.replaceRange(`${fence}\n${text}\n${fence}`, Pos(from.line, 0), Pos(last), '+format');
    cm.setCursor(Pos(from.line));
  }

  /** Makes the selected lines headings of a level, or plain again if they are that already. */
  function setHeading(cm, level) {
    const from = cm.getCursor('from').line;
    const to = cm.getCursor('to').line;
    cm.operation(() => {
      for (let line = from; line <= to; line++) {
        const text = cm.getLine(line);
        if (!text.trim() && from !== to) continue;
        const old = text.match(/^ {0,3}(#{1,6})(?:\s+|$)/);
        const next = !level || (old && old[1].length === level) ? '' : '#'.repeat(level) + ' ';
        cm.replaceRange(next, Pos(line, 0), Pos(line, old ? old[0].length : 0), '+format');
      }
    });
  }

  function insertLink(cm) {
    const sel = cm.getSelection();
    const from = cm.getCursor('from');
    const isUrl = /^(https?:\/\/|mailto:|www\.)\S+$/i.test(sel);
    cm.replaceSelection(isUrl ? `[](${sel})` : `[${sel}]()`, null, '+format');
    if (sel.includes('\n')) return;
    cm.setCursor(Pos(from.line, from.ch + (isUrl || !sel ? 1 : sel.length + 3)));
  }

  // ---------- tables ----------
  const DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const QUOTE = /^\s*(?:>\s*)*/;

  /** Cells of a table row, and where each starts in the row's text. */
  function splitRow(row) {
    const cells = [];
    const starts = [];
    let at = row.length - row.trimStart().length;
    if (row[at] === '|') at++;
    const end = row.trimEnd().length;
    let cell = '';
    starts.push(at);
    for (let i = at; i < end; i++) {
      if (row[i] === '\\' && i + 1 < end) {
        cell += row[i] + row[i + 1];
        i++;
      } else if (row[i] === '|') {
        cells.push(cell.trim());
        cell = '';
        if (i + 1 < end) starts.push(i + 1);
        else return { cells, starts };
      } else cell += row[i];
    }
    cells.push(cell.trim());
    return { cells, starts };
  }

  const inCode = (cm, line) => {
    const state = cm.getStateAfter(line, true);
    const md = state && (state.base || state);
    return !!(md && md.fencedEndRE);
  };

  /** The table around `line`: { start, end, prefix, align, rows, row, col }, or null. Row 0 is the header. */
  function tableAt(cm, pos) {
    const doc = cm.getDoc();
    const has = (n) => n >= 0 && n <= doc.lastLine() && doc.getLine(n).includes('|');
    if (!has(pos.line)) return null;
    let top = pos.line;
    let end = pos.line;
    while (has(top - 1)) top--;
    while (has(end + 1)) end++;
    const body = (n) => doc.getLine(n).replace(QUOTE, '');
    let delim = -1;
    for (let n = top + 1; n <= end && delim < 0; n++) {
      if (DELIMITER.test(body(n)) && splitRow(body(n)).cells.length === splitRow(body(n - 1)).cells.length) delim = n;
    }
    const start = delim - 1;
    if (delim < 0 || pos.line < start || inCode(cm, start)) return null;
    const prefix = doc.getLine(start).match(QUOTE)[0];
    const align = splitRow(body(delim)).cells.map((c) => (c.startsWith(':') ? (c.endsWith(':') && c.length > 1 ? 'center' : 'left') : c.endsWith(':') ? 'right' : ''));
    const rows = [];
    for (let n = start; n <= end; n++) {
      if (n === delim) continue;
      const { cells } = splitRow(body(n));
      rows.push(align.map((_, i) => cells[i] ?? ''));
    }
    const text = doc.getLine(pos.line);
    const ch = pos.ch - text.match(QUOTE)[0].length;
    const { starts } = splitRow(body(pos.line));
    const col = Math.max(0, Math.min(align.length - 1, starts.filter((s) => s <= ch).length - 1));
    // The line of dashes counts as part of the header.
    const row = pos.line <= delim ? 0 : pos.line - delim;
    return { start, end, prefix, align, rows, row, col, onDelimiter: pos.line === delim };
  }

  // Wide characters, as in Chinese or emoji, take two columns in a monospaced font.
  const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u;
  const width = (text) => Array.from(text).reduce((n, c) => n + (WIDE.test(c) ? 2 : /[\p{Mn}\u200d\ufe0f]/u.test(c) ? 0 : 1), 0);

  function tableLines({ prefix, align, rows }) {
    const widths = align.map((_, i) => Math.max(3, ...rows.map((r) => width(r[i]))));
    const pad = (text, i) => {
      const gap = widths[i] - width(text);
      if (align[i] === 'right') return ' '.repeat(gap) + text;
      if (align[i] === 'center') return ' '.repeat(gap >> 1) + text + ' '.repeat(gap - (gap >> 1));
      return text + ' '.repeat(gap);
    };
    const line = (cells) => `${prefix}| ${cells.join(' | ')} |`;
    const dashes = align.map((a, i) => {
      const n = widths[i];
      return a === 'center' ? `:${'-'.repeat(n - 2)}:` : a === 'right' ? `${'-'.repeat(n - 1)}:` : a === 'left' ? `:${'-'.repeat(n - 1)}` : '-'.repeat(n);
    });
    const out = rows.map((r) => line(r.map(pad)));
    out.splice(1, 0, line(dashes));
    return out;
  }

  /** Writes a table back and selects the text of the cell at table.row, table.col. */
  function writeTable(cm, table, origin = 'table') {
    const lines = tableLines(table);
    const old = cm.getRange(Pos(table.start, 0), Pos(table.end));
    const next = lines.join('\n');
    cm.operation(() => {
      if (old !== next) cm.replaceRange(next, Pos(table.start, 0), Pos(table.end), origin);
      const line = table.start + table.row + (table.row ? 1 : 0);
      const row = lines[line - table.start].slice(table.prefix.length);
      const cell = table.rows[table.row][table.col];
      const from = table.prefix.length + row.indexOf(cell, splitRow(row).starts[table.col]);
      const at = cell ? from : table.prefix.length + splitRow(row).starts[table.col] + 1;
      cm.setSelection(Pos(line, at), Pos(line, at + cell.length));
    });
  }

  const move = (list, from, to) => list.splice(to, 0, ...list.splice(from, 1));
  // Each changes the table in place; `can` says when it makes sense.
  const TABLE_COMMANDS = {
    rowAbove: { label: 'Insert row above', can: (t) => t.row > 0, run: (t) => t.rows.splice(t.row, 0, t.align.map(() => '')) },
    rowBelow: { label: 'Insert row below', run: (t) => t.rows.splice(++t.row, 0, t.align.map(() => '')) },
    rowUp: { label: 'Move row up', can: (t) => t.row > 1, run: (t) => move(t.rows, t.row, --t.row) },
    rowDown: { label: 'Move row down', can: (t) => t.row > 0 && t.row < t.rows.length - 1, run: (t) => move(t.rows, t.row, ++t.row) },
    deleteRow: {
      label: 'Delete row',
      can: (t) => t.row > 0,
      run: (t) => {
        t.rows.splice(t.row, 1);
        t.row = Math.min(t.row, t.rows.length - 1);
      },
    },
    colLeft: { label: 'Insert column left', run: (t) => insertColumn(t, t.col) },
    colRight: { label: 'Insert column right', run: (t) => insertColumn(t, ++t.col) },
    colToLeft: { label: 'Move column left', can: (t) => t.col > 0, run: (t) => moveColumn(t, t.col - 1) },
    colToRight: { label: 'Move column right', can: (t) => t.col < t.align.length - 1, run: (t) => moveColumn(t, t.col + 1) },
    deleteCol: {
      label: 'Delete column',
      can: (t) => t.align.length > 1,
      run: (t) => {
        [t.align, ...t.rows].forEach((r) => r.splice(t.col, 1));
        t.col = Math.min(t.col, t.align.length - 1);
      },
    },
    alignLeft: { label: 'Align column left', on: (t) => t.align[t.col] === 'left', run: (t) => setAlign(t, 'left') },
    alignCenter: { label: 'Align column center', on: (t) => t.align[t.col] === 'center', run: (t) => setAlign(t, 'center') },
    alignRight: { label: 'Align column right', on: (t) => t.align[t.col] === 'right', run: (t) => setAlign(t, 'right') },
    tidy: { label: 'Tidy table', run: () => {} },
  };
  const TABLE_GROUPS = [
    ['rowAbove', 'rowBelow', 'rowUp', 'rowDown', 'deleteRow'],
    ['colLeft', 'colRight', 'colToLeft', 'colToRight', 'deleteCol'],
    ['alignLeft', 'alignCenter', 'alignRight'],
    ['tidy'],
  ];
  function insertColumn(t, at) {
    t.align.splice(at, 0, '');
    t.rows.forEach((r) => r.splice(at, 0, ''));
  }
  function moveColumn(t, to) {
    [t.align, ...t.rows].forEach((r) => move(r, t.col, to));
    t.col = to;
  }
  // Choosing the alignment a column has takes it off again.
  const setAlign = (t, a) => (t.align[t.col] = t.align[t.col] === a ? '' : a);

  function runTable(cm, name) {
    const table = tableAt(cm, cm.getCursor());
    const command = TABLE_COMMANDS[name];
    if (!table || (command.can && !command.can(table))) return false;
    command.run(table);
    writeTable(cm, table);
    return true;
  }

  function insertTable(cm, columns, rows) {
    const pos = cm.getCursor('to');
    const blank = !cm.getLine(pos.line).trim();
    const above = pos.line > 0 && !blank ? true : pos.line > 0 && !!cm.getLine(pos.line - 1).trim();
    const below = pos.line < cm.lastLine() && !!cm.getLine(pos.line + 1).trim();
    const names = Array.from({ length: columns }, (_, i) => `Column ${i + 1}`);
    const table = { prefix: '', align: names.map(() => ''), rows: [names, ...Array.from({ length: rows }, () => names.map(() => ''))], row: 0, col: 0 };
    const lines = tableLines(table);
    const lead = blank ? (above ? '\n' : '') : '\n\n';
    cm.operation(() => {
      cm.replaceRange(lead + lines.join('\n') + (below ? '\n' : pos.line === cm.lastLine() ? '\n' : ''), Pos(pos.line), Pos(pos.line), 'table');
      const first = pos.line + lead.length;
      cm.setSelection(Pos(first, 2), Pos(first, 2 + names[0].length));
    });
  }

  /** The table the caret is in, for the keys below: none with several cursors or a selection across lines. */
  function editedTable(cm) {
    const sels = cm.listSelections();
    if (sels.length > 1 || sels[0].anchor.line !== sels[0].head.line) return null;
    return tableAt(cm, cm.getCursor());
  }

  /** Tab in a table: on to the next cell, with a new row after the last one. */
  function nextCell(cm, step) {
    const t = editedTable(cm);
    if (!t) return false;
    const n = t.align.length;
    let i = t.row * n + t.col + step;
    if (t.onDelimiter && step > 0) i = n;
    if (i < 0) i = 0;
    if (i >= t.rows.length * n) t.rows.push(t.align.map(() => ''));
    t.row = Math.floor(i / n);
    t.col = i % n;
    writeTable(cm, t);
    return true;
  }

  /** Enter in a table: on to the next row. In an empty last row it leaves the table. */
  function nextRow(cm) {
    const t = editedTable(cm);
    if (!t || cm.getCursor('from').ch <= t.prefix.length) return false;
    if (t.row > 0 && t.row === t.rows.length - 1 && t.rows[t.row].every((c) => !c)) {
      cm.operation(() => {
        cm.replaceRange(t.prefix.trimEnd(), Pos(t.end, 0), Pos(t.end), 'table');
        cm.replaceRange('\n', Pos(t.end), Pos(t.end), 'table');
        cm.setCursor(Pos(t.end + 1, 0));
      });
      return true;
    }
    t.row++;
    t.col = 0;
    if (t.row === t.rows.length) t.rows.push(t.align.map(() => ''));
    writeTable(cm, t);
    return true;
  }

  window.MarviteMarkdown = { toggleMark, toggleCode, setHeading, insertLink, insertTable, tableAt, runTable, nextCell, nextRow, TABLE_COMMANDS, TABLE_GROUPS };
})();
