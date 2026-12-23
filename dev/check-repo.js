/* Repository consistency & safety checks (pure Node, no dependencies). */
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
let pass = 0, fail = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); c ? pass++ : fail++; };
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const walk = (d, out = []) => { fs.readdirSync(d).forEach((n) => { if (n === 'node_modules' || n === '.git' || n === 'dist') return; const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p, out) : out.push(p); }); return out; };

console.log('Versions');
const manifest = JSON.parse(read('extension/manifest.json'));
const pkg = JSON.parse(read('package.json'));
const constants = read('extension/shared/constants.js').match(/VERSION:\s*'([^']+)'/)[1];
const changelogTop = (read('CHANGELOG.md').match(/^## (\d+\.\d+\.\d+)/m) || [])[1];
ok(manifest.version === pkg.version && manifest.version === constants && manifest.version === changelogTop, `manifest ${manifest.version} = package.json ${pkg.version} = constants ${constants} = CHANGELOG ${changelogTop}`);

console.log('Manifest');
const refs = [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon), manifest.action.default_popup, manifest.background.service_worker, manifest.options_ui.page, ...manifest.content_scripts.flatMap((c) => c.js)];
ok(refs.every((r) => fs.existsSync(path.join(EXT, r))), 'every file referenced by the manifest exists');
ok(manifest.manifest_version === 3 && !manifest.content_security_policy && !manifest.web_accessible_resources && !manifest.externally_connectable, 'MV3, default CSP, nothing web-accessible or externally connectable');
ok(manifest.permissions.slice().sort().join() === 'scripting,storage', 'permissions are exactly storage + scripting: ' + manifest.permissions.join());
ok(manifest.host_permissions.join() === 'http://*/*,https://*/*' && manifest.content_scripts[0].matches.join() === manifest.host_permissions.join(), 'host access limited to http(s)');
ok(Object.keys(manifest.commands).sort().join() === 'toggle-dark-mode,toggle-site', 'shortcuts: ' + Object.entries(manifest.commands).map(([k, v]) => k + '=' + v.suggested_key.default).join(', '));
const docs = read('README.md') + read('README.fa.md') + read('PRIVACY.md');
ok(Object.values(manifest.commands).every((c) => docs.includes(c.suggested_key.default)), 'every shortcut is documented');
ok(/scripting/.test(read('PRIVACY.md')) && !/activeTab/.test(read('PRIVACY.md')), 'PRIVACY.md lists the real permissions');
ok(manifest.minimum_chrome_version && read('README.md').includes(manifest.minimum_chrome_version), 'minimum Chrome version documented');

console.log('Code safety (extension/)');
const code = walk(EXT).filter((f) => /\.(js|html)$/.test(f));
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
const offenders = (re) => code.filter((f) => re.test(strip(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(ROOT, f));
const ev = offenders(/(^|[^.\w])eval\s*\(|new\s+Function\s*\(|\bsetTimeout\s*\(\s*['"`]|\bsetInterval\s*\(\s*['"`]|document\.write\s*\(/);
ok(ev.length === 0, 'no eval / new Function / string timers / document.write' + (ev.length ? ': ' + ev : ''));
const net = offenders(/\bfetch\s*\(\s*['"`]https?:|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts\s*\(\s*['"`]https?:|navigator\.sendBeacon/);
ok(net.length === 0, 'no network APIs pointing at remote hosts' + (net.length ? ': ' + net : ''));
const fetchUsers = offenders(/\bfetch\s*\(/);
ok(fetchUsers.every((f) => f.endsWith('service-worker.js')), 'fetch() is used only by the service worker (for packaged stylesheets): ' + fetchUsers.join());
const remote = code.filter((f) => /<script[^>]+src=["']https?:|<link[^>]+href=["']https?:/i.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
ok(remote.length === 0, 'no remote scripts / stylesheets in HTML');
const inline = code.filter((f) => f.endsWith('.html') && /<script(?![^>]*\bsrc=)[^>]*>[^<]/i.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f));
ok(inline.length === 0, 'no inline scripts (extension-page CSP compatible)');
const analytics = code.filter((f) => /google-analytics|gtag\(|sentry|mixpanel|segment\.com|hotjar/i.test(fs.readFileSync(f, 'utf8')));
ok(analytics.length === 0, 'no analytics / telemetry SDK references');
const leaks = walk(ROOT).filter((f) => /\.(map|log|env|pem|key)$/i.test(f) || /(^|[\\/])(\.DS_Store|Thumbs\.db)$/.test(f)).map((f) => path.relative(ROOT, f));
ok(leaks.length === 0, 'no stray maps/logs/keys/OS files' + (leaks.length ? ': ' + leaks : ''));
ok(!/<YOUR NAME>/.test(read('LICENSE')), 'LICENSE has no unfilled placeholder');

console.log('Docs & workflows');
const mdFiles = ['README.md', 'README.fa.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'PRIVACY.md', 'SECURITY.md', 'TESTING.md'];
let broken = [];
mdFiles.filter((f) => fs.existsSync(path.join(ROOT, f))).forEach((f) => {
  for (const m of read(f).matchAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g)) {
    const target = m[1].split('#')[0];
    if (target && !fs.existsSync(path.join(ROOT, target)) && !/^\.\.\/\.\.\/releases$/.test(target)) broken.push(f + ' -> ' + m[1]);
  }
});
ok(broken.length === 0, 'relative links in markdown resolve' + (broken.length ? ': ' + broken : ''));
const scripts = pkg.scripts;
const referenced = Object.values(scripts).join(' ').match(/dev\/[\w.\-/]+\.(js|py)/g) || [];
ok(referenced.every((f) => fs.existsSync(path.join(ROOT, f))), 'every file used by package.json scripts exists');
const wf = fs.readdirSync(path.join(ROOT, '.github/workflows')).map((f) => read('.github/workflows/' + f)).join('\n');
const wfRefs = wf.match(/(?:python3|node)\s+(dev\/[\w.\-/]+)/g) || [];
ok(wfRefs.every((r) => fs.existsSync(path.join(ROOT, r.split(/\s+/)[1]))), 'every script run by GitHub workflows exists');
ok(fs.readdirSync(path.join(ROOT, '.github/workflows')).every((f) => !/\t/.test(read('.github/workflows/' + f))), 'workflow YAML has no tab characters');
ok(wf.includes('npm test') && wf.includes('browser-tests.py') && wf.includes('e2e/run.py') && wf.includes('dev/build.py'), 'CI runs unit, browser-suite, e2e and build; release builds the zip');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
