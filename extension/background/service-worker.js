/*
 * Background service worker (MV3).
 *  - serves the stylesheet bundle to content scripts (single source of truth: styles/*.css)
 *  - updates the toolbar icon per tab, handles the keyboard shortcut
 * No network access, no remote code, no telemetry.
 */
importScripts('../shared/constants.js', '../shared/color.js', '../shared/settings.js');

const K = self.ACDM.constants;
const S = self.ACDM.settings;
const ICON_ON = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png' };
const ICON_OFF = { 16: 'icons/off-16.png', 32: 'icons/off-32.png', 48: 'icons/off-48.png' };

let cssPromise = null;
function getBaseCss() {
  if (!cssPromise) {
    cssPromise = Promise.all(K.STYLE_FILES.map((f) => fetch(chrome.runtime.getURL(f)).then((r) => {
      if (!r.ok) throw new Error(f + ' ' + r.status);
      return r.text();
    })))
      .then((parts) => parts.join('\n'))
      .catch((e) => {
        cssPromise = null;
        throw e;
      });
  }
  return cssPromise;
}

function setTabIcon(tabId, active) {
  chrome.action.setIcon({ tabId, path: active ? ICON_ON : ICON_OFF }).catch(() => {});
  chrome.action.setTitle({ tabId, title: active ? 'Universal Dark Mode — on' : 'Universal Dark Mode — off' }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || sender.id !== chrome.runtime.id) return;
  const M = K.MSG;
  if (msg.type === M.GET_CSS) {
    getBaseCss().then((css) => sendResponse({ css }), () => sendResponse({ css: '' }));
    return true;
  }
  if (msg.type === M.STATUS) {
    if (sender.tab && sender.frameId === 0) setTabIcon(sender.tab.id, !!msg.active);
    return;
  }
  if (msg.type === M.PICK_CANCEL && sender.tab) {
    chrome.tabs.sendMessage(sender.tab.id, { type: M.PICK_CANCEL }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  try {
    if (command === 'toggle-dark-mode') {
      await S.update((d) => { d.global.enabled = !d.global.enabled; });
    } else if (command === 'toggle-site') {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const u = tab && tab.url ? new URL(tab.url) : null;
      const host = u && /^https?:$/.test(u.protocol) ? S.normHost(u.hostname) : '';
      if (host) await S.update((d) => { const site = S.getSite(d, host); site.mode = site.mode === 'off' ? 'on' : 'off'; });
    }
  } catch (e) { /* ignore */ }
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await S.update(() => undefined); // writes defaults / migrates the stored schema (drops the legacy customHosts list)
  } catch (e) { console.warn('[ACDM] install setup failed', e); }
});
