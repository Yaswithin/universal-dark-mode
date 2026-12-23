#!/usr/bin/env python3
"""
Runs the jsdom-based suites (dev/run-tests.js, dev/smoke-ui.js) inside a REAL Chromium page instead of jsdom.

Use it when jsdom cannot be installed (offline CI, sandbox). The test files are executed unmodified: `require('fs'|'path'|
'jsdom'|'vm')` are replaced by small browser shims — a read-only virtual file system holding ./extension, and a `JSDOM` class
that creates a same-origin <iframe> whose contentWindow is used like jsdom's window. Results are therefore real-browser
results (layout, getBoundingClientRect, MutationObserver, adoptedStyleSheets are genuine).

Usage:  pip install playwright && playwright install chromium && python3 dev/browser-tests.py
Env:    CHROME_PATH=/path/to/chrome (optional)
"""
import asyncio, json, os, sys
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
SUITES = ['run-tests.js', 'smoke-ui.js']

def collect():
    files = {}
    for sub in ('extension',):
        for d, _, fs in os.walk(os.path.join(ROOT, sub)):
            for f in fs:
                p = os.path.join(d, f)
                rel = os.path.relpath(p, ROOT).replace(os.sep, '/')
                try: files[rel] = open(p, encoding='utf8').read()
                except UnicodeDecodeError: files[rel] = ''  # binary (png): existence only
    return files

SHIM = r'''
([files, suites]) => new Promise(async (resolveAll) => {
  const norm = (p) => { const out = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return '/' + out.join('/'); };
  const path = { resolve: (...a) => norm(a.join('/')), join: (...a) => norm(a.join('/')) };
  const rel = (p) => norm(p).replace(/^\/R\//, '').replace(/^\/R$/, '');
  const isDir = (r) => r === '' || Object.keys(files).some((k) => k.startsWith(r + '/'));
  const fs = {
    readFileSync: (p) => { const r = rel(p); if (!(r in files)) throw new Error('ENOENT ' + p); return files[r]; },
    existsSync: (p) => { const r = rel(p); return r in files || isDir(r); },
    readdirSync: (p) => { const r = rel(p), pre = r ? r + '/' : ''; return [...new Set(Object.keys(files).filter((k) => k.startsWith(pre)).map((k) => k.slice(pre.length).split('/')[0]))]; },
    statSync: (p) => ({ isDirectory: () => isDir(rel(p)) && !(rel(p) in files) })
  };
  class JSDOM {
    constructor(html, opts) {
      const f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:0;top:0;width:1000px;height:800px;border:0;background:#fff';
      document.body.appendChild(f);
      const d = f.contentDocument; d.open(); d.write(html); d.close();
      this.window = f.contentWindow;
    }
  }
  const vm = {};
  const modules = { fs, path, vm, jsdom: { JSDOM } };
  const req = (n) => { if (!(n in modules)) throw new Error('unsupported require ' + n); return modules[n]; };
  const results = [];
  for (const [name, src] of suites) {
    const lines = []; let code = null;
    const con = { log: (...a) => { lines.push(a.join(' ')); console.log('[' + name + '] ' + a.join(' ')); }, error: (...a) => lines.push('ERR ' + a.join(' ')), warn: () => {}, debug: () => {} };
    const done = new Promise((res) => { window.__exit = (c) => { code = c; res(); }; });
    const proc = { exit: (c) => window.__exit(c || 0), argv: [], env: {} };
    try {
      const fn = new Function('require', 'process', 'console', '__dirname', 'structuredClone', src);
      fn(req, proc, con, '/R/dev', structuredClone);
    } catch (e) { lines.push('RUNNER EXCEPTION ' + e.message); code = 1; window.__exit(1); }
    await Promise.race([done, new Promise((r) => setTimeout(r, 25000))]);
    results.push({ name, code, lines });
    document.querySelectorAll('iframe').forEach((x) => x.remove());
  }
  resolveAll(results);
})
'''

async def main():
    files = collect()
    suites = [[s, open(os.path.join(HERE, s), encoding='utf8').read()] for s in SUITES]
    async with async_playwright() as p:
        kw = {'executable_path': os.environ['CHROME_PATH']} if os.environ.get('CHROME_PATH') else {}
        b = await p.chromium.launch(args=['--no-sandbox'], **kw)
        pg = await b.new_page()
        if os.environ.get('BT_VERBOSE'): pg.on('console', lambda m: print(m.text, flush=True))
        await pg.goto('about:blank')
        res = await pg.evaluate(SHIM, [files, suites])
        await b.close()
    bad = 0
    for r in res:
        print(f"=== {r['name']} (exit {r['code']}) ===")
        print('\n'.join(r['lines']))
        bad += 1 if r['code'] != 0 else 0
    ticks = sum(l.lstrip().startswith('✓') for r in res for l in r['lines'])
    crosses = sum(l.lstrip().startswith('✗') for r in res for l in r['lines'])
    print(f'\nSUMMARY: {ticks} checks passed, {crosses} failed, {bad} suite(s) with non-zero exit')
    sys.exit(1 if bad or crosses else 0)

asyncio.run(main())
