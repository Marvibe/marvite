/* The About window: version, license, and the licenses of the software Marvite includes. Exposes window.MarviteAbout. */
(function () {
  'use strict';

  const TEXTS = {
    // Both files are part of the app; see scripts/update-notices.py for the second one.
    license: async (info) => info.license,
    notices: async () => (await fetch('notices.txt')).text(),
  };

  /** opts.load() → promise of { version, copyright, license } */
  function create(dialog, opts) {
    dialog.innerHTML = `
      <h2>Marvite</h2>
      <p class="muted" data-id="version"></p>
      <p data-id="copyright"></p>
      <p>Marvite is free software. You may use, study, share and change it under the terms of the GNU General Public
        License, version 3 or later. It comes without any warranty.</p>
      <div class="about-tabs">
        <button type="button" data-text="license">License</button>
        <button type="button" data-text="notices">Included software</button>
        <span class="spacer"></span>
        <button type="button" class="primary" data-id="close">Close</button>
      </div>
      <pre class="about-text hidden" tabindex="0"></pre>`;
    const part = (id) => dialog.querySelector(`[data-id="${id}"]`);
    const pre = dialog.querySelector('pre');
    const buttons = Array.from(dialog.querySelectorAll('[data-text]'));
    let info = null;
    let shown = null;

    async function show(name) {
      shown = name === shown ? null : name;
      const wanted = shown;
      buttons.forEach((b) => b.classList.toggle('on', b.dataset.text === wanted));
      pre.classList.toggle('hidden', !wanted);
      if (!wanted) return;
      pre.textContent = 'Loading…';
      const text = await TEXTS[wanted](info).catch((e) => String(e));
      if (shown !== wanted) return;
      pre.textContent = text;
      pre.scrollTop = 0;
    }
    buttons.forEach((b) => b.addEventListener('click', () => show(b.dataset.text)));
    part('close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (e) => {
      // Only the backdrop: everything inside has its own element or the dialog's padding.
      const r = dialog.getBoundingClientRect();
      if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
    });
    dialog.addEventListener('close', () => {
      shown = null;
      pre.textContent = '';
    });

    async function open() {
      info = info || (await opts.load());
      part('version').textContent = `Version ${info.version}`;
      part('copyright').textContent = info.copyright;
      shown = null;
      pre.classList.add('hidden');
      buttons.forEach((b) => b.classList.remove('on'));
      dialog.showModal();
      part('close').focus();
    }
    return { open };
  }

  window.MarviteAbout = { create };
})();
