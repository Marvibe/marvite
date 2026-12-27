/* Markdown -> HTML rendering for the preview panel. Exposes window.MarviteRender. */
(function () {
  'use strict';

  const escapeHtml = (s) =>
    s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function katexHtml(tex, displayMode) {
    try {
      return katex.renderToString(tex, { displayMode, throwOnError: false, output: 'htmlAndMathml' });
    } catch (e) {
      return `<span class="render-error">${escapeHtml(String(e.message || e))}</span>`;
    }
  }

  // Inline `$...$` and block `$$ ... $$` math, following the usual Pandoc-style rules:
  // an opening `$` must not be followed by whitespace, a closing one must not be preceded
  // by whitespace nor followed by a digit (so "$5 and $10" stays text).
  function mathPlugin(md) {
    md.inline.ruler.after('escape', 'math_inline', (state, silent) => {
      const src = state.src;
      let pos = state.pos;
      if (src[pos] !== '$' || src[pos + 1] === '$') return false;
      const next = src[pos + 1];
      if (!next || /\s/.test(next)) return false;
      let end = pos + 1;
      while ((end = src.indexOf('$', end)) !== -1) {
        let bs = 0;
        for (let i = end - 1; src[i] === '\\'; i--) bs++;
        if (bs % 2 === 0) break;
        end++;
      }
      if (end === -1) return false;
      if (/\s/.test(src[end - 1]) || /\d/.test(src[end + 1] || '')) return false;
      if (!silent) {
        const token = state.push('math_inline', 'math', 0);
        token.content = src.slice(pos + 1, end);
      }
      state.pos = end + 1;
      return true;
    });

    md.block.ruler.after('blockquote', 'math_block', (state, startLine, endLine, silent) => {
      let pos = state.bMarks[startLine] + state.tShift[startLine];
      let max = state.eMarks[startLine];
      if (pos + 2 > max || state.src.slice(pos, pos + 2) !== '$$') return false;
      if (silent) return true;
      let firstLine = state.src.slice(pos + 2, max);
      let content = '';
      let line = startLine;
      let found = false;
      if (firstLine.trim().endsWith('$$') && firstLine.trim().length > 2) {
        content = firstLine.trim().slice(0, -2);
        found = true;
      } else {
        const lines = [firstLine];
        while (++line < endLine) {
          pos = state.bMarks[line] + state.tShift[line];
          max = state.eMarks[line];
          const text = state.src.slice(pos, max);
          if (text.trim().endsWith('$$')) {
            lines.push(text.trim().slice(0, -2));
            found = true;
            break;
          }
          lines.push(state.src.slice(state.bMarks[line], max));
        }
        content = lines.join('\n');
      }
      if (!found) return false;
      state.line = line + 1;
      const token = state.push('math_block', 'math', 0);
      token.block = true;
      token.content = content;
      token.map = [startLine, state.line];
      return true;
    });

    md.renderer.rules.math_inline = (tokens, idx) => katexHtml(tokens[idx].content, false);
    md.renderer.rules.math_block = (tokens, idx) =>
      `<div class="math-block" data-line="${tokens[idx].map[0]}">${katexHtml(tokens[idx].content, true)}</div>\n`;
  }

  const slugify = (s) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s+/g, '-');

  /**
   * The line that closes the YAML front matter of a document, or -1 if it has none. The first line inside has to be
   * a `key:`, so text between two horizontal rules isn't taken for front matter.
   */
  function frontMatterEnd(getLine, lineCount) {
    if (lineCount < 2 || !/^\ufeff?---\s*$/.test(getLine(0))) return -1;
    let first = true;
    for (let i = 1; i < lineCount; i++) {
      const line = getLine(i);
      if (/^(---|\.\.\.)\s*$/.test(line)) return i;
      if (first && !line.startsWith('#')) {
        if (!/^[^\s:][^:]*:(\s|$)/.test(line)) return -1;
        first = false;
      }
    }
    return -1;
  }

  // Front matter is settings for other tools, not text: it stays out of the preview and of exports.
  function frontMatterPlugin(md) {
    md.block.ruler.before('table', 'front_matter', (state, startLine, endLine, silent) => {
      if (startLine !== 0 || state.level || silent) return false;
      const end = frontMatterEnd((i) => state.getLines(i, i + 1, 0, false), endLine);
      if (end < 0) return false;
      state.line = end + 1;
      return true;
    });
  }

  // Stamp blocks (nested ones too, for finer scroll sync) with their source line,
  // list items with theirs so task checkboxes can be toggled, and headings with anchor ids.
  function sourceLinePlugin(md) {
    md.core.ruler.push('source_lines', (state) => {
      const used = new Map();
      state.tokens.forEach((token, i) => {
        if (token.map && token.block && token.nesting >= 0 && token.type !== 'math_block') {
          token.attrSet('data-line', String(token.map[0]));
        }
        if (token.type === 'list_item_open' && token.map) {
          token.attrSet('data-task-line', String(token.map[0]));
        }
        if (token.type === 'heading_open') {
          const inline = state.tokens[i + 1];
          const base = slugify(inline && inline.content ? inline.content : '') || 'section';
          const n = used.get(base) || 0;
          used.set(base, n + 1);
          token.attrSet('id', n ? `${base}-${n}` : base);
        }
      });
    });
  }

  const highlightCache = new Map();
  const md = window.markdownit({
    html: true,
    linkify: true,
    typographer: true,
    highlight(code, lang) {
      if (!lang || !hljs.getLanguage(lang)) return '';
      const key = lang + '\0' + code;
      let out = highlightCache.get(key);
      if (out === undefined) {
        try {
          out = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
        } catch (_) {
          out = '';
        }
        highlightCache.set(key, out);
        if (highlightCache.size > 500) highlightCache.delete(highlightCache.keys().next().value);
      }
      return out;
    },
  })
    .use(window.markdownitTaskLists, { enabled: true, label: true })
    .use(mathPlugin)
    .use(frontMatterPlugin)
    .use(sourceLinePlugin);

  const defaultFence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const lang = token.info.trim().split(/\s+/)[0].toLowerCase();
    const line = token.map ? token.map[0] : 0;
    if (lang === 'mermaid') {
      // The source stays out of the HTML: DOMPurify drops attribute values containing "-->".
      env.mermaid.push(token.content);
      return `<div class="mermaid-block" data-line="${line}" data-mermaid="${env.mermaid.length - 1}"></div>\n`;
    }
    if (lang === 'math' || lang === 'latex' || lang === 'katex' || lang === 'tex') {
      return `<div class="math-block" data-line="${line}">${katexHtml(token.content, true)}</div>\n`;
    }
    return defaultFence(tokens, idx, options, env, self);
  };

  const mermaidConfig = (theme) => ({
    startOnLoad: false,
    securityLevel: 'strict',
    theme,
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--doc-font').trim() || 'sans-serif',
    gantt: { useWidth: 780, barHeight: 22, fontSize: 12 },
  });

  let mermaidTheme = null;
  let mermaidSeq = 0;
  const mermaidCache = new Map();
  let mermaidQueue = Promise.resolve();

  function setTheme(dark) {
    const theme = dark ? 'dark' : 'default';
    if (theme === mermaidTheme) return;
    mermaidTheme = theme;
    mermaidCache.clear();
    mermaid.initialize(mermaidConfig(theme));
  }

  function setSvg(block, html) {
    block.innerHTML = html;
    const el = block.querySelector('svg');
    const width = el && el.viewBox && el.viewBox.baseVal ? el.viewBox.baseVal.width : 0;
    // Wide diagrams scroll sideways instead of shrinking until their labels are unreadable.
    if (width) el.style.minWidth = `${Math.round(width * 0.7)}px`;
  }

  function showStaleMermaid(block, svg) {
    block._svg = svg;
    block.classList.add('stale');
    setSvg(block, svg);
  }

  function fillMermaid(block, svg) {
    block._svg = svg;
    block.classList.remove('stale');
    block.dataset.rendered = '1';
    setSvg(block, svg);
  }

  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

  /**
   * Fills unrendered `.mermaid-block`s under `container`. Diagrams nearest the viewport go first
   * and the event loop gets a turn between diagrams so typing and scrolling stay responsive.
   * `onProgress` runs after each diagram that changed the layout; `isStale` aborts the run.
   */
  async function renderMermaid(container, sources, { viewport, onProgress, isStale } = {}) {
    const blocks = Array.from(container.querySelectorAll('.mermaid-block:not([data-rendered])'));
    const pending = [];
    let filled = false;
    for (const block of blocks) {
      const src = sources[+block.dataset.mermaid];
      const cached = mermaidCache.get(src);
      if (cached) {
        fillMermaid(block, cached);
        filled = true;
      } else if (src !== undefined) {
        pending.push({ block, src });
      }
    }
    if (filled && onProgress) onProgress();
    if (viewport && pending.length > 1) {
      const view = viewport.getBoundingClientRect();
      const mid = view.top + view.height / 2;
      for (const p of pending) p.dist = Math.abs(p.block.getBoundingClientRect().top - mid);
      pending.sort((a, b) => a.dist - b.dist);
    }
    for (const { block, src } of pending) {
      await nextFrame();
      if ((isStale && isStale()) || !block.isConnected || block.dataset.rendered) continue;
      block.classList.add('pending');
      const id = `mmd-${++mermaidSeq}`;
      try {
        // mermaid.render shares global state, so overlapping runs must not interleave.
        const job = mermaidQueue.then(() => mermaid.render(id, src));
        mermaidQueue = job.catch(() => {});
        const { svg } = await job;
        mermaidCache.set(src, svg);
        if (mermaidCache.size > 200) mermaidCache.delete(mermaidCache.keys().next().value);
        if (block.isConnected) fillMermaid(block, svg);
      } catch (e) {
        const error = `<pre class="render-error">Mermaid: ${escapeHtml(String(e.message || e))}</pre>`;
        setSvg(block, block._svg ? error + block._svg : error);
        block.dataset.rendered = '1';
        document.querySelectorAll(`#d${id}, #${id}`).forEach((n) => n.remove());
      }
      block.classList.remove('pending');
      if (onProgress && block.isConnected) onProgress();
    }
  }

  /** Draws every diagram in `root` with light colors, whatever the app's theme is. */
  async function drawMermaid(root, sources) {
    for (const block of root.querySelectorAll('.mermaid-block')) {
      const id = `mmd-${++mermaidSeq}`;
      const job = mermaidQueue.then(async () => {
        mermaid.initialize(mermaidConfig('default'));
        try {
          return await mermaid.render(id, sources[+block.dataset.mermaid]);
        } finally {
          mermaid.initialize(mermaidConfig(mermaidTheme));
        }
      });
      mermaidQueue = job.catch(() => {});
      try {
        setSvg(block, (await job).svg);
      } catch (e) {
        block.innerHTML = `<pre class="render-error">Mermaid: ${escapeHtml(String(e.message || e))}</pre>`;
        document.querySelectorAll(`#d${id}, #${id}`).forEach((n) => n.remove());
      }
    }
  }

  /** Returns sanitized HTML plus the Mermaid sources referenced by `data-mermaid` indexes. */
  function toHtml(source) {
    const env = { mermaid: [] };
    const html = DOMPurify.sanitize(md.render(source, env), { FORBID_TAGS: ['style'] });
    return { html, mermaid: env.mermaid };
  }

  window.MarviteRender = { toHtml, frontMatterEnd, renderMermaid, drawMermaid, showStaleMermaid, setTheme, escapeHtml };
})();
