# Testing — what is verified, and what is not

Numbers are from the last run before release **2.1.1** (the environment had Node 22, jsdom, Playwright and a Chromium build). Run the suites yourself; do not trust a badge.

| Suite | Command | Environment | What it covers |
|---|---|---|---|
| Repo checks (22) | `node dev/check-repo.js` | Node | version consistency (manifest/package/constants/CHANGELOG), manifest references, exact permissions, shortcuts documented, no `eval`/`new Function`/remote scripts/analytics/inline scripts, `fetch` only in the service worker, markdown links, scripts/workflows reference existing files |
| Service worker (25) | `node dev/sw-tests.js` | Node `vm` + mocked `chrome.*` | message handling and sender checks, stylesheet bundle + caching, per-tab icon, `Alt+Shift+D` / `Alt+Shift+S` handlers, install-time settings migration, **injection into already-open tabs on install/update/permission grant, welcome page on first install only**, corrupt settings |
| Unit + scanner (109) and popup/options smoke (20) | `npm test` (jsdom) **or** `python3 dev/browser-tests.py` (same files in real Chromium) | jsdom / Chromium | manifest/files, palette & WCAG contrast of all themes, settings normalise/resolve, scanner classification (surfaces, text, borders, SVG/icons, media protection, hot-element throttling, no mutation feedback loop, each element classified once, stylesheet safety net), audit tool, popup + options page against a mocked `chrome.*` |
| Browser end-to-end (59 assertions) | `python3 dev/e2e/run.py` | Real Chromium page, real content scripts + CSS, emulated `chrome.*` | themed page, shadow DOM (open, **closed**, attached **late**), canvas/video/photo untouched, native-dark release and force modes, **native-dark re-detection on SPA routes in both directions**, live on/off cleanup, late content, nested same-origin / cross-origin / `srcdoc` / sandboxed frames, **first-paint flash sampler (with a control)**, **slow-service-worker failsafe**, **cross-fade on live changes (and no stale state after rapid changes, reduced motion)**, **no repeated classification on a 10 000-element page**, timing |
| Real installed extension | `xvfb-run -a python3 dev/e2e/real-extension.py` | Real Chromium **with the extension loaded** | real service worker, command registration, real `chrome.storage` → page, popup and options in an extension context |

## Result of the 2.1.1 run (everything actually executed)

**Executed and passed:** `check-repo` 22/22 · `sw-tests` 25/25 · `npm test` under **jsdom** 109/109 + UI smoke 20/20 · the same unit/smoke suites in **Chromium** (`browser-tests.py`) 129/129 (109 + 20) · `e2e/run.py` 59/59 · the CI step "generated CSS is up to date" · `build.py` (zip integrity, `manifest.json` at the root, 32 files, all manifest references present, no dev files).
**Executed and failed:** none in the final runs.
**Executed but SKIPPED by the browser:** `real-extension.py` exits with code 3 in the authoring environment (Chrome for Testing 158 ignores `--load-extension`; `Extensions.loadUnpacked` is unavailable; four launch methods tried).
**Observed on GitHub Actions for the v2.1.0 commit (from the public run pages; logs need a login and were not readable):** the *unit* job failed — reproduced locally as the "generated CSS up to date" step (fixed in 2.1.1); the *real-extension* job exited with code 1, not 3, so on GitHub's runner the extension **did load** (a service worker was found) and the first version of that script then failed or crashed — the script passed a port in a match pattern to `chrome.tabs.query`, which Chrome rejects (fixed and hardened in 2.1.1, **not re-run since**). Which exact check failed on the runner is unknown.
**Not performed:** any test on a real website (all pages are synthetic fixtures); the *Load unpacked* dialog and the Chrome UI (site-access setting, toolbar pinning, shortcut registration); the fixed `real-extension.py` checks (they will run on the next push); Edge/Brave/Firefox/Safari.

## What the browser end-to-end suite emulates (and therefore does not prove)

The content scripts run unmodified in a real page, but with a small in-memory `chrome.*` shim: `chrome.storage.local` (with change events), `runtime.sendMessage` serving the stylesheet bundle (optionally delayed to simulate a cold service worker), and `chrome.dom.openOrClosedShadowRoot` emulated by remembering every root created through `attachShadow`. The *real* `chrome.dom` API, isolated-world behaviour (e.g. `document.startViewTransition` called from a content script), message passing between frames and the real service-worker lifecycle are exercised only by `real-extension.py` and by hand.

## Known limitations that remain (browser security or inherent)

- Canvas-drawn UIs, PDF viewers and cross-origin images (icon sampling) cannot be restyled or read.
- One frame can still be painted light before `chrome.storage` answers on a cold start.
- A site that flips between light and dark only by changing an inner container (with `<html>`/`<body>` attributes unchanged and no navigation) is not re-detected; use *Always on / Always off*.
- Real-world compatibility is unverified; use the popup's *Contrast audit and DOM report* in bug reports.
