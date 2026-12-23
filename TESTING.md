# Testing — what is verified, and what is not

Numbers are from the last run before release **2.1.0** (the environment had Node 22, jsdom, Playwright and a Chromium build). Run the suites yourself; do not trust a badge.

| Suite | Command | Environment | What it covers |
|---|---|---|---|
| Repo checks (22) | `node dev/check-repo.js` | Node | version consistency (manifest/package/constants/CHANGELOG), manifest references, exact permissions, shortcuts documented, no `eval`/`new Function`/remote scripts/analytics/inline scripts, `fetch` only in the service worker, markdown links, scripts/workflows reference existing files |
| Service worker (17) | `node dev/sw-tests.js` | Node `vm` + mocked `chrome.*` | message handling and sender checks, stylesheet bundle + caching, per-tab icon, `Alt+Shift+D` / `Alt+Shift+S` handlers, install-time settings migration, corrupt settings |
| Unit + scanner (109) and popup/options smoke (13) | `npm test` (jsdom) **or** `python3 dev/browser-tests.py` (same files in real Chromium) | jsdom / Chromium | manifest/files, palette & WCAG contrast of all themes, settings normalise/resolve, scanner classification (surfaces, text, borders, SVG/icons, media protection, hot-element throttling, no mutation feedback loop, each element classified once, stylesheet safety net), audit tool, popup + options page against a mocked `chrome.*` |
| Browser end-to-end (56 assertions) | `python3 dev/e2e/run.py` | Real Chromium page, real content scripts + CSS, emulated `chrome.*` | themed page, shadow DOM (open, **closed**, attached **late**), canvas/video/photo untouched, native-dark release and force modes, **native-dark re-detection on SPA routes in both directions**, live on/off cleanup, late content, nested same-origin / cross-origin / `srcdoc` / sandboxed frames, **first-paint flash sampler (with a control)**, **slow-service-worker failsafe**, **cross-fade on live changes (and no stale state after rapid changes, reduced motion)**, **no repeated classification on a 10 000-element page**, timing |
| Real installed extension | `xvfb-run -a python3 dev/e2e/real-extension.py` | Real Chromium **with the extension loaded** | real service worker, command registration, real `chrome.storage` → page, popup and options in an extension context |

## Result of the 2.1.0 run (everything actually executed)

**Executed and passed:** `check-repo` 22/22 · `sw-tests` 17/17 · `npm test` under **jsdom** 109/109 + UI smoke 13/13 · the same unit/smoke suites in **Chromium** (`browser-tests.py`) 122/122 (109 + 13) · `e2e/run.py` 56/56 (run three times in a row during development; no flakiness seen) · `build.py` (zip integrity, `manifest.json` at the root, all manifest references present, no dev files).
**Executed and failed:** none in the final runs. During development the new tests caught two real defects in new code, both fixed before release: the first-paint hold was never engaged on fast starts (it checked `readyState` instead of whether anything had been painted), and the first native-dark measurement saw the hold itself and wrongly released the theme on a light page (visible as a double fade and flicker).
**Executed but SKIPPED by the browser:** `real-extension.py` exits with code 3 here — the Chromium build available (Chrome for Testing 158) ignores `--load-extension`, and the `Extensions.loadUnpacked` DevTools command is not available either; four launch methods were tried. Only the SKIPPED path of that script has ever run; **its checks have never executed anywhere**. It runs as a non-blocking GitHub Actions job; read its log after the first push.
**Not performed:** any test on a real website (all pages are synthetic fixtures); manual use of the toolbar icon, shortcut registration (`chrome://extensions/shortcuts`), permission UX; Edge/Brave/Firefox/Safari.

## What the browser end-to-end suite emulates (and therefore does not prove)

The content scripts run unmodified in a real page, but with a small in-memory `chrome.*` shim: `chrome.storage.local` (with change events), `runtime.sendMessage` serving the stylesheet bundle (optionally delayed to simulate a cold service worker), and `chrome.dom.openOrClosedShadowRoot` emulated by remembering every root created through `attachShadow`. The *real* `chrome.dom` API, isolated-world behaviour (e.g. `document.startViewTransition` called from a content script), message passing between frames and the real service-worker lifecycle are exercised only by `real-extension.py` and by hand.

## Known limitations that remain (browser security or inherent)

- Canvas-drawn UIs, PDF viewers and cross-origin images (icon sampling) cannot be restyled or read.
- One frame can still be painted light before `chrome.storage` answers on a cold start.
- A site that flips between light and dark only by changing an inner container (with `<html>`/`<body>` attributes unchanged and no navigation) is not re-detected; use *Always on / Always off*.
- Real-world compatibility is unverified; use the popup's *Contrast audit and DOM report* in bug reports.
