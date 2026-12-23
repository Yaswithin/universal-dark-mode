/* Service-worker logic tests: runs extension/background/service-worker.js in a Node vm sandbox with a mocked chrome.* API.
 * Needs no dependencies. Covers: message handling and sender checks, CSS bundle serving/caching, per-tab icon state,
 * keyboard-shortcut commands, install-time settings migration. Does NOT cover real Chrome service-worker lifecycle. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..', 'extension');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); c ? pass++ : fail++; };

function makeSandbox(initialStore) {
  const store = Object.assign({}, initialStore);
  const listeners = { message: [], command: [], installed: [], changed: [] };
  const calls = { icon: [], title: [], fetch: 0, sendMessage: [] };
  let activeTab = null;
  const chrome = {
    runtime: {
      id: 'test-id', getURL: (p) => 'chrome-extension://test-id/' + p,
      onMessage: { addListener: (f) => listeners.message.push(f) },
      onInstalled: { addListener: (f) => listeners.installed.push(f) }
    },
    action: { setIcon: async (o) => { calls.icon.push(o); }, setTitle: async (o) => { calls.title.push(o); } },
    commands: { onCommand: { addListener: (f) => listeners.command.push(f) } },
    storage: {
      local: {
        get: async (k) => ({ [k]: store[k] === undefined ? undefined : JSON.parse(JSON.stringify(store[k])) }),
        set: async (o) => { for (const k in o) store[k] = JSON.parse(JSON.stringify(o[k])); }
      },
      onChanged: { addListener: (f) => listeners.changed.push(f) }
    },
    tabs: { query: async () => (activeTab ? [activeTab] : []), sendMessage: async (id, m) => { calls.sendMessage.push([id, m]); } }
  };
  const sandbox = { chrome, console, structuredClone, JSON, URL, Promise, setTimeout, clearTimeout, Map, Set, WeakMap, WeakSet };
  sandbox.self = sandbox;
  sandbox.fetch = async (url) => {
    calls.fetch++;
    const rel = url.replace('chrome-extension://test-id/', '');
    if (!fs.existsSync(path.join(ROOT, rel))) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => fs.readFileSync(path.join(ROOT, rel), 'utf8') };
  };
  vm.createContext(sandbox);
  sandbox.importScripts = (...files) => files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(ROOT, 'background', f), 'utf8'), sandbox, { filename: f }));
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'background/service-worker.js'), 'utf8'), sandbox, { filename: 'service-worker.js' });
  return { sandbox, store, listeners, calls, setTab: (t) => { activeTab = t; } };
}
const send = (env, msg, sender) => new Promise((res) => {
  let responded = false;
  const r = (v) => { responded = true; res(v); };
  const keep = env.listeners.message.map((f) => f(msg, sender, r)).some((x) => x === true);
  if (!keep && !responded) res(undefined); else if (keep) setTimeout(() => !responded && res('timeout'), 2000);
});
const tick = () => new Promise((r) => setTimeout(r, 30));
const K = (() => { const s = { self: {} }; s.self = s; vm.createContext(s); vm.runInContext(fs.readFileSync(path.join(ROOT, 'shared/constants.js'), 'utf8'), s); return s.ACDM.constants; })();

(async () => {
  console.log('Service worker');
  let env = makeSandbox({});
  ok(env.listeners.message.length === 1 && env.listeners.command.length === 1 && env.listeners.installed.length === 1, 'registers message, command and install listeners');
  const own = { id: 'test-id', tab: { id: 7 }, frameId: 0 };

  let r = await send(env, { type: K.MSG.GET_CSS }, own);
  ok(r && typeof r.css === 'string' && r.css.length > 5000 && r.css.includes('data-acdm'), 'GET_CSS returns the concatenated stylesheet bundle');
  const n = env.calls.fetch; await send(env, { type: K.MSG.GET_CSS }, own);
  ok(env.calls.fetch === n, 'stylesheet bundle is cached after the first request');
  ok((await send(env, { type: K.MSG.GET_CSS }, { id: 'someone-else' })) === undefined, 'messages from other extensions are ignored');
  ok((await send(env, null, own)) === undefined && (await send(env, { type: 42 }, own)) === undefined, 'malformed messages are ignored without throwing');

  await send(env, { type: K.MSG.STATUS, active: true }, own); await tick();
  ok(env.calls.icon.length === 1 && env.calls.icon[0].tabId === 7 && /icon-16/.test(env.calls.icon[0].path[16]), 'STATUS(active) sets the coloured icon for that tab');
  await send(env, { type: K.MSG.STATUS, active: false }, own); await tick();
  ok(/off-16/.test(env.calls.icon[1].path[16]), 'STATUS(inactive) sets the "off" icon');
  await send(env, { type: K.MSG.STATUS, active: true }, { id: 'test-id', tab: { id: 7 }, frameId: 3 }); await tick();
  ok(env.calls.icon.length === 2, 'status from sub-frames does not change the tab icon');

  await send(env, { type: K.MSG.PICK_CANCEL }, own);
  ok(env.calls.sendMessage.length === 1 && env.calls.sendMessage[0][0] === 7, 'PICK_CANCEL is relayed to the originating tab');

  const cmd = env.listeners.command[0];
  await cmd('toggle-dark-mode'); ok(env.store['acdm.settings'].global.enabled === false, 'Alt+Shift+D: master switch turned off');
  await cmd('toggle-dark-mode'); ok(env.store['acdm.settings'].global.enabled === true, 'Alt+Shift+D: master switch turned on again');
  env.setTab({ id: 1, url: 'https://Example.com/some/page?q=1' });
  await cmd('toggle-site'); ok(env.store['acdm.settings'].sites['example.com'] && env.store['acdm.settings'].sites['example.com'].mode === 'off', 'Alt+Shift+S: current site switched off (host normalised)');
  await cmd('toggle-site'); ok(env.store['acdm.settings'].sites['example.com'].mode === 'on', 'Alt+Shift+S: pressed again -> forced on');
  const before = JSON.stringify(env.store['acdm.settings']);
  env.setTab({ id: 2, url: 'chrome://extensions/' }); await cmd('toggle-site');
  env.setTab({ id: 3, url: 'about:blank' }); await cmd('toggle-site');
  env.setTab(null); await cmd('toggle-site'); await cmd('unknown-command');
  ok(JSON.stringify(env.store['acdm.settings']) === before, 'Alt+Shift+S on non-web pages / no tab / unknown command changes nothing and does not throw');

  env = makeSandbox({ 'acdm.settings': { global: { theme: 'oled', intensity: 40 }, customHosts: ['legacy.example'], sites: { 'a.com': { mode: 'on' } } } });
  await env.listeners.installed[0](); await tick();
  const s = env.store['acdm.settings'];
  ok(s && !('customHosts' in s), 'install/update migration drops the legacy customHosts list');
  ok(s.global.theme === 'oled' && s.global.intensity === 40 && s.sites['a.com'].mode === 'on' && s.global.skipDark === true, 'migration keeps user settings and adds new defaults (skipDark)');
  env = makeSandbox({ 'acdm.settings': 'garbage' });
  await env.listeners.installed[0](); await tick();
  ok(env.store['acdm.settings'].global.enabled === true, 'corrupt stored settings are replaced by defaults');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
