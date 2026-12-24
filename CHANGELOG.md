# Changelog

## 2.1.1 — install and site-access fixes

Reported: "Load unpacked shows nothing / no permission prompt". Findings (release v2.1.0 inspected on GitHub): the published ZIP is structurally correct (`manifest.json` at the root, 32 files, identical to `extension/`, valid manifest) and the real-Chromium CI job loaded the extension. What was wrong:

- **Already-open tabs were never themed after install**: Chrome injects declared content scripts only into pages loaded afterwards. The service worker now injects the packaged content scripts into all open http(s) tabs on install/update and whenever site access is granted (idempotent).
- **No visible confirmation of the install**: a welcome page now opens once on first install (pin the icon, what to expect, where Site access lives).
- **Withheld site access looked like "unsupported page"**: with Site access = *On click / On specific sites* Chrome hides `tab.url`, and the popup said the page was unsupported. It now says **no access**, offers an **Allow access** button (requests only the current site's origin, no port) and explains the Chrome setting; declining or an API error is handled without exceptions.
- **CI was red** since the release commit: the "generated CSS is up to date" step failed because the generator wrote one extra trailing blank line compared with the committed CSS (now byte-identical).
- **`dev/e2e/real-extension.py` crashed** (exit 1) on GitHub's runner by passing a port to a match pattern; fixed, each check is now isolated and the result is written to the Actions step summary.
- README: explicit asset to download (not *Source code* / `*-github-repo.zip`), folder to select, troubleshooting for managed browsers, Chrome version, site access.

## 2.1.0 — fixes for the known limitations of 2.0.0

- **SPA / late changes:** native-dark detection now runs in both directions after load. A themed page that turns dark (route change, the site's own theme switch, OS scheme change) releases the theme; a released page that turns light is themed again. Triggered by changes to `class`/`style`/`data-theme`-style attributes on `<html>`/`<body>`, `popstate`/`hashchange`/Navigation API and `prefers-color-scheme`; debounced (450 ms) and bounded to 8 flips per minute.
- **Fix (introduced and caught while developing this release):** the first native-dark measurement must not see the first-paint hold; the hold is now excluded from the measurement.
- **No repeated work on load:** every element is classified once per work cycle (parent/child batches no longer double-process), and `DOMContentLoaded`/`load` rescan only if a stylesheet appeared that the scanner has not seen. A 10 005-element page: 12 064 → 10 002 classifications (ratio 1.00, was ~1.2).
- **Shadow DOM:** closed roots are themed through `chrome.dom.openOrClosedShadowRoot` (verified with an emulation of that API); shadow roots that custom elements attach a little late are found by three bounded sweeps (1.2 s, 3.5 s, 9 s).
- **First paint:** once the theme is known to apply, the canvas gets the theme colour and `<body>` stays hidden until the scanner has drained after parsing, with a 350 ms failsafe (a slow service worker never leaves a blank page). Light-and-visible frames in a simulated slow start-up: 12 → at most 1 (the frame painted before `chrome.storage` answers cannot be prevented).
- **Smooth live changes:** theme/intensity/colour changes and switching off are cross-faded with the browser's View Transitions (no CSS transition or opacity is added to pages); not for slider drags, hidden tabs or `prefers-reduced-motion`; a newer change always supersedes a pending fade.
- **Tests:** +19 browser end-to-end assertions (SPA both directions, closed/late shadow roots, repeated work, flash sampler with a control, failsafe, fades, reduced motion), +6 unit tests, and `dev/e2e/real-extension.py` (loads the real unpacked extension; non-blocking CI job; SKIPPED where the browser refuses unpacked extensions).

## 2.0.0 — Universal edition

**Breaking:** the extension is no longer limited to Adobe Connect / one domain.

- Runs on **all `http(s)` pages and frames** (`http://*/*`, `https://*/*`). The "add this domain" flow, optional host permissions, dynamic script registration and the `customHosts` setting were removed (old settings are migrated: the list is dropped, everything else kept).
- **New:** *Skip sites that are already dark* (`skipDark`, default on). The page is measured with the theme temporarily disabled at five viewport points (body background propagates to the canvas like in CSS); per-site mode "always on" overrides it. The popup shows "already dark" with a *Force theme* button.
- **New:** `Alt+Shift+S` toggles the current site; `Alt+Shift+D` still toggles everything.
- **Fix:** shadow DOM content was not themed, because selectors scoped under `html[data-acdm]` can't match inside a shadow tree. Shadow roots now get a `:host`-scoped copy of the stylesheet.
- Removed Adobe Connect specific defaults (`vc.shdu.ac.ir`, `/common/meetinghtml/` frame path; `UI_FRAME_PATHS` is now empty and configurable).
- Renamed to **Universal Dark Mode**; repository layout (`extension/`, `dev/`, `docs/`), MIT license, CI (unit + browser e2e) and tag-triggered release workflow added.
- **Fix:** `about:srcdoc` / `about:blank` / `blob:` frames have no hostname and were silently ignored; they now use the embedding site's host.
- **Fix:** in real browsers the scanner treated the theme-painted `<html>` canvas as the parent surface, shifting every surface one level; `<html>` is now ignored as a parent context.
- **Permissions:** dropped the redundant `activeTab`; now exactly `storage` + `scripting` + http(s) host access.
- **Tests:** service-worker logic suite (`dev/sw-tests.js`), repository consistency/safety checks (`dev/check-repo.js`), a runner that executes the jsdom suites in real Chromium (`dev/browser-tests.py`), a real-Chromium e2e suite (`dev/e2e/run.py`: themed pages, shadow DOM, media preservation, native-dark, reversibility, SPA routes, nested/cross-origin/srcdoc frames, performance). `dev/smoke-ui.js` updated for the v2 popup (no add-domain UI; skip-dark option). Some jsdom assertions now measure rendered colours when run in a real browser. See TESTING.md for exact coverage and gaps.
- `dev/build.py` verifies the zip it builds (manifest at root, all references present, no dev files).
- LICENSE attribution is "Universal Dark Mode contributors" until an owner name is set.

## 1.1.0 — design-system, icon and QA overhaul
Semantic design tokens with WCAG-checked contrast, modular CSS (six files), pixel-sampled icon handling, contrast & DOM report in the popup.

## 1.0.x
Initial Adobe Connect dark mode: scanner/classifier engine, picker, per-site settings.
