/*
 * Content-script entry point. Orchestrates settings → theme engine → scanner,
 * reacts to storage changes live, handles popup messages and cleans up fully
 * when dark mode is switched off.
 */
(function (g) {
  'use strict';
  if (g.__acdmLoaded) return; // injected twice (static + dynamic registration): run once
  g.__acdmLoaded = true;

  const ACDM = g.ACDM;
  const K = ACDM.constants;
  const S = ACDM.settings;
  const doc = document;
  // about:blank / about:srcdoc / blob: frames have no hostname of their own; they belong to the site that embedded them
  // (the manifest uses match_origin_as_fallback). Chrome exposes the embedder through ancestorOrigins.
  const host = (() => {
    if (location.hostname) return location.hostname.toLowerCase();
    try {
      const o = location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : '';
      if (o && /^https?:/.test(o)) return new URL(o).hostname.toLowerCase();
    } catch (e) { /* fall through */ }
    try { return window.parent !== window ? String(window.parent.location.hostname || '').toLowerCase() : ''; } catch (e) { return ''; }
  })();
  const isTop = (() => { try { return g.top === g; } catch (e) { return false; } })();

  const engine = new ACDM.ThemeEngine(doc);
  const guard = new ACDM.Guard(doc);
  const scanner = new ACDM.SurfaceScanner({ doc, guard, engine });
  let picker = null;
  let running = false;
  let alive = true;
  let current = null;
  let lastScanSig = '';
  let baseCssPromise = null;
  let evalTimer = 0;
  let frameChecked = false;
  let contentFrame = false;
  let nativeDark = false;
  let lastSettings = null;
  let lastPaletteSig = '';
  let fadeToken = 0;
  let lastFadeAt = 0;
  let holdSheet = null;
  let holdTimer = 0;
  let everRan = false;
  let appearanceObs = null;
  let bodyObserved = false;
  let recheckTimer = 0;
  let flips = [];

  const log = (...a) => { if (current && current.debug) console.debug('[ACDM]', ...a); };
  const extensionAlive = () => { try { return !!(g.chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };

  function requestBaseCss() {
    if (!baseCssPromise) {
      baseCssPromise = (async () => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const res = await chrome.runtime.sendMessage({ type: K.MSG.GET_CSS });
            if (res && typeof res.css === 'string' && res.css) return res.css;
          } catch (e) { /* service worker waking up */ }
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
        }
        return '';
      })();
    }
    return baseCssPromise;
  }

  function report(active) {
    if (!isTop || !extensionAlive()) return;
    try {
      chrome.runtime.sendMessage({ type: K.MSG.STATUS, active, host }).catch(() => {});
    } catch (e) { /* ignore */ }
  }

  const knownUiFrame = () => K.UI_FRAME_PATHS.some((p) => location.pathname.indexOf(p) !== -1);

  function frameAllowed(res) {
    if (isTop) return true;
    const href = location.href;
    if (res.excludeFrames.some((p) => href.indexOf(p) !== -1)) return false;
    if (knownUiFrame()) return true; // e.g. the meeting HTML client: always interface, whatever the mode
    if (res.frameMode === 'top') return false;
    if (res.frameMode === 'all') return true;
    if (doc.contentType && doc.contentType !== 'text/html') return false;
    return !contentFrame; // smart mode: media-dominated frames are treated as content
  }

  function stopAll() {
    releasePaint();
    if (!running && !engine.on) return;
    scanner.stop();
    engine.remove();
    running = false;
    lastScanSig = '';
    log('dark mode removed');
  }

  // ── first paint: no white flash ─────────────────────────────────────────────────────────────────────────────
  // Settings arrive asynchronously. As soon as we know the theme will be applied (and only then), the canvas gets
  // the theme's dark colour and <body> stays hidden until the scanner has drained once after parsing finished —
  // or PAINT_HOLD_MS elapsed, whichever comes first, so a slow service worker can never leave a blank page.
  function holdPaint(tokens) {
    if (everRan || holdSheet) return;
    everRan = true;
    let painted = false;
    try { painted = g.performance.getEntriesByType('paint').length > 0; } catch (e) { /* no Paint Timing: assume not painted */ }
    if (painted || !doc.documentElement || typeof g.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) return; // too late to prevent a flash
    try {
      holdSheet = new g.CSSStyleSheet();
      holdSheet.replaceSync('html{background-color:' + tokens.l0 + ' !important}html>body{visibility:hidden !important}');
      doc.adoptedStyleSheets = doc.adoptedStyleSheets.concat(holdSheet);
      holdTimer = setTimeout(releasePaint, K.PAINT_HOLD_MS);
    } catch (e) {
      holdSheet = null;
    }
  }

  function releasePaint() {
    clearTimeout(holdTimer);
    if (!holdSheet) return;
    const sheet = holdSheet;
    holdSheet = null;
    try { doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((x) => x !== sheet); } catch (e) { /* document gone */ }
  }

  const maybeRelease = () => { if (holdSheet && doc.readyState !== 'loading' && scanner.isIdle()) releasePaint(); };
  scanner.onDrain = maybeRelease;

  // ── live changes: cross-fade instead of a hard cut ───────────────────────────────────────────────────────────
  // Uses the browser's View Transitions (no CSS transitions/opacity are added to the page). Only for a change that
  // follows a previous one by > FADE_MIN_GAP_MS (a slider drag applies directly), never in hidden tabs or with
  // prefers-reduced-motion. A newer change supersedes a pending fade, so a stale callback can never win.
  function canFade() {
    try {
      return isTop && doc.visibilityState === 'visible' && typeof doc.startViewTransition === 'function' &&
        !(g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches) && Date.now() - lastFadeAt > K.FADE_MIN_GAP_MS;
    } catch (e) { return false; }
  }

  function commit(fn, wantFade) {
    const mine = ++fadeToken;
    if (!wantFade || !canFade()) { fn(); return; }
    lastFadeAt = Date.now();
    let done = false;
    const run = () => { if (!done && mine === fadeToken) { done = true; fn(); } };
    try {
      const t = doc.startViewTransition(run);
      if (t && t.finished) t.finished.catch(() => {});
      setTimeout(run, 500); // the browser never called back (e.g. tab went to background): apply anyway
    } catch (e) {
      run();
    }
  }

  async function evaluate(settings) {
    if (!alive) return;
    lastSettings = settings;
    const res = S.resolve(settings, host);
    current = res;
    if (!res.skipDark) nativeDark = false;
    if (!res.active || !frameAllowed(res) || (nativeDark && res.skipDark)) {
      commit(stopAll, running);
      report(false);
      if (res.active && res.skipDark) watchAppearance(); // a released (natively dark) page may turn light later
      return;
    }
    const tokens = ACDM.palette.build({ theme: res.theme, intensity: res.intensity, accent: res.accent, customColor: res.customColor });
    if (!running) holdPaint(tokens);
    const css = await requestBaseCss();
    if (!css) {
      releasePaint();
      console.warn('[ACDM] could not load base stylesheet');
      return;
    }
    if (!alive) return;
    engine.setBaseCss(css);
    const C = ACDM.color;
    const levelY = [0, 1, 2, 3, 4].map((n) => C.luminance(C.parse(tokens['l' + n])));
    guard.configure({ protect: res.protect, preserveContent: res.preserveContent });
    scanner.configure({ adaptiveIcons: res.adaptiveIcons, debug: res.debug, levelY });

    const paletteSig = [res.theme, res.intensity, res.accent, res.customColor, res.customCss, (res.force || []).join('\n')].join('|');
    const paletteChanged = running && paletteSig !== lastPaletteSig;
    lastPaletteSig = paletteSig;
    commit(() => engine.apply({ theme: res.theme, intensity: res.intensity, accent: res.accent, customColor: res.customColor, customCss: res.customCss, force: res.force }), paletteChanged);

    const sig = [guard.signature, res.adaptiveIcons, res.theme, res.theme === 'custom' ? res.customColor : ''].join('#');
    if (!running) {
      running = true;
      lastScanSig = sig;
      scanner.start();
      if (!isTop && !frameChecked && !knownUiFrame()) scheduleFrameCheck();
      scheduleNativeDarkChecks();
    } else if (sig !== lastScanSig) {
      lastScanSig = sig;
      scanner.rescanAll();
    }
    if (res.skipDark) watchAppearance();
    report(true);
  }

  // Smart frame mode: after load, a frame that is mostly one big piece of media is content, not UI.
  function scheduleFrameCheck() {
    frameChecked = true;
    const check = () => setTimeout(async () => {
      if (!alive || !current || current.frameMode !== 'smart') return;
      if (ACDM.Guard.isContentFrame(doc)) {
        contentFrame = true;
        log('frame looks like content; theme removed');
        stopAll();
      }
    }, 800);
    if (doc.readyState === 'complete') check();
    else g.addEventListener('load', check, { once: true });
  }

  // Sites that already ship a dark design must not be darkened twice. The theme is applied first (no white flash
  // on light sites) and the page is measured as it really is (theme root attribute removed for the measurement —
  // every theme rule is scoped under it, and removal + restore happen in one task, so nothing is painted).
  function measureNativeDark() {
    const root = doc.documentElement;
    if (!root) return false;
    const marker = root.getAttribute(K.ATTR.ROOT);
    if (marker !== null) root.removeAttribute(K.ATTR.ROOT);
    const held = holdSheet; // the first-paint hold hides <body> and paints the canvas: it must not be measured
    if (held) held.disabled = true;
    try { return ACDM.Guard.isNativelyDark(doc); } finally {
      if (held) held.disabled = false;
      if (marker !== null) root.setAttribute(K.ATTR.ROOT, marker);
    }
  }

  /**
   * Re-evaluates "is this page natively dark?" in BOTH directions: a running theme is released when the page
   * turns dark (e.g. an SPA route or the site's own theme switch), and a released page is themed again when it
   * turns light. Flapping is bounded (8 flips / minute).
   */
  function recheckNativeDark() {
    if (!alive || !current || !current.active || !current.skipDark || !frameAllowed(current)) return;
    const now = Date.now();
    flips = flips.filter((t) => now - t < 60000);
    if (flips.length >= 8) return;
    attachBodyObserver();
    const dark = measureNativeDark();
    if (dark && running) {
      nativeDark = true;
      flips.push(now);
      log('page is natively dark; theme removed');
      commit(stopAll, true);
      report(false);
    } else if (!dark && nativeDark) {
      nativeDark = false;
      flips.push(now);
      log('page is no longer dark; theme applied');
      if (lastSettings) evaluate(lastSettings).catch((e) => log('evaluate failed', e));
    }
  }

  function scheduleNativeDarkChecks() {
    if (!current || !current.skipDark) return;
    const soon = () => g.requestAnimationFrame(() => recheckNativeDark());
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', soon, { once: true });
    else soon();
    if (doc.readyState !== 'complete') g.addEventListener('load', () => setTimeout(recheckNativeDark, 300), { once: true });
    else setTimeout(recheckNativeDark, 300);
  }

  // Later changes (SPA navigation, the site's own theme toggle, OS scheme change): watch the only things that can
  // flip a page between light and dark — attributes of <html>/<body> — plus navigation events. Debounced; the
  // scanner never writes these attributes, so there is no feedback loop.
  const APPEARANCE_ATTRS = ['class', 'style', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode', 'data-color-scheme', 'color-scheme'];
  function scheduleRecheck() {
    clearTimeout(recheckTimer);
    recheckTimer = setTimeout(recheckNativeDark, 450);
  }
  function attachBodyObserver() {
    if (bodyObserved || !appearanceObs || !doc.body) return;
    appearanceObs.observe(doc.body, { attributes: true, attributeFilter: APPEARANCE_ATTRS });
    bodyObserved = true;
  }
  function watchAppearance() {
    if (!doc.documentElement) return;
    if (!appearanceObs) {
      appearanceObs = new g.MutationObserver(scheduleRecheck);
      appearanceObs.observe(doc.documentElement, { attributes: true, attributeFilter: APPEARANCE_ATTRS });
      ['popstate', 'hashchange', 'pageshow'].forEach((n) => g.addEventListener(n, scheduleRecheck));
      try { if (g.navigation && g.navigation.addEventListener) g.navigation.addEventListener('navigatesuccess', scheduleRecheck); } catch (e) { /* Navigation API unavailable */ }
      try { g.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', scheduleRecheck); } catch (e) { /* no matchMedia */ }
    }
    attachBodyObserver();
  }

  function scheduleEvaluate(settings) {
    clearTimeout(evalTimer);
    evalTimer = setTimeout(() => evaluate(settings).catch((e) => log('evaluate failed', e)), 20);
  }

  // ── messages from popup / service worker ──
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || sender.id !== chrome.runtime.id) return;
    switch (msg.type) {
      case K.MSG.STATS:
        if (!isTop) return; // only the top frame answers
        sendResponse({ active: running, host, frames: doc.querySelectorAll('iframe').length, stats: scanner.getStats(), invalidSelectors: guard.invalid });
        return;
      case K.MSG.RESCAN:
        if (running) scanner.rescanAll();
        return;
      case K.MSG.PICK:
        startPicker(msg.strings || {}, msg.mode === 'fix' ? 'fix' : 'protect');
        return;
      case K.MSG.PICK_CANCEL:
        if (picker) picker.stop();
        return;
    }
  });

  function startPicker(strings, mode) {
    const listKey = mode === 'fix' ? 'force' : 'protect';
    if (picker) picker.stop();
    picker = new ACDM.Picker(doc, strings, async (selector) => {
      picker = null;
      g.chrome && chrome.runtime.sendMessage({ type: K.MSG.PICK_CANCEL }).catch(() => {}); // close pickers in other frames
      await S.update((d) => {
        const site = S.getSite(d, host);
        if (!site[listKey].includes(selector)) site[listKey].push(selector);
      });
      ACDM.Picker.toast(doc, (strings.saved || '') + ' ' + selector, strings.undo || 'Undo', () => {
        S.update((d) => {
          const site = S.getSite(d, host);
          site[listKey] = site[listKey].filter((s) => s !== selector);
        });
      });
    });
    picker.start();
  }

  // Stylesheets that finish loading change computed styles without touching the DOM.
  doc.addEventListener('load', (e) => {
    const t = e.target;
    if (running && t && t.localName === 'link') scanner.requestFullRescan();
  }, true);
  // The two lifecycle events used to trigger a full rescan each (double work on every load). Now they only do so
  // if stylesheets appeared that the scanner has not seen; link-load and <style>/<link> insertions are handled above.
  doc.addEventListener('DOMContentLoaded', () => { if (running) { scanner.rescanIfSheetsChanged(); maybeRelease(); } }, { once: true });
  g.addEventListener('load', () => { if (running) scanner.rescanIfSheetsChanged(); }, { once: true });

  // Diagnostics for the popup (called through scripting.executeScript in every frame; invisible to the page).
  g.__acdm = {
    stats: () => ({ href: location.href, top: isTop, active: running, native: nativeDark, stats: scanner.getStats() }),
    report: () => ({
      href: location.href,
      top: isTop,
      active: running,
      stats: scanner.getStats(),
      invalidSelectors: guard.invalid,
      inventory: running ? scanner.inventory() : null,
      lowContrast: running ? scanner.auditAll(60) : []
    })
  };

  // ── boot ──
  (async function boot() {
    try {
      const settings = await S.load();
      await evaluate(settings);
      maybeRelease();
      S.subscribe((next) => {
        if (!extensionAlive()) { alive = false; scanner.stop(); return; } // extension was reloaded: stop touching the page
        scheduleEvaluate(next);
      });
    } catch (e) {
      releasePaint();
      console.warn('[ACDM] startup failed', e);
    }
  })();
})(typeof globalThis !== 'undefined' ? globalThis : self);
