/* Smoke test: popup + options run against a mocked chrome.* API without throwing, and key interactions persist. */
const fs = require('fs'), path = require('path'); const { JSDOM } = require('jsdom');
const ROOT = path.resolve(__dirname, '..', 'extension');
async function run(page, scripts, tabUrl, opts = {}) {
  const html = fs.readFileSync(path.join(ROOT, page), 'utf8').replace(/<script[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const store = { 'acdm.settings': { global: { language: 'fa' } } }; w.structuredClone = structuredClone; const listeners = [];
  w.chrome = {
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => { const ch = {}; for (const k in o) { ch[k] = { newValue: o[k] }; store[k] = o[k]; } listeners.forEach((l) => l(ch, 'local')); } }, onChanged: { addListener: (l) => listeners.push(l), removeListener() {} } },
    tabs: { query: async () => [opts.noUrl ? { id: 1 } : { id: 1, url: tabUrl }], sendMessage: async () => { throw new Error('no content script'); } },
    runtime: { sendMessage: async () => ({ ok: true }), openOptionsPage() {}, id: 'x' },
    permissions: opts.perm || { contains: async () => true, request: async () => true }
  };
  w.close = () => {};
  const errors = []; w.addEventListener('error', (e) => errors.push(e.message));
  for (const s of scripts) w.eval(fs.readFileSync(path.join(ROOT, s), 'utf8'));
  await new Promise((r) => setTimeout(r, 150));
  return { w, store, errors, doc: w.document };
}
(async () => {
  const sh = ['shared/constants.js', 'shared/color.js', 'shared/settings.js', 'shared/palette.js', 'shared/i18n.js'];
  let fail = 0; const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) fail++; };
  let r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'https://acme.example.com/room/');
  ok(r.errors.length === 0, 'popup runs without errors on a supported host ' + r.errors.join());
  ok(r.doc.querySelectorAll('.theme').length === 5, 'five theme cards (4 presets + custom colour)');
  ok(r.doc.querySelector('#statusText').textContent.includes('فعال'), 'status shows active (Persian): ' + r.doc.querySelector('#statusText').textContent);
  ok(r.doc.documentElement.dir === 'rtl', 'RTL layout in Persian');
  r.doc.querySelector('.theme[data-theme="oled"]').click(); await new Promise((x) => setTimeout(x, 150));
  ok(JSON.parse(JSON.stringify(r.store['acdm.settings'])).global.theme === 'oled', 'theme click persists to storage');
  const cc = r.doc.querySelector('#customColor'); cc.value = '#aa2244'; cc.dispatchEvent(new r.w.Event('input')); await new Promise((x) => setTimeout(x, 250));
  const g = r.store['acdm.settings'].global; ok(g.theme === 'custom' && g.customColor === '#aa2244', 'custom colour picker sets theme=custom, colour persisted');
  r.doc.querySelector('#scope button[data-scope="site"]').click();
  const sl = r.doc.querySelector('#intensity'); sl.value = 20; sl.dispatchEvent(new r.w.Event('input')); await new Promise((x) => setTimeout(x, 250));
  const site = r.store['acdm.settings'].sites['acme.example.com']; ok(site && site.overrides && site.overrides.intensity === 20, 'per-site override stored separately from global');
  ok(r.store['acdm.settings'].global.intensity === 60, 'global intensity unchanged by site-scoped edit');
  r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'https://example.org/');
  ok(r.errors.length === 0 && !r.doc.querySelector('#addSiteBlock') && r.doc.querySelector('#statusText').textContent.includes('فعال'), 'any http(s) site is supported: no add-domain UI, status shows active');
  ok(!!r.doc.querySelector('#optSkipDark') && r.doc.querySelector('#optSkipDark').checked === true, 'skip-already-dark option is shown and on by default');
  r.doc.querySelector('#optSkipDark').checked = false; r.doc.querySelector('#optSkipDark').dispatchEvent(new r.w.Event('change')); await new Promise((x) => setTimeout(x, 200));
  ok(r.store['acdm.settings'].global.skipDark === false, 'skip-already-dark toggle persists');
  r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'chrome://extensions');
  ok(r.errors.length === 0 && r.doc.querySelector('#statusText').textContent.length > 0, 'popup safe on non-web pages');
  r = await run('options/options.html', sh.concat('options/options.js'), 'https://acme.example.com/');
  ok(r.errors.length === 0, 'options page runs without errors');
  // ── site access withheld by Chrome ("On click" / "On specific sites") ──
  {
    const granted = new Set(); const requests = [];
    const perm = {
      contains: async (q) => q.origins.every((o) => granted.has(o) || (o === 'https://acme.example.com/*' && granted.has('ALL'))),
      request: async (q) => { requests.push(q.origins); q.origins.forEach((o) => granted.add(o)); return true; }
    };
    r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'https://acme.example.com/room/', { perm });
    ok(/دسترسی/.test(r.doc.querySelector('#statusText').textContent) && !r.doc.querySelector('#statusAction').hidden && !r.doc.querySelector('#accessHint').hidden, 'withheld site access is reported as "no access" (not "unsupported"), with a grant button and a hint');
    r.doc.querySelector('#statusAction').click(); await new Promise((x) => setTimeout(x, 200));
    ok(requests.length === 1 && requests[0].join() === 'https://acme.example.com/*', 'the grant button requests exactly this site (no port in the match pattern)');
    ok(/فعال/.test(r.doc.querySelector('#statusText').textContent) && r.doc.querySelector('#accessHint').hidden, 'after the grant the popup shows the normal status');
    const denyAll = { contains: async () => false, request: async () => false };
    r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'https://x.example/', { perm: denyAll, noUrl: true });
    ok(/دسترسی/.test(r.doc.querySelector('#statusText').textContent) && !r.doc.querySelector('#statusAction').hidden, 'tab URL hidden by Chrome (no access) -> "no access" with a button instead of a misleading "not available on this page"');
    r.doc.querySelector('#statusAction').click(); await new Promise((x) => setTimeout(x, 200));
    ok(r.doc.querySelector('#accessHint').classList.contains('error') && r.errors.length === 0, 'declining the permission prompt is handled: error hint, no exception');
    const throwing = { contains: async () => { throw new Error('boom'); }, request: async () => { throw new Error('boom'); } };
    r = await run('popup/popup.html', sh.concat('popup/popup.js'), 'https://acme.example.com/', { perm: throwing });
    ok(r.errors.length === 0 && /فعال/.test(r.doc.querySelector('#statusText').textContent), 'a failing permissions API never breaks the popup (assumes access)');
  }
  r = await run('options/options.html', sh.concat('options/options.js'), 'https://acme.example.com/');
  ok(r.doc.querySelector('#welcome').hidden === true, 'options page: welcome card hidden on a normal visit');
  console.log(fail ? 'FAILED' : 'all UI smoke checks passed'); process.exit(fail ? 1 : 0);
})();
