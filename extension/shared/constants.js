/*
 * Shared constants. Loaded in every context (content script, service worker,
 * popup, options). Pure data: no DOM, no chrome.* access.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});

  // Each theme describes five surface levels (0 = app background … 4 = overlays)
  // as HSL lightness values. "soft" is intensity 0, "deep" is intensity 100.
  const THEMES = Object.freeze({
    midnight: Object.freeze({ id: 'midnight', hue: 224, sat: 30, soft: [13, 17, 22, 28, 34], deep: [6, 9.5, 14, 19, 25] }),
    graphite: Object.freeze({ id: 'graphite', hue: 215, sat: 7, soft: [16, 20, 25, 30, 33], deep: [9, 12.5, 17, 22, 28] }),
    slate: Object.freeze({ id: 'slate', hue: 207, sat: 17, soft: [15, 19, 24, 29, 33], deep: [8, 11.5, 16, 21, 27] }),
    oled: Object.freeze({ id: 'oled', hue: 220, sat: 9, soft: [2, 6, 10, 15, 20], deep: [0, 3.5, 7, 11, 16] }),
    // Hue/saturation are derived from the user's own colour (settings.customColor).
    custom: Object.freeze({ id: 'custom', custom: true, hue: 262, sat: 30, soft: [13, 17, 22, 28, 34], deep: [6, 9.5, 14, 19, 25] })
  });

  ACDM.constants = Object.freeze({
    VERSION: '2.1.0',
    STORAGE_KEY: 'acdm.settings',
    SCHEMA_VERSION: 1,

    // Frames whose URL path contains one of these are always interface (never treated as content).
    // Empty by default; add path fragments of app frames that are wrongly treated as content.
    UI_FRAME_PATHS: Object.freeze([]),

    // A page whose sampled background has WCAG luminance below this is considered natively dark.
    NATIVE_DARK_MAX_Y: 0.12,

    // First paint is held (dark canvas, hidden body) at most this long while the theme is being applied.
    PAINT_HOLD_MS: 350,
    // A live theme change is cross-faded (View Transitions) only if the previous one was this long ago.
    FADE_MIN_GAP_MS: 700,

    // Stylesheets in cascade order (served to content scripts by the service worker).
    STYLE_FILES: Object.freeze(['styles/surfaces.css', 'styles/typography.css', 'styles/icons.css', 'styles/components.css', 'styles/interactive-states.css', 'styles/content-protection.css']),

    THEMES,
    THEME_ORDER: Object.freeze(['midnight', 'graphite', 'slate', 'oled', 'custom']),
    DEFAULT_CUSTOM_COLOR: '#5b4bdb',
    FRAME_MODES: Object.freeze(['smart', 'top', 'all']),
    ACCENT_PRESETS: Object.freeze(['#6ea8fe', '#a78bfa', '#2dd4bf', '#4ade80', '#fbbf24', '#fb923c', '#fb7185', '#f472b6']),

    // DOM attributes written by the scanner. Everything the extension changes
    // on the page is one of these, which is what makes it fully reversible.
    ATTR: Object.freeze({
      ROOT: 'data-acdm',
      SURFACE: 'data-acdm-s',
      HUE: 'data-acdm-h',
      TEXT: 'data-acdm-c',
      BORDER: 'data-acdm-bd',
      INTERACTIVE: 'data-acdm-i',
      SKIP: 'data-acdm-skip',
      ICON: 'data-acdm-ic',
      FILL: 'data-acdm-f',
      STROKE: 'data-acdm-st',
      GRADIENT: 'data-acdm-g',
      STYLE_NODE: 'data-acdm-style'
    }),

    // Structure-agnostic protection rules. No site specific class names are
    // assumed here; site specific selectors are added by the user (picker/options).
    ALWAYS_PROTECT: Object.freeze(['[data-acdm-protect]']),
    CONTENT_HINTS: Object.freeze(['figure', '[role="img"]']),

    LIMITS: Object.freeze({ selectors: 40, selectorLength: 300, customCss: 20000, hosts: 50, sites: 200 }),

    MSG: Object.freeze({
      GET_CSS: 'acdm:get-css',
      STATUS: 'acdm:status',
      STATS: 'acdm:stats',
      PICK: 'acdm:pick',
      PICK_CANCEL: 'acdm:pick-cancel',
      RESCAN: 'acdm:rescan'
    })
  });
})(typeof globalThis !== 'undefined' ? globalThis : self);
