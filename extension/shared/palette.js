/*
 * Palette builder: turns (theme, intensity, accent) into a set of CSS custom
 * properties. All colours used by the extension flow through these tokens.
 * Text colours are verified against WCAG contrast at build time.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});
  const { THEMES } = ACDM.constants;
  const C = ACDM.color;
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };

  /** Raises lightness until `min` contrast is reached against every background in `bgs`. */
  function ensure(h, s, startL, bgs, min) {
    let l = startL;
    for (; l < 97; l += 1) {
      const c = C.hslToRgb(h, s, l);
      if (bgs.every((b) => C.contrast(c, b) >= min)) break;
    }
    return l;
  }

  function build(opts) {
    opts = opts || {};
    let T = THEMES[opts.theme] || THEMES.midnight;
    if (T.custom) {
      const cc = C.rgbToHsl(C.parse(C.isHex(opts.customColor) ? opts.customColor : ACDM.constants.DEFAULT_CUSTOM_COLOR));
      T = Object.assign({}, T, { hue: cc.h, sat: C.clamp(cc.s, 6, 55) });
    }
    const k = C.clamp(Number.isFinite(+opts.intensity) ? +opts.intensity : 60, 0, 100) / 100;
    // Luminous hues (yellow, green, cyan) look much brighter than blue at the same HSL lightness;
    // pull each surface down to the luminance a neutral surface of that level would have,
    // so text contrast is identical whichever theme colour is chosen.
    const L = T.soft.map((s, i) => s + (T.deep[i] - s) * k).map((l) => {
      const target = Math.min(C.luminance(C.hslToRgb(T.hue, 0, l)), 0.085); // 0.085 keeps 7:1 text reachable
      let x = l;
      while (x > 0 && C.luminance(C.hslToRgb(T.hue, T.sat, x)) > target) x -= 0.25;
      return Math.max(0, x);
    });
    const surf = L.map((l) => C.hslToRgb(T.hue, T.sat, l));
    const hex = (c) => C.toHex(c);
    const t = {};

    L.forEach((l, i) => {
      t['l' + i] = hex(surf[i]);
      t['l' + i + '-hover'] = C.hslToHex(T.hue, T.sat, l + 3.5);
      t['l' + i + '-active'] = C.hslToHex(T.hue, T.sat, l + 6.5);
    });

    const ts = Math.min(T.sat, 16);
    const textL = ensure(T.hue, ts, 90, [surf[4]], 7);
    const mutedL = ensure(T.hue, ts, 70, [surf[4]], 5);
    const faintL = ensure(T.hue, ts, 56, [C.hslToRgb(T.hue, T.sat, (L[0] + L[1]) / 2)], 4.5);
    t.text = C.hslToHex(T.hue, ts, textL);
    t['text-muted'] = C.hslToHex(T.hue, ts, mutedL);
    t['text-faint'] = C.hslToHex(T.hue, ts, faintL);

    t.border = C.hslToHex(T.hue, T.sat * 0.8, L[3] + 6);
    t['border-strong'] = C.hslToHex(T.hue, T.sat * 0.8, L[3] + 15);
    t['input-bg'] = C.hslToHex(T.hue, T.sat, (L[0] + L[1]) / 2);
    t['scroll-thumb'] = C.hslToHex(T.hue, T.sat * 0.6, L[3] + 9);
    t['scroll-thumb-hover'] = C.hslToHex(T.hue, T.sat * 0.6, L[3] + 18);
    t['scroll-track'] = t.l0;
    t.shadow = 'rgba(0, 0, 0, 0.45)';
    t['shadow-lg'] = '0 0 0 1px ' + t.border + ', 0 10px 30px rgba(0, 0, 0, 0.5)';

    // Accent
    let acc = C.parse(C.isHex(opts.accent) ? opts.accent : '#6ea8fe');
    const ah = C.rgbToHsl(acc);
    const accentTextL = ensure(ah.h, ah.s, Math.max(ah.l, 55), [surf[3]], 4.5);
    t.accent = C.toHex(acc);
    t['accent-hover'] = C.hslToHex(ah.h, ah.s, Math.min(ah.l + 8, 92));
    t['accent-text'] = C.hslToHex(ah.h, ah.s, accentTextL);
    t['accent-soft'] = 'rgba(' + [acc.r, acc.g, acc.b].join(', ') + ', 0.18)';
    t['accent-contrast'] = C.lstar(acc) > 58 ? '#0b0f19' : '#ffffff';
    t.selection = 'rgba(' + [acc.r, acc.g, acc.b].join(', ') + ', 0.38)';

    // ── Semantic tokens (what components should reference) ──
    const mix = (fg, bg, w) => C.toHex(C.over({ r: fg.r, g: fg.g, b: fg.b, a: w }, bg));
    t['bg-app'] = t.l0;
    t['bg-secondary'] = t['input-bg'];
    t['surface-primary'] = t.l1;
    t['surface-secondary'] = t.l2;
    t['surface-elevated'] = t.l3;
    t['surface-floating'] = t.l4;
    t['surface-selected'] = mix(acc, surf[2], 0.2);
    t['surface-hover'] = t['l2-hover'];
    t['surface-active'] = t['l2-active'];
    t['surface-disabled'] = t.l1;
    t['text-primary'] = t.text;
    t['text-secondary'] = t['text-muted'];
    t['text-tertiary'] = C.hslToHex(T.hue, ts, ensure(T.hue, ts, 62, [surf[3]], 4.5));
    t['text-disabled'] = C.hslToHex(T.hue, ts, ensure(T.hue, ts, 40, [surf[2]], 3));
    t['text-placeholder'] = t['text-faint'];
    t['text-inverse'] = C.hslToHex(T.hue, Math.min(T.sat, 20), 8);
    t['text-link'] = t['accent-text'];
    t['text-interactive'] = t['accent-text'];
    t['text-selected'] = t.text;
    t['border-subtle'] = C.hslToHex(T.hue, T.sat * 0.8, L[2] + 4);
    t['border-focus'] = t['accent-text'];
    t['border-selected'] = t['accent-text'];
    t.divider = C.hslToHex(T.hue, T.sat * 0.8, L[1] + 5);
    t['input-border'] = C.hslToHex(T.hue, T.sat * 0.8, L[3] + 9);
    t['state-loading'] = t['accent-soft'];

    // Hue families: tinted surfaces (for pastel light backgrounds) and readable text.
    for (let n = 0; n < 12; n++) {
      const h = n * 30;
      const bg = C.hslToRgb(h, 34, Math.max(L[2] + 3, 14));
      t['tint-' + n] = C.toHex(bg);
      const tl = ensure(h, 72, 66, [bg, surf[3]], 4.6);
      t['hue-' + n] = C.hslToHex(h, 72, tl);
    }
    return t;
  }

  /** Serialises tokens into a rule that defines the custom properties on the root. */
  function toCss(tokens) {
    const body = Object.keys(tokens).map((k) => '--acdm-' + k + ':' + tokens[k] + ';').join('');
    return 'html[data-acdm="on"]{' + body + '}\n';
  }

  /** Small swatch set used by the popup to preview a theme. */
  function preview(opts) {
    const t = build(opts);
    return { bg: t.l0, s1: t.l1, s2: t.l2, s3: t.l3, s4: t.l4, text: t.text, muted: t['text-muted'], border: t.border, accent: t.accent };
  }

  ACDM.palette = { build, toCss, preview };
})(typeof globalThis !== 'undefined' ? globalThis : self);
