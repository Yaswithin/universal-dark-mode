#!/usr/bin/env python3
"""
Loads the REAL unpacked extension in Chromium (real service worker, real storage, real popup/options pages) and checks the
parts the other suites can only mock. Exit codes: 0 = all passed, 1 = a check failed, 3 = SKIPPED (this Chromium build
refuses to load unpacked extensions from the command line — e.g. branded Chrome / Chrome for Testing >= 137).

Needs a display: on Linux run it under  xvfb-run -a python3 dev/e2e/real-extension.py
Status: written for GitHub Actions (non-blocking job). In the environment where it was written the browser ignored
--load-extension, so only the SKIPPED path has actually been executed; the checks themselves have never run.
"""
import asyncio, functools, http.server, os, sys, tempfile, threading
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.abspath(os.path.join(HERE, '..', '..', 'extension'))
PORT = 8766
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.join(HERE, 'fixtures'))
handler.log_message = lambda *a: None
http.server.ThreadingHTTPServer.allow_reuse_address = True
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler).serve_forever, daemon=True).start()

passed = failed = 0
def check(name, cond, detail=''):
    global passed, failed
    if cond: passed += 1; print('  ✓', name)
    else: failed += 1; print('  ✗', name, detail)

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(
            tempfile.mkdtemp(), headless=False, ignore_default_args=['--disable-extensions'],
            args=['--no-sandbox', '--disable-features=DisableLoadExtensionCommandLineSwitch', f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'])
        sw = ctx.service_workers[0] if ctx.service_workers else None
        if not sw:
            try: sw = await ctx.wait_for_event('serviceworker', timeout=10000)
            except Exception:
                print('SKIPPED: this Chromium build did not load the unpacked extension (no service worker appeared).')
                await ctx.close(); return 3
        ext_id = sw.url.split('/')[2]
        print('Real extension loaded:', ext_id)
        check('service worker is the packaged one', sw.url.endswith('/background/service-worker.js'), sw.url)
        cmds = await sw.evaluate("chrome.commands.getAll().then(a=>a.map(c=>c.name).sort())")
        check('both keyboard commands are registered', cmds == ['toggle-dark-mode', 'toggle-site'], cmds)

        pg = await ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(f'http://127.0.0.1:{PORT}/light.html'); await asyncio.sleep(2.5)
        check('real content script themes a light page', await pg.evaluate("document.documentElement.getAttribute('data-acdm')") == 'on')
        title = await sw.evaluate("chrome.tabs.query({url:'http://127.0.0.1:%d/*'}).then(t=>chrome.action.getTitle({tabId:t[0].id}))" % PORT)
        check('toolbar title reflects the active state', 'on' in title.lower() or 'active' in title.lower(), title)

        popup = await ctx.new_page(); perrs = []
        popup.on('pageerror', lambda e: perrs.append(str(e)))
        await popup.goto(f'chrome-extension://{ext_id}/popup/popup.html'); await asyncio.sleep(1)
        check('popup renders its five themes in the real extension context', await popup.evaluate("document.querySelectorAll('.theme').length") == 5)
        check('no popup errors', not perrs, perrs[:2])
        before = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--acdm-l0').trim()")
        await popup.evaluate("chrome.storage.local.set({'acdm.settings':{global:{theme:'oled'}}})"); await asyncio.sleep(1.5)
        after = await pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--acdm-l0').trim()")
        check('real chrome.storage change reaches the page live', after != before and after != '', (before, after))

        opts = await ctx.new_page(); oerrs = []
        opts.on('pageerror', lambda e: oerrs.append(str(e)))
        await opts.goto(f'chrome-extension://{ext_id}/options/options.html'); await asyncio.sleep(1)
        check('options page loads without errors', not oerrs, oerrs[:2])
        check('page itself had no errors', not errs, errs[:2])
        await ctx.close()
    print(f'\n{passed} passed, {failed} failed')
    return 1 if failed else 0

sys.exit(asyncio.run(main()))
