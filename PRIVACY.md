# Privacy

Universal Dark Mode does **not** collect, transmit or sell any data.

- Settings (theme, intensity, per-site choices, custom selectors/CSS) are stored with `chrome.storage.local` on your device only.
- The extension makes **no network requests**. It contains no analytics, no remote code and no third-party libraries.
- It reads the colours/layout of the pages you visit *locally* in order to restyle them. Page content is never stored or sent anywhere.
- Icon colour detection samples pixels only from same-origin images, locally, so no request is made to any third party.

## Why it asks for access to all websites
A dark theme has to run on every page you open, so the extension requests `http://*/*` and `https://*/*` host access (as content scripts). You can switch it off globally (toolbar switch, `Alt+Shift+D`) or per site (`Alt+Shift+S`, or the popup).

Other permissions: `storage` (your settings) and `scripting` (the popup's contrast/DOM report and the element picker run a small packaged function in the current tab). Nothing else is requested; `tabs`, `webRequest`, `cookies`, `history` and `downloads` are not used.
