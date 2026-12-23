/*
 * Settings manager: schema, validation, persistence (chrome.storage.local),
 * change subscription and per-site resolution.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});
  const K = ACDM.constants;
  const C = ACDM.color;

  const DEFAULT_GLOBAL = Object.freeze({
    enabled: true,
    theme: 'midnight',
    intensity: 60,
    accent: '#6ea8fe',
    customColor: '#5b4bdb',
    preserveContent: true,
    adaptiveIcons: true,
    autoActivate: true,
    skipDark: true,
    frameMode: 'smart',
    language: 'auto',
    debug: false,
    protect: []
  });

  const OVERRIDE_KEYS = ['theme', 'intensity', 'accent', 'customColor', 'preserveContent', 'adaptiveIcons'];

  const clampInt = (v, min, max, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
  };
  const bool = (v, d) => (typeof v === 'boolean' ? v : d);

  function cleanList(v, max, maxLen) {
    if (!Array.isArray(v)) return [];
    const out = [];
    for (const item of v) {
      if (typeof item !== 'string') continue;
      const s = item.trim();
      if (s && s.length <= maxLen && !out.includes(s)) out.push(s);
      if (out.length >= max) break;
    }
    return out;
  }

  function normHost(h) {
    if (typeof h !== 'string') return '';
    const s = h.trim().toLowerCase();
    return /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(s) ? s : '';
  }

  function defaultSite() {
    return { mode: 'inherit', overrides: null, protect: [], force: [], excludeFrames: [], customCss: '' };
  }

  function normOverrides(o) {
    if (!o || typeof o !== 'object') return null;
    const out = {};
    if (K.THEMES[o.theme]) out.theme = o.theme;
    if (o.intensity !== undefined) out.intensity = clampInt(o.intensity, 0, 100, DEFAULT_GLOBAL.intensity);
    if (C.isHex(o.accent)) out.accent = o.accent.toLowerCase();
    if (C.isHex(o.customColor)) out.customColor = o.customColor.toLowerCase();
    if (typeof o.preserveContent === 'boolean') out.preserveContent = o.preserveContent;
    if (typeof o.adaptiveIcons === 'boolean') out.adaptiveIcons = o.adaptiveIcons;
    return Object.keys(out).length ? out : null;
  }

  function normalize(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const gl = r.global && typeof r.global === 'object' ? r.global : {};
    const d = DEFAULT_GLOBAL;
    const out = {
      schemaVersion: K.SCHEMA_VERSION,
      global: {
        enabled: bool(gl.enabled, d.enabled),
        theme: K.THEMES[gl.theme] ? gl.theme : d.theme,
        intensity: clampInt(gl.intensity, 0, 100, d.intensity),
        accent: C.isHex(gl.accent) ? gl.accent.toLowerCase() : d.accent,
        customColor: C.isHex(gl.customColor) ? gl.customColor.toLowerCase() : d.customColor,
        preserveContent: bool(gl.preserveContent, d.preserveContent),
        adaptiveIcons: bool(gl.adaptiveIcons, d.adaptiveIcons),
        autoActivate: bool(gl.autoActivate, d.autoActivate),
        skipDark: bool(gl.skipDark, d.skipDark),
        frameMode: K.FRAME_MODES.includes(gl.frameMode) ? gl.frameMode : d.frameMode,
        language: ['auto', 'fa', 'en'].includes(gl.language) ? gl.language : d.language,
        debug: bool(gl.debug, d.debug),
        protect: cleanList(gl.protect, K.LIMITS.selectors, K.LIMITS.selectorLength)
      },
      sites: {}
    };

    const sites = r.sites && typeof r.sites === 'object' ? r.sites : {};
    for (const key of Object.keys(sites).slice(0, K.LIMITS.sites)) {
      const host = normHost(key);
      if (!host) continue;
      const s = sites[key] && typeof sites[key] === 'object' ? sites[key] : {};
      out.sites[host] = {
        mode: ['inherit', 'on', 'off'].includes(s.mode) ? s.mode : 'inherit',
        overrides: normOverrides(s.overrides),
        protect: cleanList(s.protect, K.LIMITS.selectors, K.LIMITS.selectorLength),
        force: cleanList(s.force, K.LIMITS.selectors, K.LIMITS.selectorLength),
        excludeFrames: cleanList(s.excludeFrames, 20, 200),
        customCss: typeof s.customCss === 'string' ? s.customCss.slice(0, K.LIMITS.customCss) : ''
      };
    }
    return out;
  }

  const hostMatches = (host, suffix) => host === suffix || host.endsWith('.' + suffix);
  // Every http(s) host is supported; the content script only runs where the manifest matches.
  const isSupportedHost = (settings, host) => !!host;

  /** Computes the effective configuration for one hostname. */
  function resolve(settings, host) {
    const gl = settings.global;
    const site = settings.sites[host] || defaultSite();
    const ov = site.overrides || {};
    const supported = isSupportedHost(settings, host);
    let active = false;
    if (supported && gl.enabled && site.mode !== 'off') {
      active = site.mode === 'on' || gl.autoActivate;
    }
    const pick = (k) => (ov[k] !== undefined ? ov[k] : gl[k]);
    return {
      host,
      supported,
      active,
      masterEnabled: gl.enabled,
      autoActivate: gl.autoActivate,
      skipDark: site.mode === 'on' ? false : gl.skipDark,
      mode: site.mode,
      hasOverrides: !!site.overrides,
      theme: pick('theme'),
      intensity: pick('intensity'),
      accent: pick('accent'),
      customColor: pick('customColor'),
      preserveContent: pick('preserveContent'),
      adaptiveIcons: pick('adaptiveIcons'),
      frameMode: gl.frameMode,
      language: gl.language,
      debug: gl.debug,
      protect: gl.protect.concat(site.protect.filter((s) => !gl.protect.includes(s))),
      force: site.force,
      excludeFrames: site.excludeFrames,
      customCss: site.customCss
    };
  }

  async function load() {
    const res = await chrome.storage.local.get(K.STORAGE_KEY);
    return normalize(res[K.STORAGE_KEY]);
  }
  async function save(settings) {
    await chrome.storage.local.set({ [K.STORAGE_KEY]: settings });
  }

  // Serialised read-modify-write so concurrent callers never clobber each other.
  let chain = Promise.resolve();
  function update(mutator) {
    const run = chain.then(async () => {
      const draft = structuredClone(await load());
      const result = mutator(draft);
      const next = normalize(result || draft);
      await save(next);
      return next;
    });
    chain = run.catch(() => {});
    return run;
  }

  function subscribe(cb) {
    const listener = (changes, area) => {
      if (area === 'local' && changes[K.STORAGE_KEY]) cb(normalize(changes[K.STORAGE_KEY].newValue));
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }

  function getSite(draft, host) {
    if (!draft.sites[host]) draft.sites[host] = defaultSite();
    return draft.sites[host];
  }

  ACDM.settings = {
    DEFAULT_GLOBAL, OVERRIDE_KEYS, normalize, normHost, defaultSite, resolve, load, save, update, subscribe,
    getSite, isSupportedHost, hostMatches
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
