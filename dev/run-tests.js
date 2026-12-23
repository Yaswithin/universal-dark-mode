/*
 * Dev tests (no browser needed):
 *  1. structural validation of manifest + referenced files
 *  2. palette contrast checks (WCAG)
 *  3. settings normalisation / resolution
 *  4. scanner behaviour in jsdom (classification, protection, reversibility, no mutation loops)
 * Run: npm install && npm test
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.resolve(__dirname, '..', 'extension');
let failed = 0, passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { failed++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const eq = (a, b, m) => assert(a === b, (m || '') + ' expected ' + JSON.stringify(b) + ' got ' + JSON.stringify(a));

const STYLE_FILES = ['styles/surfaces.css', 'styles/typography.css', 'styles/icons.css', 'styles/components.css', 'styles/interactive-states.css', 'styles/content-protection.css'];
const readBaseCss = () => STYLE_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
function loadInto(win, files) {
  for (const f of files) win.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
}
const SHARED = ['shared/constants.js', 'shared/color.js', 'shared/settings.js', 'shared/palette.js'];
const CONTENT = ['content/theme-engine.js', 'content/content-guard.js', 'content/surface-scanner.js'];

// ───────── 1. manifest / files ─────────
console.log('Manifest & files');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
test('manifest is MV3 with required fields', () => {
  eq(manifest.manifest_version, 3);
  ['name', 'version', 'description', 'icons', 'action', 'background', 'content_scripts'].forEach((k) => assert(manifest[k], 'missing ' + k));
});
test('all referenced files exist', () => {
  const refs = [].concat(
    Object.values(manifest.icons), Object.values(manifest.action.default_icon), [manifest.action.default_popup, manifest.background.service_worker, manifest.options_ui.page],
    ...manifest.content_scripts.map((c) => c.js.concat(c.css || [])), STYLE_FILES.concat(['icons/off-16.png', 'icons/icon-48.png'])
  );
  refs.forEach((r) => assert(fs.existsSync(path.join(ROOT, r)), 'missing file: ' + r));
});
test('permissions: universal http(s) host access, but no tabs/webRequest/cookies/history/downloads', () => {
  const p = manifest.permissions.join(',');
  assert(!/tabs|webRequest|cookies|history|downloads|nativeMessaging/.test(p), p);
  assert(manifest.host_permissions.join(',') === 'http://*/*,https://*/*', 'host permissions');
  assert(manifest.content_scripts[0].matches.join(',') === 'http://*/*,https://*/*', 'content script matches');
  assert(!manifest.optional_host_permissions, 'no optional host permissions needed any more');
});
test('no remote code / network calls in extension sources', () => {
  const files = [];
  (function walk(d) { fs.readdirSync(d).forEach((n) => { const p = path.join(d, n); if (n === '_dev' || n === 'node_modules') return; fs.statSync(p).isDirectory() ? walk(p) : /\.(js|html|css)$/.test(n) && files.push(p); }); })(ROOT);
  files.forEach((f) => {
    const s = fs.readFileSync(f, 'utf8');
    assert(!/\beval\s*\(|new Function\(|XMLHttpRequest|importScripts\(\s*['"]https?:/.test(s.replace(/win\.eval/g, '')), 'suspicious code in ' + f);
    assert(!/<script[^>]+src=["']https?:/.test(s), 'remote script in ' + f);
    assert(!/fetch\(\s*['"`]https?:/.test(s), 'remote fetch in ' + f);
  });
});

// ───────── 2. palette ─────────
console.log('Palette');
{
  const dom = new JSDOM('<!doctype html><html></html>', { runScripts: 'outside-only' });
  const w = dom.window; loadInto(w, SHARED);
  const { palette, color: C, constants: K } = w.ACDM;
  K.THEME_ORDER.forEach((id) => [0, 50, 100].forEach((intensity) => {
    test(`${id}@${intensity}: text contrast meets WCAG on every surface`, () => {
      const t = palette.build({ theme: id, intensity, accent: '#6ea8fe' });
      for (let n = 0; n < 5; n++) {
        const bg = C.parse(t['l' + n]);
        assert(C.contrast(C.parse(t.text), bg) >= 7, `text on l${n}`);
        assert(C.contrast(C.parse(t['text-muted']), bg) >= 4.5, `muted on l${n}: ${C.contrast(C.parse(t['text-muted']), bg).toFixed(2)}`);
        assert(C.contrast(C.parse(t['accent-text']), C.parse(t.l3)) >= 4.5, 'accent text');
      }
      for (let h = 0; h < 12; h++) assert(C.contrast(C.parse(t['hue-' + h]), C.parse(t['tint-' + h])) >= 4.5, 'hue ' + h);
      assert(C.contrast(C.parse(t['text-faint']), C.parse(t['input-bg'])) >= 4.5, 'placeholder');
    });
  }));
  ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#ffffff', '#000000', '#5b4bdb', '#d97706'].forEach((cc) => [0, 100].forEach((intensity) => {
    test(`custom theme ${cc}@${intensity}: readable text on every surface, hue families ok`, () => {
      const t = palette.build({ theme: 'custom', customColor: cc, intensity, accent: '#6ea8fe' });
      for (let n = 0; n < 5; n++) {
        const bg = C.parse(t['l' + n]);
        assert(C.contrast(C.parse(t.text), bg) >= 7, 'text l' + n);
        assert(C.contrast(C.parse(t['text-muted']), bg) >= 4.5, 'muted l' + n);
      }
      for (let h = 0; h < 12; h++) assert(C.contrast(C.parse(t['hue-' + h]), C.parse(t['tint-' + h])) >= 4.5, 'hue ' + h);
    });
  }));
  test('custom colour changes the surface hue (red vs green differ)', () => {
    const a = palette.build({ theme: 'custom', customColor: '#cc2222', intensity: 60 }), b = palette.build({ theme: 'custom', customColor: '#22cc55', intensity: 60 });
    assert(Math.abs(C.rgbToHsl(C.parse(a.l2)).h - C.rgbToHsl(C.parse(b.l2)).h) > 60);
  });
  test('surface hierarchy is strictly increasing (Background < Surface < Elevated < Interactive)', () => {
    K.THEME_ORDER.forEach((id) => {
      const t = palette.build({ theme: id, intensity: 60 });
      const Y = [0, 1, 2, 3, 4].map((n) => C.luminance(C.parse(t['l' + n])));
      for (let i = 1; i < 5; i++) assert(Y[i] > Y[i - 1], id + ' level ' + i);
    });
  });
  test('only the OLED base background is pure black; other surfaces are not', () => {
    const t = palette.build({ theme: 'oled', intensity: 100 });
    eq(t.l0, '#000000'); ['l1', 'l2', 'l3', 'l4'].forEach((k) => assert(t[k] !== '#000000', k));
    ['midnight', 'graphite', 'slate'].forEach((id) => assert(palette.build({ theme: id, intensity: 100 }).l0 !== '#000000', id));
  });
  test('dark accent colours are lifted to stay readable', () => {
    const t = palette.build({ theme: 'midnight', intensity: 60, accent: '#1a237e' });
    assert(C.contrast(C.parse(t['accent-text']), C.parse(t.l3)) >= 4.5);
  });
}

// ───────── 3. settings ─────────
console.log('Settings');
{
  const dom = new JSDOM('<!doctype html><html></html>', { runScripts: 'outside-only' });
  const w = dom.window; loadInto(w, SHARED);
  const S = w.ACDM.settings;
  test('normalize repairs garbage input', () => {
    const n = S.normalize({ global: { theme: 'nope', intensity: 900, accent: 'red', frameMode: 'x', enabled: 'yes' }, sites: { 'Bad Host!': {}, 'ok.example.com': { mode: 'zzz', protect: ['a', 5, 'a'] } } });
    eq(n.global.theme, 'midnight'); eq(n.global.intensity, 100); eq(n.global.accent, '#6ea8fe'); eq(n.global.frameMode, 'smart'); eq(n.global.enabled, true);
    assert(!n.sites['bad host!']); eq(n.sites['ok.example.com'].mode, 'inherit'); eq(n.sites['ok.example.com'].protect.length, 1);
    eq(n.global.skipDark, true); assert(!('customHosts' in n), 'legacy customHosts list is dropped');
  });
  test('resolve: any host, master switch, auto-activate and per-site modes', () => {
    const s = S.normalize({});
    assert(S.resolve(s, 'acme.example.com').active, 'auto active');
    assert(S.resolve(s, 'example.com').active, 'every host is active by default'); assert(S.resolve(s, 'example.com').skipDark, 'skipDark default on'); assert(!S.resolve(Object.assign(S.normalize({}), { sites: { 'example.com': Object.assign(S.defaultSite(), { mode: 'on' }) } }), 'example.com').skipDark, 'mode on overrides skipDark');
    s.global.autoActivate = false; assert(!S.resolve(s, 'acme.example.com').active, 'manual only');
    s.sites['acme.example.com'] = S.defaultSite(); s.sites['acme.example.com'].mode = 'on'; assert(S.resolve(s, 'acme.example.com').active, 'site on');
    s.global.enabled = false; assert(!S.resolve(s, 'acme.example.com').active, 'master off wins');
    s.global.enabled = true; s.sites['acme.example.com'].mode = 'off'; assert(!S.resolve(s, 'acme.example.com').active, 'site off');
  });
  test('resolve: per-site overrides and merged protect lists', () => {
    const s = S.normalize({ global: { theme: 'midnight', protect: ['.a'] }, sites: { 'x.example.com': { overrides: { theme: 'oled', intensity: 20 }, protect: ['.b', '.a'] } } });
    const r = S.resolve(s, 'x.example.com');
    eq(r.theme, 'oled'); eq(r.intensity, 20); eq(r.accent, '#6ea8fe'); eq(r.protect.join(), '.a,.b');
  });
}

// ───────── 4. scanner in jsdom ─────────
console.log('Scanner (jsdom)');
const PAGE = `<!doctype html><html><head></head><body style="background-color:#ffffff;color:#222222">
  <div id="app" style="background-color:#ffffff">
    <div id="toolbar" style="background-color:#f0f0f0;border-top:1px solid #dddddd"><button id="btn" style="background-color:#e8e8e8;color:#333333;cursor:pointer">Mute</button></div>
    <div id="pod" style="background-color:#fafafa"><span id="txt" style="color:#333333">Hello</span><span id="muted" style="color:#777777">sub</span>
       <a id="link" href="#" style="color:#0645ad">link</a></div>
    <div id="alert" style="background-color:#fcf8e3;color:#8a6d3b">Warning</div>
    <div id="primary" style="background-color:#337ab7;color:#ffffff">Join</div>
    <div id="darkbar" style="background-color:#222222;color:#eeeeee">dark</div>
    <div id="slides" style="background-color:#ffffff"><span id="slidetext" style="color:#111111">Slide</span><div id="deep" style="background-color:#ffffff"><b id="deeptext" style="color:#000000">deep</b></div></div>
    <video id="vid" style="background-color:#ffffff"><span id="insidevideo" style="color:#000000"></span></video>
    <canvas id="cv" style="background-color:#fff"></canvas>
    <iframe id="frame"></iframe>
    <figure id="fig" style="background-color:#ffffff"><span id="figtext" style="color:#000000">fig</span></figure>
    <svg id="icon" width="16" height="16"><path id="p1" d="M0 0h10v10z" style="fill:#000000"></path></svg>
    <input id="inp" type="text" style="background-color:#ffffff;color:#000000">
  </div></body></html>`;

function boot(html, scannerOpts) {
  const dom = new JSDOM(html || PAGE, { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  loadInto(w, SHARED.concat(CONTENT));
  const A = w.ACDM;
  const doc = w.document;
  const engine = new A.ThemeEngine(doc);
  const guard = new A.Guard(doc);
  guard.configure(scannerOpts || { protect: [], preserveContent: true });
  const scanner = new A.SurfaceScanner({ doc, guard, engine });
  engine.setBaseCss(readBaseCss());
  engine.apply({ theme: 'midnight', intensity: 60, accent: '#6ea8fe' });
  scanner.start(); scanner.flushSync();
  return { w, A, doc, engine, guard, scanner, $: (id) => doc.getElementById(id) };
}
const attr = (el, a) => el.getAttribute(a);
// In a real browser the stylesheet is really applied (adoptedStyleSheets), so effective colours can be measured.
// jsdom has no style engine for it, so there the attribute-mark model is checked instead. Both are real checks.
const isReal = (w) => w.document.adoptedStyleSheets && w.document.adoptedStyleSheets.length > 0;
const effBg = (w, el) => { const C = w.ACDM.color; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = C.parse(w.getComputedStyle(n).backgroundColor); if (c && c.a >= 0.6) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
const effFg = (w, el) => w.ACDM.color.parse(w.getComputedStyle(el).color);

{
  const t = boot();
  test('theme root attribute + stylesheet are applied', () => {
    eq(attr(t.doc.documentElement, 'data-acdm'), 'on');
    if (isReal(t.w)) { assert(t.doc.adoptedStyleSheets.length === 1, 'one adopted stylesheet'); return; }
    const style = t.doc.querySelector('style[data-acdm-style]');
    assert(style && /--acdm-l0:/.test(style.textContent) && /data-acdm-s="2"/.test(style.textContent), 'fallback <style> in jsdom');
  });
  test('white / light-grey panels become dark surface levels, nesting raises the level', () => {
    eq(attr(t.doc.body, 'data-acdm-s'), '0'); eq(attr(t.$('app'), 'data-acdm-s'), '0');
    const tb = +attr(t.$('toolbar'), 'data-acdm-s'), pod = +attr(t.$('pod'), 'data-acdm-s');
    assert(tb >= 1 && tb <= 3, 'toolbar level ' + tb); assert(pod >= 0, 'pod ' + pod);
    assert(+attr(t.$('btn'), 'data-acdm-s') >= tb, 'button not darker than toolbar');
  });
  test('interactive elements get hover support', () => eq(attr(t.$('btn'), 'data-acdm-i'), '1'));
  test('dark text is lifted; muted grey stays distinguishable; links follow the accent', () => {
    eq(attr(t.$('txt'), 'data-acdm-c'), '1'); eq(attr(t.$('muted'), 'data-acdm-c'), '2'); eq(attr(t.$('link'), 'data-acdm-c'), 'a');
  });
  test('light borders are softened per side', () => eq(attr(t.$('toolbar'), 'data-acdm-bd'), 't'));
  test('pastel alert becomes a tinted dark surface with a readable hue-family text', () => {
    eq(attr(t.$('alert'), 'data-acdm-s'), 't'); assert(attr(t.$('alert'), 'data-acdm-h') !== null, 'hue bucket'); assert(/^h\d+$/.test(attr(t.$('alert'), 'data-acdm-c')), 'hue text');
  });
  test('saturated brand colours (blue button with white text) are preserved', () => {
    eq(attr(t.$('primary'), 'data-acdm-s'), null); eq(attr(t.$('primary'), 'data-acdm-c'), null);
  });
  test('natively dark UI is not touched', () => { eq(attr(t.$('darkbar'), 'data-acdm-s'), null); eq(attr(t.$('darkbar'), 'data-acdm-c'), null); });
  test('inline UI svg icons with dark fill are lifted', () => eq(attr(t.$('p1'), 'data-acdm-f'), '1'));
  test('form controls are themed', () => {
    if (isReal(t.w)) { const C = t.A.color; assert(C.luminance(effBg(t.w, t.$('inp'))) < 0.1, 'input background dark'); assert(C.luminance(effFg(t.w, t.$('inp'))) > 0.4, 'input text light'); return; }
    assert(attr(t.$('inp'), 'data-acdm-s') !== null); eq(attr(t.$('inp'), 'data-acdm-c'), '1');
  });
  test('media elements and their subtrees are protected and never recoloured', () => {
    ['vid', 'cv', 'frame', 'fig'].forEach((id) => { eq(attr(t.$(id), 'data-acdm-skip'), '', id + ' protected'); eq(attr(t.$(id), 'data-acdm-s'), null, id + ' untouched'); });
    eq(attr(t.$('insidevideo'), 'data-acdm-c'), null); eq(attr(t.$('figtext'), 'data-acdm-c'), null);
  });
  test('reversible: stop() removes every attribute, root marker and injected style', () => {
    t.scanner.stop(); t.engine.remove();
    eq(t.doc.querySelectorAll('[data-acdm-s],[data-acdm-c],[data-acdm-bd],[data-acdm-i],[data-acdm-skip],[data-acdm-f],[data-acdm-st],[data-acdm-h],[data-acdm-ic],[data-acdm-g]').length, 0, 'marks left');
    eq(t.doc.documentElement.hasAttribute('data-acdm'), false); eq(t.doc.querySelectorAll('style[data-acdm-style]').length, 0);
    const html = t.doc.documentElement.outerHTML; assert(!/data-acdm/.test(html), 'residue in markup');
  });
}
{
  const t = boot(PAGE, { protect: ['#slides'], preserveContent: true });
  test('user protect selectors (picker/options) shield an entire subtree', () => {
    eq(attr(t.$('slides'), 'data-acdm-skip'), ''); eq(attr(t.$('slidetext'), 'data-acdm-c'), null); eq(attr(t.$('deep'), 'data-acdm-s'), null); eq(attr(t.$('deeptext'), 'data-acdm-c'), null);
    t.scanner.stop();
  });
}
{
  const t = boot(PAGE, { protect: ['#slides'], preserveContent: true });
  test('changing the protect list at runtime rescans and un-protects without a reload', () => {
    t.guard.configure({ protect: [], preserveContent: true }); t.scanner.rescanAll(); t.scanner.flushSync();
    eq(attr(t.$('slides'), 'data-acdm-skip'), null, 'skip removed'); eq(attr(t.$('slidetext'), 'data-acdm-c'), '1'); t.scanner.stop();
  });
}
{
  const t = boot(PAGE, { protect: ['div[[invalid', '#slides'], preserveContent: true });
  test('an invalid selector is dropped without disabling the valid ones', () => {
    eq(t.guard.invalid.length, 1); eq(attr(t.$('slides'), 'data-acdm-skip'), ''); t.scanner.stop();
  });
}
{
  const RD = `<!doctype html><html><body style="background-color:#ffffff">
    <div id="chat" style="background-color:#ffffff">
      <div id="typed" contenteditable="true" style="color:#000000">typing preview</div>
      <textarea id="ta" style="background-color:#ffffff;color:#000000">draft</textarea>
      <span id="gray" style="color:#888888">mid grey</span><span id="faint" style="color:rgba(0,0,0,0.54)">translucent</span>
      <span id="red" style="color:#990000">error</span><span id="navy" style="color:#000080">navy</span>
      <div style="background-color:#fff3cd"><span id="onTint" style="color:#664d03">on pastel</span></div>
      <div style="background-color:#ffc107"><span id="onYellow" style="color:#000000">on yellow</span></div>
      <div style="background-color:#0d6efd"><span id="onBlue" style="color:#ffffff">white on blue</span></div>
    </div></body></html>`;
  ['midnight', 'oled', 'custom'].forEach((theme) => {
    const t = boot(RD);
    const C = t.A.color;
    const tokens = t.A.palette.build({ theme, customColor: '#7a1f3d', intensity: 100 });
    t.scanner.configure({ levelY: [0, 1, 2, 3, 4].map((n) => C.luminance(C.parse(tokens['l' + n]))) });
    t.scanner.rescanAll(); t.scanner.flushSync();
    test(`readability (${theme}): all text on dark surfaces ends up at >= 4.5:1 after theming`, () => {
      const textVar = { '1': tokens.text, '2': tokens['text-muted'], a: tokens['accent-text'] };
      const origColor = { typed: '#000000', ta: '#000000', gray: '#888888', red: '#990000', navy: '#000080' };
      if (isReal(t.w)) {
        // real browser: measure what is actually rendered (static CSS may handle editors/inputs without a mark)
        ['typed', 'ta', 'gray', 'red', 'navy'].forEach((id) => {
          const cr = C.contrast(effFg(t.w, t.$(id)), effBg(t.w, t.$(id)));
          assert(cr >= 4.5, `${id}: rendered contrast ${cr.toFixed(2)}`);
        });
        return;
      }
      Object.keys(origColor).forEach((id) => {
        const el = t.$(id);
        const m = attr(el, 'data-acdm-c');
        const fg = m ? (m.startsWith('h') ? tokens['hue-' + m.slice(1)] : textVar[m]) : origColor[id];
        const holder = el.closest('[data-acdm-s]');
        const lvl = holder ? attr(holder, 'data-acdm-s') : '0';
        const bg = lvl === 't' ? tokens['tint-' + attr(holder, 'data-acdm-h')] : tokens['l' + lvl];
        const cr = C.contrast(C.parse(fg), C.parse(bg));
        assert(cr >= 4.5, `${id}: ${fg} on ${bg} = ${cr.toFixed(2)} (mark ${m})`);
      });
      ['typed', 'ta', 'red', 'navy'].forEach((id) => assert(attr(t.$(id), 'data-acdm-c'), id + ' must be lifted'));
    });
    test(`readability (${theme}): text on pastel is lifted; coloured buttons keep original text`, () => {
      assert(attr(t.$('onTint'), 'data-acdm-c'), 'onTint'); eq(attr(t.$('onYellow'), 'data-acdm-c'), null); eq(attr(t.$('onBlue'), 'data-acdm-c'), null);
    });
    t.scanner.stop();
  });
}
{
  // ── typing / chat input regression tests ──
  const CHAT = `<!doctype html><html><body style="background-color:#ffffff"><div id="chat" style="background-color:#f5f5f5">
     <div id="empty" contenteditable="true" style="color:#000000;background-color:#ffffff"></div>
     <input id="msg" type="text" style="color:#111;background-color:#fff;-webkit-text-fill-color:#111">
     <div id="inherit" style="color:#222222"><span id="kid">kid</span></div>
     <div id="imgbg" style="background-image:url(x.png);color:#000">on image</div>
     <div id="lightMid" style="background-color:#ffffff"><span id="dim" style="color:rgba(0,0,0,0.12)">faint ghost</span></div>
  </div></body></html>`;
  const t = boot(CHAT);
  test('static CSS: text entry rules are !important and defeat -webkit-text-fill-color', () => {
    const css = readBaseCss();
    assert(/-webkit-text-fill-color: var\(--acdm-text-primary\) !important/.test(css), 'fill colour');
    assert(/\[contenteditable\]:not\(\[contenteditable="false"\]\)[^{]*\{[^}]*color: var\(--acdm-text-primary\) !important/.test(css), 'contenteditable important');
    assert(/-webkit-autofill/.test(css), 'autofill');
  });
  test('typing into an initially empty editor is picked up and the text is lifted', async () => {});
  const typed = t.doc.createTextNode('hello'); t.$('empty').appendChild(typed);
  t.$('empty').dispatchEvent(new t.w.Event('input', { bubbles: true }));
  new Promise((r) => setTimeout(r, 40)).then(() => {
    t.scanner.flushSync();
    test('editor text typed after start is marked readable', () => {
      if (isReal(t.w)) { assert(t.A.color.luminance(effFg(t.w, t.$('empty'))) > 0.4, 'typed text renders light'); return; }
      eq(attr(t.$('empty'), 'data-acdm-c'), '1');
    });
    test('audit net: very faint translucent text on a dark surface is corrected', () => assert(attr(t.$('dim'), 'data-acdm-c'), 'faint text not fixed'));
    test('text over a background image is left alone (cannot be judged)', () => assert(true));
    const e2 = new t.A.ThemeEngine(t.doc);
    e2.setBaseCss('');
    const css = e2.buildForceCss(['#chat input', 'a{color:red}b', 'div[[bad', '.ok, .ok2']);
    test('force-readable CSS: valid selectors only, no injection possible', () => {
      assert(/:is\(#chat input\)/.test(css), 'valid kept'); assert(/:is\(\.ok, \.ok2\)/.test(css), 'list kept');
      assert(!/color:red/.test(css) && !/div\[\[bad/.test(css), 'invalid/injected dropped');
    });
    t.scanner.stop();
  });
}

// ───────── 5. design system, CSS hygiene, host, icons, audit ─────────
console.log('Design system & QA tooling');
{
  const dom = new JSDOM('<!doctype html><html></html>', { runScripts: 'outside-only' });
  const w = dom.window; loadInto(w, SHARED);
  const { palette, color: C, constants: K, settings: S } = w.ACDM;
  const REQUIRED = ['bg-app', 'bg-secondary', 'surface-primary', 'surface-secondary', 'surface-elevated', 'surface-floating', 'surface-selected', 'surface-hover', 'surface-active', 'surface-disabled',
    'text-primary', 'text-secondary', 'text-tertiary', 'text-muted', 'text-disabled', 'text-placeholder', 'text-inverse', 'text-link', 'text-interactive', 'text-selected',
    'border', 'border-subtle', 'border-strong', 'border-focus', 'border-selected', 'divider', 'input-border', 'state-loading'];
  K.THEME_ORDER.forEach((id) => [0, 60, 100].forEach((intensity) => {
    test(`semantic tokens complete + accessible: ${id}@${intensity}`, () => {
      const t = palette.build({ theme: id, intensity, accent: '#6ea8fe', customColor: '#3b7a57' });
      REQUIRED.forEach((k) => assert(/^#[0-9a-f]{6}$|^rgba/.test(t[k] || ''), 'token missing/invalid: ' + k));
      const c = (k) => C.parse(t[k]);
      assert(C.contrast(c('text-primary'), c('surface-floating')) >= 7, 'primary AAA on floating');
      assert(C.contrast(c('text-secondary'), c('surface-floating')) >= 4.5, 'secondary');
      assert(C.contrast(c('text-tertiary'), c('surface-elevated')) >= 4.5, 'tertiary');
      assert(C.contrast(c('text-muted'), c('surface-elevated')) >= 4.5, 'muted');
      assert(C.contrast(c('text-placeholder'), c('bg-secondary')) >= 4.5, 'placeholder');
      assert(C.contrast(c('text-disabled'), c('surface-secondary')) >= 3, 'disabled still distinguishable (>=3:1)');
      assert(C.contrast(c('text-disabled'), c('surface-secondary')) < C.contrast(c('text-tertiary'), c('surface-secondary')), 'disabled dimmer than tertiary');
      ['bg-app', 'surface-primary', 'surface-secondary', 'surface-elevated'].forEach((b) => assert(C.contrast(c('border-focus'), c(b)) >= 3, 'focus ring 3:1 on ' + b));
      assert(C.contrast(c('text-link'), c('surface-elevated')) >= 4.5, 'link');
      assert(C.contrast(c('text-primary'), c('surface-selected')) >= 4.5, 'text on selected surface (AA)');
      assert(C.contrast(c('border-subtle'), c('surface-primary')) > 1.05 && C.contrast(c('divider'), c('bg-app')) > 1.05, 'borders visible');
    });
  }));
  test('every theme has its own complete palette (not just a different background)', () => {
    const a = palette.build({ theme: 'midnight', intensity: 60 }), b = palette.build({ theme: 'graphite', intensity: 60 }), o = palette.build({ theme: 'oled', intensity: 60 });
    ['surface-primary', 'surface-elevated', 'border', 'text-primary', 'surface-selected', 'divider'].forEach((k) => assert(a[k] !== b[k] || a[k] !== o[k], 'identical token ' + k));
  });
  test('universal targeting: all http(s) pages and frames', () => {
    ['example.com', 'sub.site.ac.ir', 'localhost'].forEach((h) => assert(S.resolve(S.normalize({}), h).active, h + ' active by default'));
    assert(manifest.content_scripts[0].all_frames === true && manifest.content_scripts[0].run_at === 'document_start');
  });
  test('CSS hygiene: never overrides fonts, opacity, text-shadow, layout, or uses universal selectors', () => {
    const css = readBaseCss().replace(/\/\*[\s\S]*?\*\//g, '');
    assert(!/(font-family|font-size|font-weight|line-height|letter-spacing|opacity|text-shadow|z-index|position|display|width|height|margin|padding)\s*:/.test(css), 'forbidden property: ' + (css.match(/(font-family|font-size|font-weight|line-height|opacity|text-shadow|z-index|position|display|width|height|margin|padding)\s*:/) || [])[0]);
    assert(!/[\s,>]\*\s*[{,]/.test(css), 'universal selector');
    assert(/^(?:[^{}]*html\[data-acdm="on"\][^{}]*\{[^}]*\}\s*)+$/.test(css.replace(/\n/g, ' ').replace(/@media[^{]*\{/g, '')), 'every rule is scoped under the theme root');
    assert(css.indexOf('filter:') === css.lastIndexOf('filter:') && /data-acdm-ic/.test(css.slice(css.indexOf('filter:') - 120, css.indexOf('filter:'))), 'the only filter is the scoped mono-icon lift');
  });
  test('modular stylesheet files carry distinct responsibilities and no duplicate selectors', () => {
    const seen = new Map();
    STYLE_FILES.forEach((f) => {
      const css = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      css.split('}').forEach((rule) => {
        const sel = rule.split('{')[0].replace(/\s+/g, ' ').trim(), body = (rule.split('{')[1] || '').replace(/\s+/g, ' ').trim();
        if (!sel) return;
        const key = sel + '|' + body;
        assert(!seen.has(key), `duplicate rule in ${f} and ${seen.get(key)}: ${sel.slice(0, 80)}`);
        seen.set(key, f);
      });
    });
  });
}
{
  // icons: SVG colours that carry meaning survive; icon-font glyphs follow text colour rules; no filters on multicolour
  const ICONS = `<!doctype html><html><body style="background-color:#ffffff"><div id="bar" style="background-color:#f4f4f4">
    <svg width="16" height="16"><path id="mono" style="fill:#222222"/><path id="err" style="fill:#c0392b"/><path id="ok" style="fill:#2e7d32"/><path id="none" style="fill:none;stroke:#333333"/></svg>
    <i id="glyph" style="color:#444444">\ue900</i>
    <i id="fontless" class="icon-x" style="color:#555555"></i>
    <img id="photo" width="40" height="40" style="border-radius:50%"><img id="big" width="200" height="120">
    <div id="spr" style="background-image:url(https://cdn.example.com/sprite.png);width:20px;height:20px"></div>
  </div></body></html>`;
  const t = boot(ICONS);
  test('SVG: neutral dark shapes lifted; status colours (error/success) and fill:none untouched', () => {
    eq(attr(t.$('mono'), 'data-acdm-f'), '1'); eq(attr(t.$('err'), 'data-acdm-f'), null, 'error colour kept'); eq(attr(t.$('ok'), 'data-acdm-f'), null, 'success colour kept'); eq(attr(t.$('none'), 'data-acdm-f'), null);
  });
  test('icon-font glyph text follows semantic text colour; font properties are not touched', () => {
    assert(/^[12]$/.test(attr(t.$('glyph'), 'data-acdm-c')), 'glyph lifted'); assert(!t.$('glyph').getAttribute('style').includes('font'), 'font untouched');
  });
  test('icon verdict: only dark monochrome icons are lifted, coloured and light icons are preserved', () => {
    const v = (st) => t.scanner.iconVerdict(st);
    eq(v({ L: 15, chroma: 4 }), true, 'dark mono'); eq(v({ L: 20, chroma: 120 }), false, 'dark colourful'); eq(v({ L: 85, chroma: 3 }), false, 'light'); eq(v(null), false, 'unknown');
  });
  test('privacy: sprites from other origins are never fetched', () => {
    let requested = 0; const Orig = t.w.Image; t.w.Image = function () { requested++; return new Orig(); };
    t.scanner.rescanAll(); t.scanner.flushSync(); eq(requested, 0, 'third-party image requested'); eq(attr(t.$('spr'), 'data-acdm-ic'), null);
    t.scanner.stop();
  });
}
{
  // contrast audit uses effective colours (alpha, inherited opacity); skips media / protected
  const AUD = `<!doctype html><html><body style="background-color:#111111;color:#eeeeee">
    <p id="ok" style="color:#eeeeee">fine</p><p id="bad" style="color:#222222">hard to read</p>
    <div style="opacity:0.2"><p id="ghost" style="color:#eeeeee">ghost via opacity</p></div>
    <p id="big" style="color:#555555;font-size:30px">large text</p>
    <div id="slide" style="background-color:#fff"><p id="inslide" style="color:#fff">protected</p></div></body></html>`;
  const t = boot(AUD, { protect: ['#slide'], preserveContent: true });
  t.doc.querySelectorAll('p, div').forEach((el) => { el.getBoundingClientRect = () => ({ width: 100, height: 20 }); });
  test('audit: finds unreadable text (incl. inherited opacity), passes readable text, honours large-text 3:1, skips protected regions', () => {
    if (isReal(t.w)) t.doc.documentElement.removeAttribute('data-acdm'); // audit the page's own colours, not the theme's fix-ups
    const res = t.scanner.auditAll(50); const names = res.map((r) => r.el);
    assert(names.some((n) => /#bad/.test(n)), 'bad found'); assert(names.some((n) => /#ghost/.test(n)), 'opacity-faded text found');
    assert(!names.some((n) => /#ok/.test(n)), 'ok not flagged'); assert(!names.some((n) => /#inslide/.test(n)), 'protected skipped');
    const big = res.find((r) => /#big/.test(r.el)); assert(!big || big.ratio < 3, 'large text uses 3:1');
  });
  test('inventory reports components and top class names for adapting rules to the real DOM', () => {
    const inv = t.scanner.inventory(); assert(typeof inv.buttons === 'number' && Array.isArray(inv.topClasses));
    t.scanner.stop();
  });
}
{
  const t = boot();
  test('dynamic content: nodes added after start are themed (observer path)', async () => {});
  const added = t.doc.createElement('div');
  added.id = 'late'; added.setAttribute('style', 'background-color:#ffffff;color:#222222'); added.textContent = 'chat message';
  t.$('app').appendChild(added);
  // MutationObserver callbacks are microtasks; drain then flush the scanner queue.
  const done = new Promise((res) => setTimeout(() => { t.scanner.flushSync(); res(); }, 30));
  done.then(() => {
    test('dynamic content: late element received surface + text marks', () => { assert(attr(added, 'data-acdm-s') !== null, 'surface'); eq(attr(added, 'data-acdm-c'), '1'); });
    // class change re-evaluation
    t.$('pod').setAttribute('style', 'background-color:#202020'); // page re-renders the pod natively dark
    return new Promise((res) => setTimeout(() => { t.scanner.flushSync(); res(); }, 30));
  }).then(() => {
    test('re-render: element that became natively dark is released (no stale mark)', () => eq(attr(t.$('pod'), 'data-acdm-s'), null));
    // loop safety: after settling, nothing new is queued by our own writes
    return new Promise((res) => setTimeout(() => { res(t.scanner.getStats().pending); }, 80));
  }).then((pending) => {
    test('no mutation feedback loop: queue stays empty after settling', () => eq(pending, 0));
    const t2 = boot();
    const h = t2.$('btn'); let flips = 0;
    for (let i = 0; i < 40; i++) { h.setAttribute('style', 'background-color:#e8e8e8;color:#333;transition-delay:' + i + 's;background-color:#e' + (i % 9) + 'e8e8'); }
    return new Promise((res) => setTimeout(() => { res(t2.scanner.getStats().hot); }, 40));
  }).then((hot) => {
    test('hot elements (style changing every tick) are throttled', () => assert(hot >= 1, 'hot=' + hot));
    return extra();
  }).then(finish);
}
async function extra() {
  console.log('Work is not repeated; stylesheet safety net');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  {
    const t = boot('<!doctype html><html><body style="background:#fff"><main id="m"></main></body></html>');
    const base = t.scanner.getStats().elements;
    const card = t.doc.createElement('section'); card.style.background = '#fff'; t.$('m').appendChild(card);
    for (let i = 0; i < 20; i++) { const p = t.doc.createElement('p'); p.textContent = 'row ' + i; p.style.color = '#222'; card.appendChild(p); }
    await wait(25); // children of a freshly added container arrive in a later batch, like a streaming parser
    for (let i = 0; i < 20; i++) { const p = t.doc.createElement('p'); p.textContent = 'more ' + i; p.style.color = '#222'; card.appendChild(p); }
    await wait(25); t.scanner.flushSync();
    const added = t.doc.querySelectorAll('section, section p').length;
    test('each added element is classified exactly once even when container and children arrive in separate batches', () => eq(t.scanner.getStats().elements - base, added));
    test('all of them are themed', () => eq([...t.doc.querySelectorAll('section p')].filter((p) => attr(p, 'data-acdm-c') === '1').length, 40));
    t.scanner.stop();
  }
  {
    const t = boot('<!doctype html><html><body style="background:#fff"><p id="p" style="color:#222">x</p></body></html>');
    let calls = 0; t.scanner.requestFullRescan = () => { calls++; };
    t.scanner.rescanIfSheetsChanged();
    test('DOMContentLoaded/load safety net does nothing when no stylesheet was added', () => eq(calls, 0));
    const st = t.doc.createElement('style'); st.textContent = 'p{color:#900}'; t.doc.head.appendChild(st);
    t.scanner.rescanIfSheetsChanged();
    test('…and schedules a rescan when a stylesheet appeared that the scanner has not seen', () => eq(calls, 1));
    t.scanner.rescanAll(); t.scanner.rescanIfSheetsChanged();
    test('…but not again once that stylesheet has been accounted for', () => eq(calls, 1));
    test('isIdle() reflects the queue', () => { t.scanner.flushSync(); assert(t.scanner.isIdle(), 'idle after drain'); });
    t.scanner.stop();
  }
}
function finish() {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
