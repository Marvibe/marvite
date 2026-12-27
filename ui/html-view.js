/*
 * Rendered preview of HTML files, with scripts off. Exposes window.MarviteHtml.
 *
 * The page lives in a sandboxed frame without "allow-scripts", so nothing in it can run. WebKit
 * then doesn't run our own listeners inside the frame either, so links are turned into fragment
 * links and the frame's address is watched for them.
 */
(function () {
  'use strict';

  const LINK = '#marvite-link-';
  const NO_LINK = '#marvite-none';
  const SCRIPT_TYPE = /^(|module|text\/(java|ecma|j)script|application\/(x-)?(java|ecma)script)$/i;
  const isExternal = (url) => /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(url);

  /**
   * opts.resolve(relative) → a URL the app can load, for files next to the page
   * opts.read(relative)    → promise of a neighbouring text file's content
   * opts.onLink(href)      → a link in the page was clicked
   * opts.keepLinks         leaves the page's links as they are
   */
  function create(host, opts) {
    host.innerHTML = '<div class="hv-notice hidden" role="note"></div><iframe class="hv-frame" sandbox="allow-same-origin" title="HTML preview"></iframe>';
    const notice = host.querySelector('.hv-notice');
    const frame = host.querySelector('.hv-frame');
    let links = [];
    let seq = 0;
    let shown = null;
    let timer = null;

    function hasScripts(doc) {
      if (Array.from(doc.querySelectorAll('script')).some((s) => SCRIPT_TYPE.test(s.type.trim()))) return true;
      for (const el of doc.querySelectorAll('*')) {
        for (const a of el.attributes) {
          if (/^on/i.test(a.name)) return true;
          if (/^(href|src|action|formaction|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value)) return true;
        }
      }
      return false;
    }

    // Points url(...) and @import in a stylesheet at files next to that stylesheet.
    async function localCss(css, dir, depth = 0) {
      css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, q, url) =>
        isExternal(url) || url.startsWith('#') ? all : `url("${opts.resolve(dir + url)}")`
      );
      const imports = [...css.matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1\s*\)?([^;]*);/gi)];
      for (const [all, , url, media] of imports) {
        if (isExternal(url) || depth > 4) continue;
        const inner = await sheet(dir + url, depth + 1);
        if (inner !== null) css = css.replace(all, () => (media.trim() ? `@media ${media} {${inner}}` : inner));
      }
      return css;
    }

    async function sheet(rel, depth = 0) {
      try {
        const path = rel.split(/[?#]/)[0];
        return await localCss(await opts.read(path), path.slice(0, path.lastIndexOf('/') + 1), depth);
      } catch (_) {
        return null;
      }
    }

    async function build(text) {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const scripts = hasScripts(doc);
      doc.querySelectorAll('script, base, meta[http-equiv]').forEach((n) => n.remove());
      for (const el of doc.querySelectorAll('[src], [poster], [data]')) {
        for (const name of ['src', 'poster', 'data']) {
          const v = el.getAttribute(name);
          if (v && !isExternal(v)) el.setAttribute(name, opts.resolve(v));
        }
      }
      for (const el of doc.querySelectorAll('[srcset]')) {
        el.setAttribute('srcset', el.getAttribute('srcset').replace(/(^|,\s*)([^\s,]+)/g, (all, sep, url) => sep + (isExternal(url) ? url : opts.resolve(url))));
      }
      for (const el of doc.querySelectorAll('[style*="url("]')) el.setAttribute('style', await localCss(el.getAttribute('style'), ''));
      for (const el of doc.querySelectorAll('style')) el.textContent = await localCss(el.textContent, '');
      for (const el of doc.querySelectorAll('link[href]')) {
        const href = el.getAttribute('href');
        if (!/\bstylesheet\b/i.test(el.rel) || isExternal(href)) continue;
        const css = await sheet(href);
        if (css === null) {
          el.setAttribute('href', opts.resolve(href));
          continue;
        }
        const style = doc.createElement('style');
        style.textContent = css;
        if (el.media) style.media = el.media;
        el.replaceWith(style);
      }
      const found = [];
      for (const el of opts.keepLinks ? [] : doc.querySelectorAll('a, area')) {
        const href = el.getAttribute('href') ?? el.getAttribute('xlink:href');
        el.removeAttribute('xlink:href');
        el.removeAttribute('target');
        if (href === null) continue;
        // Anchors within the page work by themselves.
        if (href.startsWith('#')) el.setAttribute('href', 'about:srcdoc' + href);
        else {
          el.setAttribute('href', 'about:srcdoc' + LINK + found.length);
          el.setAttribute('title', el.getAttribute('title') || href);
          found.push(href);
        }
      }
      const type = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}${doc.doctype.publicId ? ` PUBLIC "${doc.doctype.publicId}" "${doc.doctype.systemId}"` : ''}>` : '';
      return { html: type + doc.documentElement.outerHTML, scripts, found };
    }

    function watchLinks() {
      const win = frame.contentWindow;
      let hash = '';
      try {
        hash = win.location.hash;
      } catch (_) {}
      if (!hash.startsWith(LINK)) return;
      const href = links[+hash.slice(LINK.length)];
      // Clear it so the same link can be clicked again; no element has this id, so nothing scrolls.
      win.location.hash = NO_LINK;
      if (href && !/^\s*javascript:/i.test(href)) opts.onLink(href);
    }

    /** Shows `text`; keeps the scroll position while the same `key` (file) is edited. */
    async function update(text, key) {
      const run = ++seq;
      const built = await build(text);
      if (run !== seq) return;
      const keep = shown === key && frame.contentWindow ? [frame.contentWindow.scrollX, frame.contentWindow.scrollY] : null;
      shown = key;
      links = built.found;
      notice.textContent = 'Scripts are off in this preview, so parts of this page may look or work differently in a browser.';
      notice.classList.toggle('hidden', !built.scripts);
      await new Promise((resolve) => {
        frame.onload = resolve;
        frame.srcdoc = built.html;
        setTimeout(resolve, 3000);
      });
      if (run === seq && keep) frame.contentWindow.scrollTo(keep[0], keep[1]);
      if (!timer) timer = setInterval(watchLinks, 120);
    }

    function clear() {
      seq++;
      shown = null;
      links = [];
      clearInterval(timer);
      timer = null;
      frame.srcdoc = '';
    }

    return { update, clear, build };
  }

  window.MarviteHtml = { create };
})();
