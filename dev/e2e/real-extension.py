#!/usr/bin/env python3
"""
Loads the REAL unpacked extension in Chromium (real service worker, real storage, real popup/options pages) and checks the
parts the other suites can only mock.

Exit codes: 0 = all passed, 1 = a check failed (or the script itself crashed — the traceback is printed), 3 = SKIPPED
(this Chromium build refuses to load unpacked extensions from the command line, e.g. branded Chrome / Chrome for Testing >= 137).

Needs a display: on Linux run it under  xvfb-run -a python3 dev/e2e/real-extension.py
Results are also written to $GITHUB_STEP_SUMMARY when that exists, so a failed run explains itself on the Actions page.

History: the first version of this script crashed on GitHub Actions with exit code 1 because it passed a match pattern
that contains a port ("http://127.0.0.1:8766/*") to chrome.tabs.query — Chrome match patterns carry no port. Fixed here.
"""
import asyncio, functools, http.server, os, sys, tempfile, threading, traceback
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.abspath(os.path.join(HERE, '..', '..', 'extension'))
PORT = 8766
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(HERE, 'fixtures'))
handler.log_message = lambda *a: None
http.server.ThreadingHTTPServer.allow_reuse_address = True
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler).serve_forever, daemon=True).start()

lines = []
passed = failed = 0
def log(s):
    print(s); lines.append(s)

async def check(name, fn):
    """Runs one check; an exception is a FAILED check with its message, never a crashed script."""
    global passed, failed
    try:
        ok, detail = await fn()
    except Exception as e:
        ok, detail = False, f'{type(e).__name__}: {str(e)[:300]}'
    if ok: passed += 1; log(f'  ✓ {name}')
    else: failed += 1; log(f'  ✗ {name} -> {detail}')

async def until(fn, seconds=8, step=0.25):
    """Polls an async predicate; returns its last value."""
    end = asyncio.get_event_loop().time() + seconds; v = None
    while asyncio.get_event_loop().time() < end:
        v = await fn()
        if v: return v
        await asyncio.sleep(step)
    return v

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(), headless=False, ignore_default_args=['--disable-extensions'],
            args=['--no-sandbox', '--disable-features=DisableLoadExtensionCommandLineSwitch', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'])
        sw = ctx.service_workers[0] if ctx.service_workers else None
        if not sw:
            try: sw = await ctx.wait_for_event('serviceworker', timeout=10000)
            except Exception:
                log('SKIPPED: this Chromium build did not load the unpacked extension (no service worker appeared).')
                await ctx.close(); return 3
        ext_id = sw.url.split('/')[2]
        log(f'Real extension loaded: {ext_id}')
        errs = {'page': [], 'popup': [], 'options': []}

        async def c_sw(): return sw.url.endswith('/background/service-worker.js'), sw.url
        await check('service worker is the packaged one', c_sw)

        async def c_cmds():
            names = await sw.evaluate("chrome.commands.getAll().then(a=>a.map(c=>c.name).sort())")
            return names == ['toggle-dark-mode', 'toggle-site'], names
        await check('both keyboard commands are registered', c_cmds)

        # a tab that is ALREADY OPEN when the extension is (re)installed must get themed without a reload
        pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs['page'].append(str(e)))
        await pg.goto(f'http://127.0.0.1:{PORT}/light.html')
        async def c_theme():
            v = await until(lambda: pg.evaluate("document.documentElement.getAttribute('data-acdm')"), 10)
            return v == 'on', v
        await check('real content script themes a light page', c_theme)

        async def c_title():
            # match patterns have no port: query by scheme+host only
            t = await sw.evaluate("chrome.tabs.query({url:['http://127.0.0.1/*']}).then(t=>t.length?chrome.action.getTitle({tabId:t[0].id}):'no tab')")
            return 'on' in t.lower().split('—')[-1], t
        await check('toolbar title reflects the active state', c_title)

        async def c_reinject():
            n = await sw.evaluate("""(async()=>{const tabs=await chrome.tabs.query({url:['http://*/*','https://*/*']});let k=0;
              for(const t of tabs){try{await chrome.scripting.executeScript({target:{tabId:t.id,allFrames:true},files:chrome.runtime.getManifest().content_scripts[0].js});k++}catch(e){}}return k})()""")
            sheets = await pg.evaluate("document.adoptedStyleSheets.length")
            return n >= 1 and sheets == 1, (n, sheets)
        await check('re-injecting into an open tab (what the service worker does on install) is idempotent', c_reinject)

        popup = await ctx.new_page(); popup.on('pageerror', lambda e: errs['popup'].append(str(e)))
        await popup.goto(f'chrome-extension://{ext_id}/popup/popup.html'); await asyncio.sleep(1)
        async def c_popup():
            n = await popup.evaluate("document.querySelectorAll('.theme').length")
            return n == 5 and not errs['popup'], (n, errs['popup'][:2])
        await check('popup renders its five themes in the real extension context, no errors', c_popup)

        async def c_storage():
            before = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--acdm-l0').trim()")
            await popup.evaluate("chrome.storage.local.set({'acdm.settings':{global:{theme:'oled'}}})")
            async def changed():
                v = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--acdm-l0').trim()")
                return v if v and v != before else None
            after = await until(changed, 6)
            return bool(after), (before, after)
        await check('real chrome.storage change reaches the page live', c_storage)

        async def c_perm():
            has = await popup.evaluate("chrome.permissions.contains({origins:['http://*/*','https://*/*']})")
            return has is True, has
        await check('site access is granted at install for an unpacked extension', c_perm)

        opts = await ctx.new_page(); opts.on('pageerror', lambda e: errs['options'].append(str(e)))
        await opts.goto(f'chrome-extension://{ext_id}/options/options.html?welcome=1'); await asyncio.sleep(1)
        async def c_opts():
            shown = await opts.evaluate("!document.getElementById('welcome').hidden")
            return shown and not errs['options'], (shown, errs['options'][:2])
        await check('options page loads; welcome card shows with ?welcome=1', c_opts)
        async def c_page_errs(): return not errs['page'], errs['page'][:2]
        await check('the themed page had no script errors', c_page_errs)
        await ctx.close()
    log(f'\n{passed} passed, {failed} failed')
    return 1 if failed else 0

code = 1
try:
    code = asyncio.run(main())
except SystemExit as e:
    code = e.code
except BaseException:
    log('SCRIPT CRASHED:\n' + traceback.format_exc()); code = 1
summary = os.environ.get('GITHUB_STEP_SUMMARY')
if summary:
    with open(summary, 'a', encoding='utf-8') as f:
        f.write('### Real installed extension\n```\n' + '\n'.join(lines) + '\n```\n')
sys.exit(code)
