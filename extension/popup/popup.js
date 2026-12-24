/* Popup controller. Reads/writes settings through ACDM.settings; the content scripts react to storage changes live. */
(function () {
  'use strict';
  const A = window.ACDM;
  const K = A.constants, S = A.settings, P = A.palette, I = A.i18n, M = K.MSG;
  const $ = (sel) => document.querySelector(sel);

  const state = { hasAll: true, hasOrigin: true, accessDenied: false, native: false, settings: null, tab: null, host: '', webTab: false, scope: 'global', lang: 'fa', stats: null, localUntil: 0 };

  // ───────── helpers ─────────
  const t = (key, vars) => I.t(state.lang, key, vars);
  const num = (n) => Number(n).toLocaleString(state.lang === 'fa' ? 'fa-IR' : 'en-US');

  async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  }
  function hostOf(url) {
    try {
      const u = new URL(url);
      return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase() : '';
    } catch (e) {
      return '';
    }
  }

  /** Values currently shown in the appearance controls (global, or the site's effective values). */
  function view() {
    const s = state.settings;
    if (state.scope === 'site' && state.host) return S.resolve(s, state.host);
    const g = s.global;
    return { theme: g.theme, intensity: g.intensity, accent: g.accent, customColor: g.customColor, preserveContent: g.preserveContent, adaptiveIcons: g.adaptiveIcons };
  }

  // ───────── writes ─────────
  function setAppearance(key, value, debounce) {
    // optimistic local update so the UI (and palette preview) follows the finger immediately
    const s = state.settings;
    if (state.scope === 'site') {
      const site = (s.sites[state.host] = s.sites[state.host] || S.defaultSite());
      site.overrides = Object.assign({}, site.overrides || {}, { [key]: value });
    } else {
      s.global[key] = value;
    }
    state.localUntil = Date.now() + 500;
    render();
    const commit = () => S.update((d) => {
      if (state.scope === 'site') {
        const site = S.getSite(d, state.host);
        site.overrides = Object.assign({}, site.overrides || {}, { [key]: value });
      } else {
        d.global[key] = value;
      }
    });
    if (debounce) {
      clearTimeout(setAppearance.timer);
      setAppearance.timer = setTimeout(commit, 90);
    } else commit();
  }

  const setGlobal = (key, value) => S.update((d) => { d.global[key] = value; });
  const setMode = (mode) => S.update((d) => { S.getSite(d, state.host).mode = mode; });

  // ───────── rendering ─────────
  function applyTokens(v) {
    const tokens = P.build({ theme: v.theme, intensity: v.intensity, accent: v.accent, customColor: v.customColor });
    const root = document.documentElement.style;
    Object.keys(tokens).forEach((k) => root.setProperty('--acdm-' + k, tokens[k]));
  }

  function buildThemeCards() {
    const box = $('#themes');
    box.textContent = '';
    K.THEME_ORDER.forEach((id) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'theme' + (id === 'custom' ? ' wide' : '');
      b.dataset.theme = id;
      b.setAttribute('role', 'radio');
      b.innerHTML = '<span class="mini"><i class="bar"></i><i class="pod"></i><i class="chat"></i></span><span class="name"></span><span class="desc"></span>';
      b.addEventListener('click', () => setAppearance('theme', id));
      box.appendChild(b);
    });
    // colour picker for the custom theme (any colour can become the theme colour)
    const wrap = document.createElement('label');
    wrap.className = 'custom-color';
    wrap.innerHTML = '<span data-i18n="accent.custom"></span><input type="color" id="customColor">';
    box.parentElement.appendChild(wrap);
    wrap.querySelector('input').addEventListener('input', (e) => {
      const value = e.target.value; // read first: render() below resets the input's value
      if (view().theme !== 'custom') setAppearance('theme', 'custom');
      setAppearance('customColor', value, true);
    });
  }

  function buildSwatches() {
    const box = $('#swatches');
    box.textContent = '';
    K.ACCENT_PRESETS.forEach((c) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.setProperty('--sw', c);
      b.dataset.color = c;
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-label', c);
      b.addEventListener('click', () => setAppearance('accent', c));
      box.appendChild(b);
    });
    const custom = document.createElement('label');
    custom.className = 'swatch custom';
    custom.setAttribute('role', 'radio');
    custom.title = t('accent.custom');
    custom.innerHTML = '<input type="color" id="accentCustom">';
    custom.querySelector('input').addEventListener('input', (e) => setAppearance('accent', e.target.value, true));
    box.appendChild(custom);
  }

  function showGrant(origins, action, hint) {
    action.hidden = false;
    action.textContent = t('btn.grantAccess');
    action.onclick = () => grant(origins);
    hint.hidden = false;
    hint.textContent = state.accessDenied ? t('access.denied') : t('access.hint');
    hint.classList.toggle('error', state.accessDenied);
  }

  // Must run from the click handler itself (user gesture). Declining or an error is a normal outcome, not a crash.
  async function grant(origins) {
    let granted = false;
    try { granted = await chrome.permissions.request({ origins }); } catch (e) { granted = false; }
    state.accessDenied = !granted;
    await checkAccess();
    render();
    if (granted) setTimeout(loadStats, 600); // the service worker injects into open tabs when the grant lands
  }

  // Is Chrome withholding site access (Site access: "On click" / "On specific sites")?
  async function checkAccess() {
    const ALL = { origins: ['http://*/*', 'https://*/*'] };
    try { state.hasAll = await chrome.permissions.contains(ALL); } catch (e) { state.hasAll = true; }
    state.hasOrigin = true;
    if (state.webTab && state.tab && state.tab.url) {
      try {
        const u = new URL(state.tab.url);
        state.pattern = u.protocol + '//' + u.hostname + '/*'; // match patterns carry no port
        state.hasOrigin = state.hasAll || (await chrome.permissions.contains({ origins: [state.pattern] }));
      } catch (e) { state.hasOrigin = true; }
    }
  }

  function renderStatus(r) {
    const text = $('#statusText'), dot = $('#statusDot'), action = $('#statusAction');
    action.hidden = true;
    $('#hostLine').textContent = state.host;
    const hint = $('#accessHint');
    hint.hidden = true;
    hint.classList.remove('error');
    let msg, on = false;
    if (!state.webTab && state.tab && !state.tab.url && !state.hasAll) {
      // Chrome hides tab.url without site access: this is "no permission", not "unsupported page" (system pages
      // also have no URL, which is why the hint is shown and the user can simply decline).
      msg = t('status.noAccess');
      showGrant(['http://*/*', 'https://*/*'], action, hint);
    } else if (!state.webTab) msg = t('status.unsupportedPage');
    else if (!state.hasOrigin) {
      msg = t('status.noAccess');
      showGrant([state.pattern], action, hint);
    } else if (!r.masterEnabled) msg = t('status.masterOff');
    else if (r.mode === 'off') msg = t('status.siteOff');
    else if (!r.active) {
      msg = t('status.manual');
      action.hidden = false;
      action.textContent = t('btn.applyHere');
      action.onclick = () => setMode('on');
    } else if (state.native) {
      msg = t('status.native');
      action.hidden = false;
      action.textContent = t('btn.forceTheme');
      action.onclick = () => setMode('on');
    } else { msg = t('status.active'); on = true; }
    text.textContent = msg;
    dot.classList.toggle('on', on);
  }

  function render() {
    const s = state.settings;
    if (!s) return;
    state.lang = I.resolveLang(s.global.language);
    I.apply(document, state.lang);
    const r = S.resolve(s, state.host);
    const supported = state.webTab && r.supported;
    if (!supported) state.scope = 'global';
    const v = view();
    applyTokens(v);

    const master = $('#master');
    master.setAttribute('aria-checked', String(s.global.enabled));
    renderStatus(r);

    $('#scopeBlock').hidden = !supported;
    $('#siteBlock').hidden = !supported;
    $('#pick').hidden = !supported;
    $('#fix').hidden = !supported;
    $('#audit').hidden = !supported;
    $('#resetSite').hidden = !(supported && state.scope === 'site' && r.hasOverrides);
    document.querySelectorAll('#scope button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope)));
    document.querySelectorAll('#mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === r.mode)));

    // theme cards (each previews its own palette at the current intensity)
    document.querySelectorAll('.theme').forEach((card) => {
      const id = card.dataset.theme;
      const p = P.preview({ theme: id, intensity: v.intensity, accent: v.accent, customColor: v.customColor });
      const mini = card.querySelector('.mini');
      mini.style.setProperty('--c-bg', p.bg);
      mini.style.setProperty('--c-s1', p.s1);
      mini.style.setProperty('--c-s2', p.s2);
      mini.style.setProperty('--c-s3', p.s3);
      mini.style.setProperty('--c-border', p.border);
      mini.style.setProperty('--c-muted', p.muted);
      mini.style.setProperty('--c-accent', p.accent);
      card.querySelector('.name').textContent = t('theme.' + id);
      card.querySelector('.desc').textContent = t('theme.' + id + '.d');
      card.setAttribute('aria-checked', String(v.theme === id));
    });
    $('#customColor').value = v.customColor;
    $('#customColor').closest('.custom-color').hidden = v.theme !== 'custom';

    const slider = $('#intensity');
    if (document.activeElement !== slider) slider.value = v.intensity;
    slider.style.setProperty('--fill', v.intensity + '%');
    $('#intensityValue').textContent = num(v.intensity) + (state.lang === 'fa' ? '٪' : '%');

    document.querySelectorAll('.swatch[data-color]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.color === v.accent.toLowerCase())));
    const isPreset = K.ACCENT_PRESETS.includes(v.accent.toLowerCase());
    const custom = $('.swatch.custom');
    custom.setAttribute('aria-checked', String(!isPreset));
    custom.style.setProperty('--sw', v.accent);
    $('#accentCustom').value = v.accent;

    $('#optPreserve').checked = v.preserveContent;
    $('#optIcons').checked = v.adaptiveIcons;
    $('#optAuto').checked = s.global.autoActivate;
    $('#optSkipDark').checked = s.global.skipDark;
    $('#controls').dataset.disabled = String(!s.global.enabled);
    const stats = state.stats;
    $('#stats').textContent = stats ? t('stats', { n: num(stats.stats.elements), p: num(stats.stats.protectedRoots) }) : '';
  }

  // ───────── actions ─────────
  async function startPicker(mode) {
    if (!state.tab) return;
    const fix = mode === 'fix';
    const strings = { hint: t(fix ? 'fix.hint' : 'pick.hint'), saved: t(fix ? 'fix.saved' : 'pick.saved'), undo: t('pick.undo') };
    try {
      await chrome.tabs.sendMessage(state.tab.id, { type: M.PICK, mode, strings });
      window.close();
    } catch (e) { /* content script not present */ }
  }

  // Runs a function inside every frame of the tab (the content script's isolated world; the page cannot see it).
  async function inAllFrames(func) {
    if (!state.tab) return [];
    try {
      const res = await chrome.scripting.executeScript({ target: { tabId: state.tab.id, allFrames: true }, func });
      return res.map((r) => r.result).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  async function loadStats() {
    if (!state.tab || !state.webTab) return;
    const all = await inAllFrames(() => (window.__acdm ? window.__acdm.stats() : null));
    state.native = all.some((f) => f.top && f.native);
    const frames = all.filter((f) => f.active);
    state.stats = frames.length
      ? { frames: frames.length, stats: { elements: frames.reduce((n, f) => n + f.stats.elements, 0), protectedRoots: frames.reduce((n, f) => n + f.stats.protectedRoots, 0) } }
      : null;
    render();
  }

  async function runAudit() {
    const out = $('#auditOut'), sum = $('#auditSum'), list = $('#auditList');
    out.hidden = false;
    sum.textContent = t('audit.running');
    list.textContent = '';
    const frames = await inAllFrames(() => (window.__acdm ? window.__acdm.report() : null));
    const active = frames.filter((f) => f.active);
    if (!active.length) {
      sum.textContent = t('audit.none');
      state.report = null;
      return;
    }
    const issues = active.flatMap((f) => f.lowContrast.map((i) => Object.assign({ frame: f.href }, i))).sort((a, b) => a.ratio - b.ratio);
    sum.textContent = (issues.length ? t('audit.bad', { n: num(issues.length) }) : t('audit.clean')) + ' · ' + t('audit.frames', { f: num(active.length) });
    issues.slice(0, 12).forEach((i) => {
      const li = document.createElement('li');
      li.textContent = i.ratio + ':1  ' + i.el + (i.text ? '  “' + i.text + '”' : '');
      li.title = i.frame;
      list.appendChild(li);
    });
    state.report = { extension: K.VERSION, tab: state.tab.url, date: new Date().toISOString(), frames: active };
  }

  async function copyReport() {
    if (!state.report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.report, null, 2));
      $('#copyReport').textContent = t('audit.copied');
      setTimeout(() => { $('#copyReport').textContent = t('audit.copy'); }, 1500);
    } catch (e) { /* clipboard unavailable */ }
  }

  function bind() {
    $('#master').addEventListener('click', () => setGlobal('enabled', !state.settings.global.enabled));
    document.querySelectorAll('#scope button').forEach((b) => b.addEventListener('click', () => { state.scope = b.dataset.scope; render(); }));
    document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#resetSite').addEventListener('click', () => S.update((d) => { S.getSite(d, state.host).overrides = null; }));
    $('#intensity').addEventListener('input', (e) => setAppearance('intensity', +e.target.value, true));
    $('#optPreserve').addEventListener('change', (e) => setAppearance('preserveContent', e.target.checked));
    $('#optIcons').addEventListener('change', (e) => setAppearance('adaptiveIcons', e.target.checked));
    $('#optAuto').addEventListener('change', (e) => setGlobal('autoActivate', e.target.checked));
    $('#optSkipDark').addEventListener('change', (e) => setGlobal('skipDark', e.target.checked));
    $('#pick').addEventListener('click', () => startPicker('protect'));
    $('#fix').addEventListener('click', () => startPicker('fix'));
    $('#audit').addEventListener('click', runAudit);
    $('#copyReport').addEventListener('click', copyReport);
    $('#audit').hidden = false;
    $('#openOptions').addEventListener('click', () => chrome.runtime.openOptionsPage());
    $('#lang').addEventListener('click', () => setGlobal('language', state.lang === 'fa' ? 'en' : 'fa'));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') window.close();
    });
  }

  async function init() {
    state.tab = await activeTab();
    state.host = state.tab ? hostOf(state.tab.url || '') : '';
    state.webTab = !!state.host;
    state.settings = await S.load();
    await checkAccess();
    if (state.webTab && S.resolve(state.settings, state.host).supported && state.settings.sites[state.host] && state.settings.sites[state.host].overrides) state.scope = 'site';
    buildThemeCards();
    buildSwatches();
    bind();
    render();
    S.subscribe((next) => {
      if (Date.now() < state.localUntil) return; // ignore the echo of our own optimistic write
      state.settings = next;
      render();
      setTimeout(loadStats, 150);
    });
    loadStats();
  }

  init().catch((e) => console.error('[ACDM popup]', e));
})();
