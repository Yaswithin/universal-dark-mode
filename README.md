# Universal Dark Mode

A reversible **dark theme for websites** — a Manifest V3 extension for Chrome / Chromium / Edge / Brave with no dependencies, no network access and no tracking. 🇮🇷 [نسخهٔ فارسی](README.fa.md)

| Before | After |
|---|---|
| ![before](docs/before.png) | ![after](docs/after.png) |

*(A synthetic test page from `dev/e2e/fixtures`: header, hero image, form controls, table, code, alert, photo, canvas, video, shadow DOM.)*

## Features

- Runs on `http://` and `https://` pages and their frames, including shadow DOM, content added later and single-page-app route changes.
- **Leaves sites that are already dark alone** (measured from the page's real background), so nothing is darkened twice. Per site you can force it.
- **Themes:** Midnight, Graphite, Slate, OLED, or any custom colour; adjustable intensity. Theme colours are checked against WCAG contrast in the test suite (body text ≥ 7:1, other text ≥ 4.5:1).
- **Never blindly inverts.** It classifies each element from its computed colours; images, video, canvas and background-image heroes are not recoloured. Only neutral, dark UI icons are lightened.
- **Fully reversible:** turning it off removes every attribute and stylesheet it added.
- **Per-site control:** own theme/intensity, always on / always off, protect a region (element picker), fix readability of a region, custom CSS, frame handling (smart / all / top only, excluded frame URLs).
- **Shortcuts** (change at `chrome://extensions/shortcuts`): `Alt+Shift+D` all sites, `Alt+Shift+S` current site.
- Built-in *Contrast audit and DOM report* in the popup (lists unreadable text, copies JSON for bug reports).
- Persian (RTL) and English UI; settings export / import / reset.

## Install

1. From the [Releases](../../releases) page download **`universal-dark-mode-2.1.1.zip`** (listed under *Assets*). Do **not** use *Source code (zip / tar.gz)* or `*-github-repo.zip`: those contain the whole repository, and the extension is only its `extension/` subfolder.
2. Unzip it to a folder you will keep (Chrome loads the extension from that folder; deleting it uninstalls the extension). Open the folder: you must see `manifest.json`, `popup`, `content`… directly inside.
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and choose that folder.
4. A card *Universal Dark Mode* appears and a welcome tab opens. Pin the icon (puzzle-piece menu). Tabs that are already open are themed automatically — no reload needed. Requires Chrome / Chromium 121 or newer (`chrome://version`).

From source: clone this repo and load the [`extension/`](extension) folder the same way. To update, replace the folder contents and press the reload button on the extension card (settings are kept).

## Using it

- **Popup:** master switch, theme, intensity, *this site / all sites* scope, status line (active / off / "already dark" with a *Force theme* button), audit and picker tools.
- **Options page** (`⋯` → Options on the extension card): general options, per-site list, protected/forced selectors, custom CSS, frame handling, import/export.
- **Skip already-dark sites** is on by default; turn it off in the popup or options to theme every site.

## Permissions — and why

| Permission | Why |
|---|---|
| `http://*/*`, `https://*/*` (content script) | a dark theme must run on every page you open |
| `storage` | your settings, kept on your device only |
| `scripting` | the popup's contrast/DOM report and element picker run a packaged function in the current tab |

No `tabs`, `webRequest`, `cookies`, `history` or `downloads`. No network requests, no remote code, no analytics. See [PRIVACY.md](PRIVACY.md).

## Troubleshooting

- **Load unpacked shows an error / no card appears:** you chose the wrong folder (the one you pick must contain `manifest.json` directly — not the repository root, not the zip). On a managed browser (`chrome://management`) developer mode or unpacked extensions may be blocked by policy. Check `chrome://version` is 121+. If a card appears with an **Errors** button, open it and report the text.
- **Installed, but nothing changes:** click the toolbar icon — the status line says why. The extension cannot run on `chrome://`, the Web Store, PDF viewers, `file://` or other extensions' pages. Already-open tabs are themed by the install step; if one is not, reload it.
- **"The extension has no access to this site" / no permission prompt appeared:** an unpacked extension is granted its site access at install without any prompt. If you (or Chrome) set **Site access** to *On click* or *On specific sites*, the theme cannot run: press **Allow access** in the popup, or open `chrome://extensions` → *Details* → *Site access* → **On all sites**.
- **The icon is not visible:** Chrome hides new extensions in the puzzle-piece menu; pin it there.
- **A site looks wrong:** open the popup → *Contrast audit and DOM report* → copy the report, then try *protect* (to keep a region original), *fix readability*, or per-site custom CSS; or set the site to *always off*. Please open an issue with the report.
- **Site is dark but we darkened it anyway / the other way round:** detection runs at page load. Use per-site *always on* / *always off*.
- **Shortcut does nothing:** another extension may own it — check `chrome://extensions/shortcuts`.
- **Flash of white on first paint:** once the extension knows the theme applies, the first paint is held (dark canvas, hidden `<body>`) for at most 350 ms. At most one frame — the one painted before Chrome returns your settings — can still be light. Sites that paint before `document_start` scripts run cannot be helped.

## How it works

The engine does not know any site's class names. It reads each element's **computed** colours, classifies it as a surface, text, border, icon or protected content, and marks it with `data-acdm-*` attributes. One adopted stylesheet — scoped under `html[data-acdm="on"]`, with a `:host`-scoped copy for shadow roots — maps those marks to design tokens. Work is chunked on idle time; in the test suite a 10 000-element page was processed in about a second on the test machine.

```
extension/   the extension (load this folder)
dev/         tests, Playwright e2e, CSS/icon generators, build script
docs/        screenshots
```

## Development and tests

```bash
npm install
npm test                  # repo checks, service-worker logic, jsdom suites
pip install playwright && playwright install chromium
npm run test:browser      # the same jsdom suites, executed in real Chromium
npm run e2e               # real-Chromium end-to-end on fixture pages
npm run build             # dist/universal-dark-mode-<version>.zip (self-verifying)
npm run gen:css           # styles/*.css are GENERATED by dev/gen_base_css.py — edit the generator
```

What is and is **not** verified is listed honestly in [TESTING.md](TESTING.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## Known limits

- UIs drawn on `<canvas>`, cross-origin images (for icon sampling — browser security) and PDF viewers cannot be restyled. Closed shadow roots are reachable through the extension API and are themed. Cross-origin iframes are themed by their own copy of the extension, independently.
- Heavy sites with unusual CSS may need one protect/readability region or custom CSS.
- Native-dark detection re-runs after load when `<html>`/`<body>` attributes change, on SPA navigation and on OS colour-scheme changes. A site that switches light↔dark through something else (e.g. only an inner container's colours, with `<body>` unchanged) is not noticed: use *Always on / Always off* for that site.
- Not yet tested on a large set of real websites; not published to the Chrome Web Store.

## License

[MIT](LICENSE) — © Universal Dark Mode contributors.
