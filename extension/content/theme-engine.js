/*
 * Theme engine: owns everything "global" about the applied theme —
 * the root attribute, the stylesheet (base rules + palette variables + the
 * optional user CSS) and its adoption into the document and shadow roots.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});
  const { ATTR, LIMITS } = ACDM.constants;

  class ThemeEngine {
    constructor(doc) {
      this.doc = doc;
      this.win = doc.defaultView;
      this.baseCss = '';
      this.varsCss = '';
      this.userCss = '';
      this.forceCss = '';
      this.sheet = null;
      this.shadowSheet = null;
      this.styleEl = null;
      this.shadowRoots = new Set();
      this.on = false;
      this.rootObserver = null;
      this.fights = 0;
      this.fightWindowStart = 0;
    }

    setBaseCss(text) {
      this.baseCss = String(text || '');
    }

    /** Applies (or live-updates) the theme. Cheap enough to call on every slider tick. */
    apply(opts) {
      this.varsCss = ACDM.palette.toCss(ACDM.palette.build(opts));
      this.userCss = this.scopeUserCss(opts.customCss);
      this.forceCss = this.buildForceCss(opts.force);
      this.on = true;
      this.render();
      this.setRootAttr();
      this.watchRoot();
    }

    // User CSS is plain text that only lives locally; it is injected inert via
    // CSSStyleSheet/<style>. @import is stripped so nothing remote can be pulled in.
    scopeUserCss(css) {
      if (typeof css !== 'string' || !css.trim()) return '';
      return css.slice(0, LIMITS.customCss).replace(/@import[^;]*;?/gi, '');
    }

    /**
     * "Fix readability" regions picked by the user: text inside is forced to the theme text colour and
     * the region itself gets an input-like surface. Selectors are validated and can never break out of the rule.
     */
    buildForceCss(list) {
      if (!Array.isArray(list)) return '';
      const probe = this.doc.createDocumentFragment();
      const R = 'html[data-acdm="on"]';
      let css = '';
      for (const sel of list.slice(0, ACDM.constants.LIMITS.selectors)) {
        if (typeof sel !== 'string' || sel.length > ACDM.constants.LIMITS.selectorLength || /[{};@]|\/\*/.test(sel)) continue;
        try { probe.querySelector(sel); } catch (e) { continue; }
        css += R + ' :is(' + sel + '), ' + R + ' :is(' + sel + ') * { color: var(--acdm-text) !important; -webkit-text-fill-color: var(--acdm-text) !important; caret-color: var(--acdm-accent) !important; }\n';
        css += R + ' :is(' + sel + ') { background-color: var(--acdm-input-bg) !important; background-image: none !important; }\n';
      }
      return css;
    }

    setRootAttr() {
      const root = this.doc.documentElement;
      if (root && root.getAttribute(ATTR.ROOT) !== 'on') root.setAttribute(ATTR.ROOT, 'on');
    }

    cssText() {
      return this.baseCss + '\n' + this.varsCss + '\n' + this.forceCss + '\n' + this.userCss;
    }

    /**
     * Stylesheet for shadow trees. Selectors inside a shadow root cannot see <html>, so the root scope
     * `html[data-acdm="on"] ` becomes `:host ` (the theme variables still arrive through inheritance),
     * and rules that style <html> itself are dropped.
     */
    shadowCssText() {
      return this.cssText()
        .replace(/html\[data-acdm="on"\]\s*\{[^}]*\}/g, '')
        .replace(/html\[data-acdm="on"\]\s+/g, ':host ');
    }

    supportsConstructable() {
      try {
        return typeof this.win.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in this.doc && typeof new this.win.CSSStyleSheet().replaceSync === 'function';
      } catch (e) {
        return false;
      }
    }

    render() {
      const css = this.cssText();
      if (this.supportsConstructable()) {
        try {
          if (!this.sheet) this.sheet = new this.win.CSSStyleSheet();
          if (!this.shadowSheet) this.shadowSheet = new this.win.CSSStyleSheet();
          this.sheet.replaceSync(css);
          this.shadowSheet.replaceSync(this.shadowCssText());
          this.adopt(this.doc, this.sheet);
          this.shadowRoots.forEach((r) => this.adopt(r, this.shadowSheet));
          if (this.styleEl) {
            this.styleEl.remove();
            this.styleEl = null;
          }
          return;
        } catch (e) {
          this.sheet = null; // fall through to the <style> fallback
        }
      }
      this.renderStyleElement(css);
    }

    adopt(root, sheet) {
      if (!sheet) return;
      const list = root.adoptedStyleSheets;
      if (!list.includes(sheet)) root.adoptedStyleSheets = list.concat(sheet);
    }

    renderStyleElement(css) {
      if (!this.styleEl) {
        this.styleEl = this.doc.createElement('style');
        this.styleEl.setAttribute(ATTR.STYLE_NODE, '');
      }
      this.styleEl.textContent = css;
      const parent = this.doc.head || this.doc.documentElement;
      if (parent && this.styleEl.parentNode !== parent) parent.appendChild(this.styleEl);
    }

    /** Called by the scanner when it discovers an (open or closed) shadow root. */
    adoptShadowRoot(root) {
      this.shadowRoots.add(root);
      if (this.on && this.shadowSheet) {
        try {
          this.adopt(root, this.shadowSheet);
        } catch (e) { /* detached or foreign root */ }
      } else if (this.on && this.styleEl) {
        const s = this.doc.createElement('style');
        s.setAttribute(ATTR.STYLE_NODE, '');
        s.textContent = this.shadowCssText();
        root.appendChild(s);
      }
    }

    // Some frameworks rewrite <html> attributes wholesale; keep the marker alive,
    // but give up if something is fighting us (never loop).
    watchRoot() {
      if (this.rootObserver || !this.doc.documentElement) return;
      this.rootObserver = new this.win.MutationObserver(() => {
        if (!this.on) return;
        const now = Date.now();
        if (now - this.fightWindowStart > 2000) {
          this.fightWindowStart = now;
          this.fights = 0;
        }
        if (this.doc.documentElement.getAttribute(ATTR.ROOT) !== 'on') {
          if (++this.fights > 15) return;
          this.setRootAttr();
        }
      });
      this.rootObserver.observe(this.doc.documentElement, { attributes: true, attributeFilter: [ATTR.ROOT] });
    }

    /** Removes everything this engine added. */
    remove() {
      this.on = false;
      if (this.rootObserver) {
        this.rootObserver.disconnect();
        this.rootObserver = null;
      }
      const root = this.doc.documentElement;
      if (root) root.removeAttribute(ATTR.ROOT);
      if (this.sheet) {
        const strip = (r) => {
          try {
            r.adoptedStyleSheets = r.adoptedStyleSheets.filter((s) => s !== this.sheet && s !== this.shadowSheet);
          } catch (e) { /* ignore */ }
        };
        strip(this.doc);
        this.shadowRoots.forEach(strip);
      }
      this.sheet = null;
      this.shadowSheet = null;
      if (this.styleEl) {
        this.styleEl.remove();
        this.styleEl = null;
      }
      this.shadowRoots.forEach((r) => {
        try {
          r.querySelectorAll('style[' + ATTR.STYLE_NODE + ']').forEach((n) => n.remove());
        } catch (e) { /* ignore */ }
      });
      this.shadowRoots.clear();
    }
  }

  ACDM.ThemeEngine = ThemeEngine;
})(typeof globalThis !== 'undefined' ? globalThis : self);
