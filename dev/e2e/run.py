#!/usr/bin/env python3
"""
Browser end-to-end test: runs the REAL content scripts + stylesheets inside a real Chromium page.

Why a shim? Playwright cannot reliably load unpacked extensions in headless CI, so this harness injects the
extension's content scripts (in manifest order, at document start) together with a tiny in-memory `chrome.*`
shim (storage + runtime.sendMessage that serves the stylesheet bundle). Rendering, getComputedStyle, shadow DOM,
MutationObserver, adoptedStyleSheets etc. are all real. What it does NOT cover: the popup/options UI wiring in a
real extension context, the service worker, and the real toolbar/permission UX — test those by hand with
"Load unpacked" (see CONTRIBUTING.md).

Usage:  pip install playwright && playwright install chromium && python dev/e2e/run.py [--screenshots]
Env:    CHROME_PATH=/path/to/chrome  (optional, otherwise Playwright's bundled Chromium)
"""
import asyncio, functools, http.server, json, os, sys, threading, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.abspath(os.path.join(HERE, '..', '..', 'extension'))
DOCS = os.path.abspath(os.path.join(HERE, '..', '..', 'docs'))
PORT = 8765
rd = lambda f: open(os.path.join(EXT, f), encoding='utf8').read()
manifest = json.loads(rd('manifest.json'))
CSS = '\n'.join(rd(f) for f in ['styles/surfaces.css', 'styles/typography.css', 'styles/icons.css', 'styles/components.css', 'styles/interactive-states.css', 'styles/content-protection.css'])
RAW = '\n'.join(rd(f) for f in manifest['content_scripts'][0]['js'])
# Chrome guarantees <html> exists at document_start for content scripts; add_init_script does not, so wait for it.
SRC = "(function(){const run=()=>{" + RAW + "\n};if(document.documentElement)run();else{const o=new MutationObserver(()=>{if(document.documentElement){o.disconnect();run()}});o.observe(document,{childList:true})}})();"

def shim(settings, get_delay=0, css_delay=0):
    # chrome.dom.openOrClosedShadowRoot is emulated by remembering every root created through attachShadow, which is
    # exactly the capability the real API gives an extension (closed roots included).
    return ('(()=>{const L=[];const store={"acdm.settings":%s};const sleep=(ms)=>ms?new Promise(r=>setTimeout(r,ms)):Promise.resolve();'
            'const cr=new WeakMap();const oa=Element.prototype.attachShadow;Element.prototype.attachShadow=function(i){const r=oa.call(this,i);cr.set(this,r);return r};'
            'window.chrome={dom:{openOrClosedShadowRoot:(el)=>cr.get(el)||null},'
            'runtime:{id:"test",sendMessage:async(m)=>{if(m&&m.type==="acdm:get-css"){await sleep(%d);return {css:%s}}return {}},onMessage:{addListener(){}}},'
            'storage:{local:{get:async(k)=>{await sleep(%d);return {[k]:store[k]}},set:async(o)=>{Object.assign(store,o);const k=Object.keys(o)[0];L.forEach(f=>f({[k]:{newValue:o[k]}},"local"))}},'
            'onChanged:{addListener:f=>L.push(f),removeListener(){}}}};})();') % (json.dumps(settings), css_delay, json.dumps(CSS), get_delay)

# Samples what would be painted on every animation frame: flags frames where the page is visible AND light.
FLASH = """(()=>{window.__flash={frames:0,bad:0,hidden:0};const lum=(c)=>{const m=(c.match(/[\\d.]+/g)||[255,255,255,1]).map(Number);const f=v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)};return {y:.2126*f(m[0])+.7152*f(m[1])+.0722*f(m[2]),a:m.length>3?m[3]:1}};
const tick=()=>{const b=document.body;if(b){const cs=getComputedStyle(b);window.__flash.frames++;if(cs.visibility==='hidden')window.__flash.hidden++;else{let l=lum(cs.backgroundColor);if(l.a<.5)l=lum(getComputedStyle(document.documentElement).backgroundColor);if(l.a<.5)l={y:1};if(l.y>.5)window.__flash.bad++}}requestAnimationFrame(tick)};requestAnimationFrame(tick)})();"""
# Counts View Transition calls without changing their behaviour.
VT = "(()=>{window.__vt=0;const o=Document.prototype.startViewTransition;if(o)Document.prototype.startViewTransition=function(cb){window.__vt++;return o.call(this,cb)}})();"

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(HERE, 'fixtures'))
handler.log_message = lambda *a: None
http.server.ThreadingHTTPServer.allow_reuse_address = True
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler).serve_forever, daemon=True).start()

passed = failed = 0
def check(name, cond, detail=''):
    global passed, failed
    if cond: passed += 1; print('  ✓', name)
    else: failed += 1; print('  ✗', name, detail)

async def page(browser, name, settings=None, wait=2.5, get_delay=0, css_delay=0, extension=True, init=(), ctx_kw=None):
    ctx = await browser.new_context(viewport={'width': 1000, 'height': 900}, **(ctx_kw or {}))
    pg = await ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    for code in init: await pg.add_init_script(code)
    if extension:
        await pg.add_init_script(shim(settings or {}, get_delay, css_delay)); await pg.add_init_script(SRC)
    await pg.goto(f'http://127.0.0.1:{PORT}/{name}'); await asyncio.sleep(wait)
    return ctx, pg, errs

LUM = '''(c)=>{const m=c.match(/[\\d.]+/g).map(Number);const f=v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4)};return .2126*f(m[0])+.7152*f(m[1])+.0722*f(m[2])}'''

async def main():
    shots = '--screenshots' in sys.argv
    async with async_playwright() as p:
        kw = {'executable_path': os.environ['CHROME_PATH']} if os.environ.get('CHROME_PATH') else {}
        b = await p.chromium.launch(args=['--no-sandbox'], **kw)

        print('Light page is themed')
        ctx, pg, errs = await page(b, 'light.html')
        r = await pg.evaluate('''(LUM)=>{const lum=eval(LUM);const g=(s)=>getComputedStyle(document.querySelector(s));
          const sh=document.getElementById('host').shadowRoot.getElementById('inner');
          return {root:document.documentElement.getAttribute('data-acdm'),body:lum(g('body').backgroundColor),card:lum(g('.card').backgroundColor),
            header:lum(g('header').backgroundColor),ta:lum(g('#ta').backgroundColor),taText:lum(g('#ta').color),th:lum(g('th').backgroundColor),
            pre:lum(g('pre').backgroundColor),shadow:lum(getComputedStyle(sh).backgroundColor),shadowText:lum(getComputedStyle(sh).color),
            link:lum(g('nav a').color),cv:g('#cv').backgroundColor,vid:g('#vid').backgroundColor,photo:g('#photo').filter,heroImg:g('.hero').backgroundImage,
            svg:lum(getComputedStyle(document.querySelector('svg path')).fill)}}''', LUM)
        check('root marker set', r['root'] == 'on')
        for k in ['body', 'card', 'header', 'ta', 'th', 'pre', 'shadow']: check(f'{k} background is dark', r[k] < 0.1, r[k])
        check('text inputs are readable (light text)', r['taText'] > 0.5)
        check('shadow DOM text is light', r['shadowText'] > 0.5)
        check('links are light', r['link'] > 0.2)
        check('black SVG icon is lifted', r['svg'] > 0.4, r['svg'])
        check('canvas untouched', r['cv'] == 'rgb(255, 255, 255)')
        check('video untouched', r['vid'] == 'rgb(255, 255, 255)')
        check('photo untouched (no filter)', r['photo'] == 'none')
        check('background-image hero preserved', 'data:image/svg' in r['heroImg'])
        check('no page errors', not errs, errs[:2])
        if shots:
            os.makedirs(DOCS, exist_ok=True); await pg.screenshot(path=os.path.join(DOCS, 'after.png'))
        await ctx.close()

        if shots:
            ctx, pg, _ = await page(b, 'light.html', {'global': {'enabled': False}}, 1)
            await pg.screenshot(path=os.path.join(DOCS, 'before.png')); await ctx.close()

        print('Sites that are already dark')
        ctx, pg, errs = await page(b, 'dark.html')
        check('native dark page is released', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") is None)
        await ctx.close()
        ctx, pg, errs = await page(b, 'dark.html', {'global': {'skipDark': False}})
        check('skipDark=false still themes it', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        await ctx.close()
        ctx, pg, errs = await page(b, 'dark.html', {'sites': {'127.0.0.1': {'mode': 'on'}}})
        check('per-site mode "on" forces the theme', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        await ctx.close()

        print('Reversibility')
        ctx, pg, errs = await page(b, 'light.html', {'global': {'enabled': False}})
        res = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'),document.querySelectorAll('[data-acdm-s],[data-acdm-c]').length,document.adoptedStyleSheets.length]")
        check('master switch off leaves no trace', res == [None, 0, 0], res)
        await ctx.close()
        ctx, pg, errs = await page(b, 'light.html')
        await pg.evaluate("chrome.storage.local.set({'acdm.settings':{global:{enabled:false}}})"); await asyncio.sleep(1)
        res = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'),document.querySelectorAll('[data-acdm-s],[data-acdm-c],[data-acdm-bd]').length,document.adoptedStyleSheets.length,document.getElementById('host').shadowRoot.adoptedStyleSheets.length,getComputedStyle(document.body).backgroundColor]")
        check('live switch off removes everything (incl. shadow roots)', res == [None, 0, 0, 0, 'rgb(255, 255, 255)'], res)
        await pg.evaluate("chrome.storage.local.set({'acdm.settings':{global:{enabled:true}}})"); await asyncio.sleep(1)
        await pg.evaluate("document.body.insertAdjacentHTML('beforeend','<div id=late style=\"background:#fff;color:#000;padding:10px\">late</div>')"); await asyncio.sleep(1)
        lum = await pg.evaluate(f"({LUM})(getComputedStyle(document.getElementById('late')).backgroundColor)")
        check('content added later is themed', lum < 0.1, lum)
        await ctx.close()

        print('SPA navigation and dynamic routes')
        ctx, pg, errs = await page(b, 'spa.html', wait=1.5)
        bgl = lambda sel: f"({LUM})(getComputedStyle(document.querySelector('{sel}')).backgroundColor)"
        check('initial route is themed', await pg.evaluate(bgl('#home-panel')) < 0.1)
        await pg.click('#go-list'); await asyncio.sleep(1)
        check('route change: 40 new rows are themed (history.pushState swap)', await pg.evaluate("[...document.querySelectorAll('.row')].every(e=>(" + LUM + ")(getComputedStyle(e).backgroundColor)<0.1)"))
        check('URL changed without reload (still one document, theme root intact)', 'route=list' in pg.url and await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        await pg.click('#go-shadow'); await asyncio.sleep(1)
        lum = await pg.evaluate("(" + LUM + ")(getComputedStyle(document.getElementById('sh').shadowRoot.getElementById('si')).backgroundColor)")
        check('shadow root attached by a later route is themed', lum < 0.1, lum)
        await pg.click('#go-native'); await asyncio.sleep(1.5)
        nd = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'), document.adoptedStyleSheets.length, document.querySelectorAll('[data-acdm-s],[data-acdm-c]').length]")
        check('SPA route that renders its own dark design releases the theme (re-detected without a reload)', nd == [None, 0, 0], nd)
        await pg.evaluate("go('home')"); await asyncio.sleep(1.8)
        back = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'), (" + LUM + ")(getComputedStyle(document.querySelector('#home-panel')).backgroundColor)]")
        check('navigating back to a light route themes the page again', back[0] == 'on' and back[1] < 0.1, back)
        for _ in range(3):
            await pg.evaluate("go('native')"); await asyncio.sleep(0.9); await pg.evaluate("go('home')"); await asyncio.sleep(0.9)
        end = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'), (" + LUM + ")(getComputedStyle(document.querySelector('#home-panel')).backgroundColor)]")
        check('repeated light/dark route flips end in the correct state (no flapping, no stuck state)', end[0] == 'on' and end[1] < 0.1, end)
        check('no page errors during SPA navigation', not errs, errs[:2])
        await ctx.close()

        print('Shadow roots: closed (extension API) and attached late')
        ctx, pg, errs = await page(b, 'late.html', wait=5.5)
        r = await pg.evaluate("""(LUM)=>{const f=eval(LUM);const cs=(n)=>getComputedStyle(n);
          const ci=window.__cr.getElementById('ci'),li=document.getElementById('lc').shadowRoot.getElementById('li');
          return {closedBg:f(cs(ci).backgroundColor),closedFg:f(cs(ci).color),lateBg:f(cs(li).backgroundColor),lateFg:f(cs(li).color)}}""", LUM)
        check('closed shadow root is themed (via chrome.dom.openOrClosedShadowRoot)', r['closedBg'] < 0.1 and r['closedFg'] > 0.5, r)
        check('shadow root attached 2.5 s after the element was created is found by the follow-up sweeps', r['lateBg'] < 0.1 and r['lateFg'] > 0.5, r)
        check('no page errors with closed/late roots', not errs, errs[:2])
        await ctx.close()

        print('Work is not repeated')
        ctx, pg, errs = await page(b, 'big.html', wait=3)
        r = await pg.evaluate("({dom:document.querySelectorAll('*').length,done:__acdm.stats().stats.elements})")
        print(f'    (info) 10k page: DOM elements {r["dom"]}, scanner classifications {r["done"]} (ratio {r["done"]/r["dom"]:.2f})')
        check('each element is classified about once on first load (ratio <= 1.15; was ~1.2 with two extra full rescans)', r['done'] <= r['dom'] * 1.15, r)
        await ctx.close()

        print('First paint: no white flash')
        # realistic start-up latency: 5 ms storage read, 150 ms service-worker cold start for the stylesheet
        ctx, pg, errs = await page(b, 'light.html', wait=1.5, get_delay=5, css_delay=150, init=[FLASH])
        f = await pg.evaluate('window.__flash'); held = await pg.evaluate("[getComputedStyle(document.body).visibility, document.adoptedStyleSheets.length, document.documentElement.getAttribute('data-acdm')]")
        print(f'    (info) frames sampled {f["frames"]}, hidden-by-hold {f["hidden"]}, visible-and-light {f["bad"]}')
        # The only frame that can still be light is the one painted before chrome.storage answers (the decision is not
        # known yet); with a 150 ms service-worker start-up and no hold this used to be ~12 frames.
        check('with a slow service worker at most one frame (the one before settings are read) is painted visible-and-light', f['bad'] <= 1, f)
        check('the hold really engaged (body hidden for some frames) and was released afterwards', f['hidden'] > 0 and held == ['visible', 1, 'on'], (f, held))
        await ctx.close()
        ctx, pg, _ = await page(b, 'light.html', wait=1.5, extension=False, init=[FLASH])
        base = await pg.evaluate('window.__flash')
        check('control: the same sampler flags the unthemed light page on many frames (so the low count above is meaningful)', base['bad'] > 3, base)
        await ctx.close()
        ctx, pg, errs = await page(b, 'light.html', wait=0.8, css_delay=3000, init=[FLASH])
        vis = await pg.evaluate("[getComputedStyle(document.body).visibility, document.adoptedStyleSheets.length]")
        check('failsafe: if the stylesheet never arrives the page is shown after the hold limit (never a blank page)', vis[0] == 'visible' and vis[1] == 0, vis)
        await asyncio.sleep(3)
        check('…and it is themed as soon as the stylesheet does arrive', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        await ctx.close()
        ctx, pg, errs = await page(b, 'light.html', {'global': {'enabled': False}}, wait=1, css_delay=150, init=[FLASH])
        f = await pg.evaluate('window.__flash')
        check('a disabled extension never hides or touches the page', f['hidden'] == 0 and await pg.evaluate("document.adoptedStyleSheets.length") == 0, f)
        await ctx.close()

        print('Live changes cross-fade (View Transitions)')
        set_js = lambda obj: "chrome.storage.local.set({'acdm.settings':" + json.dumps(obj) + "})"
        tok = "getComputedStyle(document.documentElement).getPropertyValue('--acdm-l0').trim()"
        ctx, pg, errs = await page(b, 'light.html', wait=1.2, init=[VT])
        before = await pg.evaluate(tok)
        await pg.evaluate(set_js({'global': {'theme': 'graphite'}})); await asyncio.sleep(1.2)
        after, vt = await pg.evaluate(tok), await pg.evaluate('window.__vt')
        check('a discrete theme change is cross-faded and fully applied', after != before and vt == 1, (before, after, vt))
        for i in (10, 25, 40): await pg.evaluate(set_js({'global': {'theme': 'graphite', 'intensity': i}})); await asyncio.sleep(0.03)
        await asyncio.sleep(1.2)
        got, vt2 = await pg.evaluate(tok), await pg.evaluate('window.__vt')
        ctx2, pg2, _ = await page(b, 'light.html', {'global': {'theme': 'graphite', 'intensity': 40}}, wait=1.2)
        want = await pg2.evaluate(tok); await ctx2.close()
        check('rapid changes (slider drag) never end in a stale state: final tokens equal a fresh load with the same settings', got == want, (got, want))
        check('…and are not each animated (<= 1 extra transition)', vt2 - vt <= 1, vt2 - vt)
        await pg.evaluate(set_js({'global': {'enabled': False}})); await asyncio.sleep(1.5)
        res = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'),document.querySelectorAll('[data-acdm-s],[data-acdm-c]').length,document.adoptedStyleSheets.length,getComputedStyle(document.body).backgroundColor]")
        check('switching off (animated) still removes every trace', res == [None, 0, 0, 'rgb(255, 255, 255)'], res)
        check('no page errors during transitions', not errs, errs[:2])
        await ctx.close()
        ctx, pg, _ = await page(b, 'light.html', wait=1.2, init=[VT], ctx_kw={'reduced_motion': 'reduce'})
        await pg.evaluate(set_js({'global': {'theme': 'oled'}})); await asyncio.sleep(1)
        check('prefers-reduced-motion: no transition is started, change is applied instantly', await pg.evaluate('window.__vt') == 0 and (await pg.evaluate(tok)) != before)
        await ctx.close()

        print('Tabs that were open before the extension existed (service worker injects after install)')
        ctx, pg, errs = await page(b, 'light.html', wait=0.6, extension=False)
        before = await pg.evaluate("document.documentElement.getAttribute('data-acdm')")
        await pg.evaluate(shim({})); await pg.evaluate(SRC); await asyncio.sleep(1.5)
        r1 = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'), document.adoptedStyleSheets.length, getComputedStyle(document.body).visibility, (" + LUM + ")(getComputedStyle(document.querySelector('.card')).backgroundColor)]")
        check('a page loaded without the extension is themed by a late injection (what chrome.scripting.executeScript does on install)', before is None and r1[0] == 'on' and r1[2] == 'visible' and r1[3] < 0.1, (before, r1))
        await pg.evaluate(SRC); await asyncio.sleep(0.8)
        r2 = await pg.evaluate("[document.documentElement.getAttribute('data-acdm'), document.adoptedStyleSheets.length]")
        check('injecting the same scripts a second time is harmless (no duplicate stylesheet or observers)', r2 == ['on', r1[1]], (r1, r2))
        check('no page errors on late injection', not errs, errs[:2])
        await ctx.close()

        print('Nested frames')
        ctx, pg, errs = await page(b, 'frames.html', wait=3)
        res = {}
        for f in pg.frames:
            if f is pg.main_frame: continue
            res[f.name or f.url] = await f.evaluate("document.documentElement.getAttribute('data-acdm')")
        print('    (info) per-frame root marker:', res)
        by = lambda k: res.get(k, 'missing')
        check('parent page themed', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        check('same-origin iframe themed', by('same') == 'on')
        check('cross-origin iframe themed by its own content-script instance (no cross-frame DOM access needed)', by('cross') == 'on')
        check('srcdoc iframe themed', by('srcdoc') == 'on')
        check('natively dark sandboxed iframe is left alone', by('sandbox') is None)
        check('no uncaught errors from frames (cross-origin access handled)', not errs, errs[:2])
        await ctx.close()

        print('Performance')
        ctx, pg, errs = await page(b, 'big.html', wait=0.2)
        t0 = time.time(); white = -1
        # the scanner works in idle-time chunks: wait until no white row is left (or give up after 8 s)
        while time.time() - t0 < 8:
            white = await pg.evaluate("[...document.querySelectorAll('.r')].filter(e=>getComputedStyle(e).backgroundColor==='rgb(255, 255, 255)').length")
            if white == 0: break
            await asyncio.sleep(0.1)
        dt = time.time() - t0
        st = json.loads(await pg.evaluate('JSON.stringify(__acdm.stats().stats)'))
        print(f'    (info) 10k-element page: all 2500 rows dark after {dt:.1f}s; scanner stats {{elements: {st["elements"]}, pending: {st["pending"]}, errors: {st["errors"]}}}')
        check(f'10k-element page: every row themed within 8 s', white == 0, f'{white} white rows after {dt:.1f}s')
        check('scanner reports no errors', st['errors'] == 0, st)
        await asyncio.sleep(1.5)
        st2 = json.loads(await pg.evaluate('JSON.stringify(__acdm.stats().stats)'))
        check('idle afterwards: nothing pending (no endless reprocessing)', st2['pending'] == 0 and st2['elements'] == st['elements'], (st, st2))
        await ctx.close(); await b.close()
    print(f'\n{passed} passed, {failed} failed'); sys.exit(1 if failed else 0)

asyncio.run(main())
