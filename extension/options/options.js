/* Options page: global/site selectors, custom CSS, frame handling, import/export. */
(function () {
  'use strict';
  const A = window.ACDM;
  const K = A.constants, S = A.settings, I = A.i18n;
  const $ = (s) => document.querySelector(s);
  let settings = null;
  let lang = 'fa';
  const t = (k) => I.t(lang, k);

  const lines = (el) => el.value.split('\n').map((l) => l.trim()).filter(Boolean);

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 1800);
  }

  function invalidSelectors(list) {
    const probe = document.createDocumentFragment();
    return list.filter((s) => { try { probe.querySelector(s); return false; } catch (e) { return true; } });
  }

  function renderSites() {
    const box = $('#sites');
    box.textContent = '';
    const hosts = Object.keys(settings.sites).sort();
    $('#sitesEmpty').hidden = hosts.length > 0;
    hosts.forEach((host) => {
      const site = settings.sites[host];
      const el = document.createElement('div');
      el.className = 'site';
      el.innerHTML =
        '<div class="site-head"><strong></strong><button type="button" class="btn danger rm"></button></div>' +
        '<div><label class="lbl"></label><textarea rows="3" dir="ltr" spellcheck="false" class="prot"></textarea><div class="warn pw" hidden></div></div>' +
        '<div><label class="lbl"></label><textarea rows="3" dir="ltr" spellcheck="false" class="force"></textarea></div>' +
        '<div><label class="lbl"></label><textarea rows="2" dir="ltr" spellcheck="false" class="frames"></textarea></div>' +
        '<div><label class="lbl"></label><p class="muted cssd"></p><textarea rows="5" dir="ltr" spellcheck="false" class="css"></textarea></div>' +
        '<div><button type="button" class="btn primary save"></button></div>';
      el.querySelector('strong').textContent = host;
      el.querySelector('.rm').textContent = t('opts.site.removeSettings');
      const labels = el.querySelectorAll('.lbl');
      labels[0].textContent = t('opts.site.protect');
      labels[1].textContent = t('opts.site.force');
      labels[2].textContent = t('opts.site.frames');
      labels[3].textContent = t('opts.site.css');
      el.querySelector('.cssd').textContent = t('opts.site.css.d');
      el.querySelector('.prot').value = site.protect.join('\n');
      el.querySelector('.force').value = site.force.join('\n');
      el.querySelector('.frames').value = site.excludeFrames.join('\n');
      el.querySelector('.css').value = site.customCss;
      el.querySelector('.save').textContent = t('opts.save');
      el.querySelector('.save').addEventListener('click', async () => {
        const prot = lines(el.querySelector('.prot'));
        const force = lines(el.querySelector('.force'));
        const bad = invalidSelectors(prot.concat(force));
        const warn = el.querySelector('.pw');
        warn.hidden = !bad.length;
        warn.textContent = bad.length ? t('opts.invalid') + ' ' + bad.join(' | ') : '';
        await S.update((d) => {
          const s = S.getSite(d, host);
          s.protect = prot.filter((p) => !bad.includes(p));
          s.force = force.filter((p) => !bad.includes(p));
          s.excludeFrames = lines(el.querySelector('.frames'));
          s.customCss = el.querySelector('.css').value;
        });
        toast(t('opts.saved'));
      });
      el.querySelector('.rm').addEventListener('click', async () => {
        await S.update((d) => { delete d.sites[host]; });
      });
      box.appendChild(el);
    });
  }

  function render() {
    lang = I.resolveLang(settings.global.language);
    I.apply(document, lang);
    $('#frameMode').value = settings.global.frameMode;
    $('#language').value = settings.global.language;
    $('#debug').checked = settings.global.debug;
    $('#skipDark').checked = settings.global.skipDark;
    if (document.activeElement !== $('#globalProtect')) $('#globalProtect').value = settings.global.protect.join('\n');
    renderSites();
  }

  function bind() {
    $('#frameMode').addEventListener('change', (e) => S.update((d) => { d.global.frameMode = e.target.value; }));
    $('#language').addEventListener('change', (e) => S.update((d) => { d.global.language = e.target.value; }));
    $('#skipDark').addEventListener('change', (e) => S.update((d) => { d.global.skipDark = e.target.checked; }));
    $('#debug').addEventListener('change', (e) => S.update((d) => { d.global.debug = e.target.checked; }));
    $('#saveGlobalProtect').addEventListener('click', async () => {
      const list = lines($('#globalProtect'));
      const bad = invalidSelectors(list);
      const warn = $('#globalProtectWarn');
      warn.hidden = !bad.length;
      warn.textContent = bad.length ? t('opts.invalid') + ' ' + bad.join(' | ') : '';
      await S.update((d) => { d.global.protect = list.filter((p) => !bad.includes(p)); });
      toast(t('opts.saved'));
    });
    $('#export').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'universal-dark-mode-settings.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    $('#importFile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (!data || typeof data !== 'object' || !data.global) throw new Error('bad');
        await S.update(() => S.normalize(data));
        toast(t('opts.saved'));
      } catch (err) {
        toast(t('opts.import.bad'));
      }
    });
    $('#reset').addEventListener('click', async () => {
      if (!confirm(t('opts.reset.confirm'))) return;
      await S.update(() => S.normalize({}));
    });
  }

  (async function init() {
    settings = await S.load();
    if (/[?&]welcome=1(&|$)/.test(location.search)) $('#welcome').hidden = false;
    bind();
    render();
    S.subscribe((next) => { settings = next; render(); });
  })();
})();
