/*
 * Content guard: decides which DOM subtrees are *content* (never touched) as
 * opposed to *interface*. Nothing here assumes site specific class names;
 * protection comes from (1) element types that carry media, (2) generic
 * semantics, (3) selectors the user adds through the picker / options page.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});
  const K = ACDM.constants;

  // Elements that render arbitrary external or media content. Their subtree is never touched.
  const MEDIA_TAGS = new Set(['video', 'canvas', 'audio', 'iframe', 'frame', 'frameset', 'object', 'embed', 'picture', 'model-viewer', 'portal']);

  class Guard {
    constructor(doc) {
      this.doc = doc;
      this.selector = '';
      this.invalid = [];
      this.signature = '';
    }

    /** Validates selectors one by one (an invalid one must never disable the others). */
    configure(opts) {
      const protect = (opts && opts.protect) || [];
      const preserve = !opts || opts.preserveContent !== false;
      const probe = this.doc.createDocumentFragment();
      const valid = [];
      this.invalid = [];
      for (const sel of protect) {
        try {
          probe.querySelector(sel);
          valid.push(sel);
        } catch (e) {
          this.invalid.push(sel);
        }
      }
      const parts = K.ALWAYS_PROTECT.concat(valid, preserve ? K.CONTENT_HINTS : []);
      this.selector = parts.join(',');
      const sig = parts.join('|');
      const changed = sig !== this.signature;
      this.signature = sig;
      return changed;
    }

    isProtectedRoot(el) {
      if (MEDIA_TAGS.has(el.localName)) return true;
      if (!this.selector) return false;
      try {
        return el.matches(this.selector);
      } catch (e) {
        return false;
      }
    }

    /** True if `el` sits inside a subtree the scanner already marked as protected (crosses shadow roots). */
    insideProtected(el) {
      let n = el;
      while (n) {
        if (n.nodeType === 1 && n.closest && n.closest('[' + K.ATTR.SKIP + ']')) return true;
        const root = n.getRootNode ? n.getRootNode() : null;
        n = root && root.host ? root.host : null;
      }
      return false;
    }

    /**
     * True when the page already ships a dark design. Samples the effective background at five points
     * of the viewport (walking up to the first mostly-opaque ancestor, falling back to the canvas colour).
     * The caller must have removed the theme root attribute first so we measure the page, not ourselves.
     */
    static isNativelyDark(doc) {
      try {
        const win = doc.defaultView;
        const C = ACDM.color;
        const vw = win.innerWidth || 0, vh = win.innerHeight || 0;
        if (!vw || !vh || !doc.body || !doc.documentElement) return false;
        const points = [[0.5, 0.5], [0.5, 0.12], [0.12, 0.5], [0.88, 0.5], [0.5, 0.88]];
        let dark = 0, total = 0;
        for (const [fx, fy] of points) {
          let el = doc.elementFromPoint(Math.floor(vw * fx), Math.floor(vh * fy));
          let y = null;
          while (el && el.nodeType === 1) {
            const c = C.parse(win.getComputedStyle(el).backgroundColor);
            if (c && c.a >= 0.6) { y = C.luminance(c); break; }
            el = el.parentElement;
          }
          if (y === null) {
            // CSS propagates <body>'s background to the canvas when <html> has none.
            const bc = C.parse(win.getComputedStyle(doc.body).backgroundColor);
            if (bc && bc.a >= 0.6) { y = C.luminance(bc); }
          }
          if (y === null) {
            const scheme = win.getComputedStyle(doc.documentElement).colorScheme || '';
            y = /\bdark\b/.test(scheme) && !/\blight\b/.test(scheme) ? 0 : 1; // canvas colour
          }
          total++;
          if (y < K.NATIVE_DARK_MAX_Y) dark++;
        }
        return total > 0 && dark >= 4;
      } catch (e) {
        return false;
      }
    }

    /**
     * Heuristic for iframes: a document that is basically one big piece of media
     * (shared screen, video, slide image/canvas) is content, not interface.
     */
    static isContentFrame(doc) {
      try {
        if (doc.contentType && doc.contentType !== 'text/html') return true;
        const win = doc.defaultView;
        const vw = win.innerWidth || 0, vh = win.innerHeight || 0;
        if (!vw || !vh || !doc.body) return false;
        const text = (doc.body.innerText || '').trim().length;
        if (text > 400) return false;
        let area = 0;
        doc.querySelectorAll('video, canvas, embed, object, img, svg').forEach((n) => {
          const r = n.getBoundingClientRect();
          area += Math.max(0, r.width) * Math.max(0, r.height);
        });
        return area / (vw * vh) >= 0.6;
      } catch (e) {
        return false;
      }
    }
  }

  ACDM.Guard = Guard;
})(typeof globalThis !== 'undefined' ? globalThis : self);
