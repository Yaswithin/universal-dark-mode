/*
 * Colour utilities (parsing, HSL conversion, perceptual lightness, contrast).
 * Pure functions, no DOM access.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});

  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const cache = new Map();
  const RGB = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%)?)?\s*\)$/;
  const SRGB = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%)?)?\s*\)$/;
  const HEX = /^#([0-9a-f]{3,8})$/;
  const NAMED = { white: [255, 255, 255], black: [0, 0, 0] };

  function alphaOf(v, pct) {
    if (v === undefined) return 1;
    const n = parseFloat(v);
    return clamp(pct ? n / 100 : n, 0, 1);
  }

  /** Parses a CSS colour string as returned by getComputedStyle. Returns {r,g,b,a} or null. */
  function parse(str) {
    if (!str) return null;
    const hit = cache.get(str);
    if (hit !== undefined) return hit;
    const s = String(str).trim().toLowerCase();
    let out = null;
    let m;
    if (s === 'transparent') out = { r: 0, g: 0, b: 0, a: 0 };
    else if ((m = RGB.exec(s))) out = { r: +m[1], g: +m[2], b: +m[3], a: alphaOf(m[4], m[5]) };
    else if ((m = SRGB.exec(s))) out = { r: +m[1] * 255, g: +m[2] * 255, b: +m[3] * 255, a: alphaOf(m[4], m[5]) };
    else if ((m = HEX.exec(s))) {
      let h = m[1];
      if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
      if (h.length === 6 || h.length === 8) {
        out = { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
      }
    } else if (NAMED[s]) out = { r: NAMED[s][0], g: NAMED[s][1], b: NAMED[s][2], a: 1 };
    if (cache.size > 3000) cache.clear();
    cache.set(str, out);
    return out;
  }

  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  /** WCAG relative luminance (0..1). */
  const luminance = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  /** CIE L* (0..100), perceptually uniform lightness. */
  function lstar(c) {
    const y = luminance(c);
    return y > 0.008856 ? 116 * Math.cbrt(y) - 16 : 903.3 * y;
  }
  const chroma = (c) => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  const contrast = (a, b) => {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  /** Composite a (possibly translucent) colour over an opaque background. */
  function over(fg, bg) {
    const a = fg.a === undefined ? 1 : fg.a;
    if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  }

  function rgbToHsl(c) {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0, s = 0;
    if (d !== 0) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h, s: s * 100, l: l * 100 };
  }
  const hue = (c) => rgbToHsl(c).h;
  const hueBucket = (h) => Math.round((((h % 360) + 360) % 360) / 30) % 12;

  function hslToRgb(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clamp(s, 0, 100) / 100;
    l = clamp(l, 0, 100) / 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255), a: 1 };
  }
  const toHex = (c) => '#' + [c.r, c.g, c.b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  const hslToHex = (h, s, l) => toHex(hslToRgb(h, s, l));
  const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

  ACDM.color = { parse, luminance, lstar, chroma, contrast, over, rgbToHsl, hue, hueBucket, hslToRgb, hslToHex, toHex, isHex, clamp };
})(typeof globalThis !== 'undefined' ? globalThis : self);
