/*
 * Turns a markdown document into one HTML file that needs nothing else: styles, math fonts, diagrams
 * and the images next to the document are all inside it. Exposes window.MarviteExport.
 */
(function () {
  'use strict';

  const R = window.MarviteRender;
  const isExternal = (url) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url);
  const MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif',
    bmp: 'image/bmp', ico: 'image/x-icon', apng: 'image/apng', jxl: 'image/jxl', tif: 'image/tiff', tiff: 'image/tiff',
    mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', opus: 'audio/ogg',
  };

  const PAGE = `
html { background: var(--bg); }
body { margin: 0; -webkit-text-size-adjust: 100%; }
* { box-sizing: border-box; }
.markdown-body { padding: 32px 24px 64px; }
.markdown-body .task-list-item-checkbox { cursor: default; }
@media print {
  .markdown-body { max-width: none; padding: 0; font-size: 11pt; line-height: 1.55; }
  /* WebKit ignores "break-after: avoid"; the empty space makes a heading move on with the text below it. */
  .markdown-body :is(h1, h2, h3, h4, h5, h6) { break-after: avoid; break-inside: avoid; }
  .markdown-body :is(h1, h2, h3, h4, h5, h6)::after { content: ''; display: block; height: 5em; margin-bottom: -5em; }
  .markdown-body .keep-together { break-inside: avoid; }
  .markdown-body p, .markdown-body li { orphans: 3; widows: 3; }
  .markdown-body pre { white-space: pre-wrap; overflow-wrap: anywhere; overflow: visible; }
  .markdown-body table { display: table; width: auto; overflow: visible; }
  .markdown-body thead { display: table-header-group; }
  .markdown-body tr, .markdown-body img, .markdown-body .mermaid-block, .markdown-body .math-block { break-inside: avoid; }
  .markdown-body .mermaid-block, .markdown-body .math-block { overflow: visible; }
  .markdown-body .mermaid-block svg { min-width: 0 !important; max-height: 235mm; }
  .markdown-body img { max-height: 235mm; }
}`;

  async function dataUrl(bytes, type) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([bytes], { type }));
    });
  }

  async function appFile(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    return res;
  }

  /** The preview's own rules for documents, with the light theme's colors. */
  function documentCss() {
    const sheet = Array.from(document.styleSheets).find((s) => /\/styles\.css$/.test(s.href || ''));
    const rules = Array.from(sheet.cssRules).filter(
      (r) => r.selectorText && (r.selectorText === ':root' || /\.markdown-body|\.render-error/.test(r.selectorText)) && !/data-rendered|\.pending|\.stale/.test(r.selectorText)
    );
    return rules.map((r) => r.cssText).join('\n');
  }

  let mathCss = null;
  async function katexCss() {
    if (mathCss) return mathCss;
    let css = await (await appFile('vendor/katex/katex.min.css')).text();
    const names = new Set([...css.matchAll(/url\((fonts\/[\w-]+\.woff2)\)/g)].map((m) => m[1]));
    const fonts = new Map();
    await Promise.all(
      [...names].map(async (name) => fonts.set(name, await dataUrl(await (await appFile(`vendor/katex/${name}`)).arrayBuffer(), 'font/woff2')))
    );
    css = css.replace(/src:url\((fonts\/[\w-]+\.woff2)\)[^;}]*/g, (_, name) => `src:url(${fonts.get(name)}) format("woff2")`);
    return (mathCss = css);
  }

  /**
   * opts.title        used when the document has no heading
   * opts.path(link)   → the file a relative link in the document means
   * opts.read(path)   → promise of that file's bytes
   * Resolves with { html, missing, web }: links to files that couldn't be read, and to ones left on the web.
   */
  async function markdown(text, opts) {
    const out = R.toHtml(text);
    const body = document.createElement('article');
    body.className = 'markdown-body';
    // A template keeps the images from loading from the wrong place.
    const page = document.createElement('template');
    page.innerHTML = out.html;
    const root = page.content;

    const missing = new Set();
    const web = new Set();
    const files = new Map();
    const embed = (link) => {
      if (/^(https?:)?\/\//i.test(link)) web.add(link);
      if (!link || isExternal(link)) return link;
      const path = opts.path(link);
      if (!files.has(path)) {
        const type = MIME[path.split('.').pop().toLowerCase()] || 'application/octet-stream';
        files.set(path, Promise.resolve(opts.read(path)).then((bytes) => dataUrl(bytes, type)));
      }
      return files.get(path).catch(() => {
        missing.add(link);
        return link;
      });
    };
    const jobs = [];
    for (const el of root.querySelectorAll('img, source, video, audio, track')) {
      for (const name of ['src', 'poster']) {
        const link = el.getAttribute(name);
        if (link) jobs.push(Promise.resolve(embed(link)).then((url) => el.setAttribute(name, url)));
      }
      const set = el.getAttribute('srcset');
      if (set) {
        const parts = [...set.matchAll(/(\S+?)(\s+[\d.]+[wx])?\s*(?:,\s|,?$)/g)];
        jobs.push(Promise.all(parts.map(async (p) => (await embed(p[1])) + (p[2] || ''))).then((all) => el.setAttribute('srcset', all.join(', '))));
      }
    }
    await Promise.all(jobs);
    await R.drawMermaid(root, out.mermaid);

    root.querySelectorAll('input').forEach((box) => box.setAttribute('disabled', ''));
    for (const name of ['data-line', 'data-task-line', 'data-mermaid']) root.querySelectorAll(`[${name}]`).forEach((el) => el.removeAttribute(name));

    // A heading belongs on the same page as the picture under it.
    for (const el of Array.from(root.children)) {
      if (!el.matches('.mermaid-block, .math-block') && !(el.matches('p') && el.querySelector('img') && !el.textContent.trim())) continue;
      const group = document.createElement('div');
      group.className = 'keep-together';
      while (el.previousElementSibling && /^H[1-6]$/.test(el.previousElementSibling.tagName)) group.prepend(el.previousElementSibling);
      if (!group.firstChild) continue;
      el.replaceWith(group);
      group.append(el);
    }

    const heading = root.querySelector('h1, h2');
    const css = [documentCss()];
    if (root.querySelector('.hljs, [class^="hljs-"]')) css.push(await (await appFile('vendor/hljs/github.min.css')).text());
    if (root.querySelector('.katex')) css.push(await katexCss());
    css.push(PAGE);
    const title = (heading && heading.textContent.trim()) || opts.title;
    body.appendChild(root);
    const html = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta name="generator" content="Marvite">',
      `<title>${R.escapeHtml(title)}</title>`,
      `<style>\n${css.join('\n')}\n</style>`,
      '</head>',
      '<body>',
      body.outerHTML,
      '</body>',
      '</html>',
      '',
    ].join('\n');
    return { html, missing: [...missing], web: [...web] };
  }

  window.MarviteExport = { markdown };
})();
