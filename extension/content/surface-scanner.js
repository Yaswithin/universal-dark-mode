/*
 * Surface scanner — the structure-agnostic part of the theme.
 *
 * It does not know Adobe Connect's class names. Instead it classifies elements
 * by their *computed* look: light neutral backgrounds become dark surface
 * levels, pastel backgrounds become tinted dark surfaces, dark text becomes
 * light text, light borders become subtle borders, small dark icons are lifted.
 * Results are written as data-acdm-* attributes only (never inline styles),
 * so removing the attributes restores the page exactly.
 *
 * Performance model: work is chunked on idle time with a per-slice budget,
 * mutations are queued and de-duplicated, "hot" elements that change every few
 * milliseconds (animations, meters) are ignored, and our own writes are
 * invisible to the observer because it only watches class/style/childList.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});
  const { ATTR } = ACDM.constants;
  const C = ACDM.color;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WHITE = { r: 255, g: 255, b: 255, a: 1 };
  const SKIP_TAGS = new Set(['script', 'style', 'link', 'meta', 'head', 'title', 'noscript', 'template', 'br', 'wbr', 'base', 'area', 'source', 'track', 'param', 'datalist']);
  const SVG_SKIP = new Set(['defs', 'clippath', 'mask', 'pattern', 'lineargradient', 'radialgradient', 'filter', 'marker', 'symbol', 'title', 'desc', 'metadata', 'style', 'script']);
  const TEXT_FORM = new Set(['input', 'textarea', 'select', 'button', 'option', 'optgroup', 'meter', 'progress']);
  const INTERACTIVE_TAGS = new Set(['a', 'button', 'summary', 'select', 'option', 'label']);
  const INTERACTIVE_ROLE = /^(button|tab|menuitem|menuitemcheckbox|menuitemradio|option|link|treeitem|switch|checkbox|radio|row|gridcell)$/;
  const OVERLAY_ROLE = /^(dialog|alertdialog|menu|listbox|tooltip)$/;
  const MARKS = [ATTR.SURFACE, ATTR.HUE, ATTR.TEXT, ATTR.BORDER, ATTR.INTERACTIVE, ATTR.SKIP, ATTR.ICON, ATTR.FILL, ATTR.STROKE, ATTR.GRADIENT];
  const MARK_SELECTOR = MARKS.map((a) => '[' + a + ']').join(',');

  const T = {
    LIGHT_BG: 60,        // L* above which a background is considered "light"
    PASTEL: 85,          // coloured backgrounds lighter than this become tinted dark surfaces
    CHROMA_TINT: 16,     // below this chroma a colour counts as neutral
    MIN_ALPHA_BG: 0.4,
    TEXT_DARK: 52,       // text darker than this needs lifting on dark surfaces
    TEXT_PRIMARY: 28,
    BORDER_LIGHT: 65,
    ICON_MAX: 40,
    SVG_UI_MAX: 96,
    ICON_DARK_L: 42,
    ICON_MONO_CHROMA: 60, // icons more colourful than this carry meaning and are preserved
    BG_ICON_MAX: 48,
    HOT_LIMIT: 12,
    SUBTREE_DEEP_MAX: 300,
    QUEUE_COLLAPSE: 4000
  };

  const DARK_Y = 0.2; // surfaces below this relative luminance count as dark
  const yFromL = (L) => (L > 8 ? Math.pow((L + 16) / 116, 3) : L / 903.3);
  const MIN_CONTRAST = 4.5;

  const hasOwnText = (el) => {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
    }
    return false;
  };

  function nextLevel(parent, L, cap) {
    const d = L - parent.L;
    if (Math.abs(d) <= 1.5) return parent.level;
    return Math.min(cap, parent.level + (d < -9 ? 2 : 1));
  }

  const contrastY = (y1, y2) => (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
  const grayFor = (y) => { const v = Math.round(255 * Math.pow(Math.max(0, Math.min(1, y)), 1 / 2.2)); return { r: v, g: v, b: v, a: 1 }; };

  /** True when `c` (as it will really be painted over a surface of luminance bgY) is hard to read. */
  function unreadable(c, bgY) {
    if (c.a < 0.05) return false;
    const actual = c.a < 1 ? C.over(c, grayFor(bgY)) : c;
    return contrastY(C.luminance(actual), bgY) < MIN_CONTRAST;
  }

  /**
   * Returns the data-acdm-c value for a text colour that would be unreadable on the
   * themed surface behind it, or null if it is fine. Decided by real contrast, not a fixed threshold.
   */
  function planText(c, bgY) {
    if (!unreadable(c, bgY)) return null;
    const col = c.a < 1 ? C.over(c, WHITE) : c; // design intent: translucent dark text was meant for a light page
    const L = C.lstar(col);
    if (C.chroma(col) < T.CHROMA_TINT) return L < T.TEXT_PRIMARY || L >= 70 ? '1' : '2';
    const h = C.hue(col);
    if (h >= 195 && h <= 255) return 'a'; // link-like blues follow the accent colour
    return 'h' + C.hueBucket(h);
  }

  const styleSignature = (s) =>
    s ? s.split(';').filter((d) => /^\s*(background|color|border|fill|stroke)/i.test(d)).map((d) => d.trim()).sort().join(';') : '';

  class SurfaceScanner {
    constructor(opts) {
      this.doc = opts.doc;
      this.win = this.doc.defaultView;
      this.guard = opts.guard;
      this.engine = opts.engine;
      this.opts = { adaptiveIcons: true, debug: false };
      this.levelY = [0.005, 0.011, 0.02, 0.04, 0.06];
      this.rootCtx = { level: 0, L: 100, dark: true, Y: this.levelY[0] };
      this.active = false;
      this.observer = null;
      this.roots = new Set();
      this.pending = new Map();
      this.job = null;
      this.scheduled = false;
      this.idleId = 0;
      this.timerId = 0;
      this.fullTimer = 0;
      this.fullRescanTimes = [];
      this.ctxMemo = new WeakMap();
      this.touched = new WeakSet();
      this.hits = new WeakMap();
      this.iconCache = new Map();
      this.iconWaiters = new Map();
      this.errors = 0;
      this.bgMemo = new Map();
      this.onInput = null;
      // Elements already classified in the current work cycle (reset whenever the queue drains): a parser that
      // appends a node and then its children must not make every node be processed twice.
      this.visited = new WeakSet();
      this.lateHosts = [];
      this.sweepTimer = 0;
      this.sheetCount = -1;
      this.onDrain = null;
      this.stats = this.freshStats();
    }

    freshStats() {
      return { elements: 0, surfaces: 0, tinted: 0, texts: 0, borders: 0, icons: 0, svg: 0, protectedRoots: 0, shadowRoots: 0, hot: 0, errors: 0, audit: 0 };
    }

    configure(opts) {
      this.opts = Object.assign(this.opts, opts);
      if (opts && Array.isArray(opts.levelY) && opts.levelY.length === 5) {
        this.levelY = opts.levelY.slice();
        this.rootCtx = { level: 0, L: 100, dark: true, Y: this.levelY[0] };
      }
    }

    // ───────────────────────── lifecycle ─────────────────────────

    start() {
      if (this.active) return;
      this.active = true;
      this.stats = this.freshStats();
      this.errors = 0;
      this.ctxMemo = new WeakMap();
      this.touched = new WeakSet();
      this.visited = new WeakSet();
      this.lateHosts = [];
      this.sheetCount = this.doc.styleSheets ? this.doc.styleSheets.length : -1;
      this.observer = new this.win.MutationObserver((recs) => this.onMutations(recs));
      // Typing creates new text nodes / inline styles inside editors: re-check the edited region right away.
      this.onInput = (e) => {
        const t = e.target;
        if (!t || t.nodeType !== 1) return;
        const host = (t.closest && t.closest('[contenteditable]')) || t;
        if (!this.isHot(host)) this.enqueue(host, 'class');
      };
      this.doc.addEventListener('input', this.onInput, true);
      const root = this.doc.documentElement;
      if (root) {
        this.observeRoot(root);
        this.enqueue(root, 'tree');
      }
    }

    stop() {
      this.active = false;
      if (this.observer) this.observer.disconnect();
      this.observer = null;
      if (this.onInput) this.doc.removeEventListener('input', this.onInput, true);
      this.onInput = null;
      this.cancelScheduled();
      clearTimeout(this.fullTimer);
      clearTimeout(this.sweepTimer);
      this.sweepTimer = 0;
      this.lateHosts = [];
      this.pending.clear();
      this.job = null;
      this.roots.forEach((r) => {
        try {
          r.querySelectorAll(MARK_SELECTOR).forEach((el) => MARKS.forEach((a) => el.removeAttribute(a)));
        } catch (e) { /* detached root */ }
      });
      this.roots.clear();
      this.iconWaiters.clear();
      this.ctxMemo = new WeakMap();
      this.touched = new WeakSet();
    }

    observeRoot(root) {
      this.roots.add(root);
      this.observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style'],
        attributeOldValue: true
      });
    }

    rescanAll() {
      if (!this.active) return;
      this.job = null;
      this.pending.clear();
      this.visited = new WeakSet();
      this.sheetCount = this.doc.styleSheets ? this.doc.styleSheets.length : -1;
      this.roots.forEach((r) => {
        if (r.nodeType === 9) {
          if (r.documentElement) this.enqueue(r.documentElement, 'tree');
        } else {
          Array.from(r.children).forEach((c) => this.enqueue(c, 'tree'));
        }
      });
    }

    /** Cheap safety net for DOMContentLoaded/load: rescan only if stylesheets were added that we have not seen. */
    rescanIfSheetsChanged() {
      if (!this.active || !this.doc.styleSheets) return;
      if (this.doc.styleSheets.length !== this.sheetCount) this.requestFullRescan();
    }

    isIdle() {
      return !this.job && this.pending.size === 0;
    }

    // Style/link changes cannot be observed per element; fall back to a throttled full rescan.
    requestFullRescan() {
      if (!this.active) return;
      const now = Date.now();
      this.fullRescanTimes = this.fullRescanTimes.filter((t) => now - t < 30000);
      const delay = this.fullRescanTimes.length >= 4 ? 8000 : 500;
      clearTimeout(this.fullTimer);
      this.fullTimer = setTimeout(() => {
        this.fullRescanTimes.push(Date.now());
        this.rescanAll();
      }, delay);
    }

    // ───────────────────────── queue ─────────────────────────

    enqueue(el, mode) {
      if (!this.active || !el || el.nodeType !== 1) return;
      if (SKIP_TAGS.has(el.localName)) return;
      if (this.guard.insideProtected(el)) return;
      const prev = this.pending.get(el);
      if (prev === 'tree' || (prev === 'class' && mode === 'shallow')) {
        this.schedule();
        return;
      }
      this.pending.set(el, mode);
      if (this.pending.size > T.QUEUE_COLLAPSE) {
        this.rescanAll();
        return;
      }
      this.schedule();
    }

    isHot(el) {
      const now = Date.now();
      let h = this.hits.get(el);
      if (!h || now - h.t > 1000) {
        h = { t: now, n: 0 };
        this.hits.set(el, h);
      }
      if (++h.n > T.HOT_LIMIT) {
        if (h.n === T.HOT_LIMIT + 1) this.stats.hot++;
        return true;
      }
      return false;
    }

    onMutations(records) {
      let needFull = false;
      for (const r of records) {
        const t = r.target;
        if (r.type === 'attributes') {
          if (!t || t.nodeType !== 1 || this.isHot(t)) continue;
          if (r.attributeName === 'style' && styleSignature(r.oldValue) === styleSignature(t.getAttribute('style'))) continue;
          this.enqueue(t, r.attributeName === 'class' ? 'class' : 'shallow');
        } else if (r.type === 'childList') {
          if (t && t.nodeType === 1 && t.localName === 'style' && !t.hasAttribute(ATTR.STYLE_NODE)) needFull = true;
          for (const n of r.addedNodes) {
            if (n.nodeType === 1) {
              const tag = n.localName;
              if ((tag === 'style' || (tag === 'link' && /stylesheet/i.test(n.getAttribute('rel') || ''))) && !n.hasAttribute(ATTR.STYLE_NODE)) needFull = true;
              else {
                this.unvisit(n);
                this.enqueue(n, 'tree');
              }
            } else if (n.nodeType === 3 && t && t.nodeType === 1 && /\S/.test(n.nodeValue)) {
              this.enqueue(t, 'shallow');
            }
          }
        }
      }
      if (needFull) this.requestFullRescan();
    }

    // ───────────────────────── scheduling ─────────────────────────

    schedule() {
      if (this.scheduled || !this.active) return;
      this.scheduled = true;
      if (typeof this.win.requestIdleCallback === 'function') {
        this.idleId = this.win.requestIdleCallback((dl) => this.run(dl), { timeout: 150 });
      } else {
        this.timerId = this.win.setTimeout(() => this.run(null), 16);
      }
    }

    cancelScheduled() {
      this.scheduled = false;
      if (this.idleId && typeof this.win.cancelIdleCallback === 'function') this.win.cancelIdleCallback(this.idleId);
      if (this.timerId) this.win.clearTimeout(this.timerId);
      this.idleId = 0;
      this.timerId = 0;
    }

    run(deadline) {
      this.scheduled = false;
      if (!this.active) return;
      const slice = deadline && typeof deadline.timeRemaining === 'function' ? Math.min(12, Math.max(4, deadline.timeRemaining())) : 8;
      const started = performance.now();
      const finished = this.process(() => performance.now() - started > slice);
      if (!finished) this.schedule();
    }

    /** Synchronous drain — used by tests and for deterministic rescans. */
    flushSync() {
      this.cancelScheduled();
      this.process(() => false);
    }

    /** Processes jobs until the queue is empty or `shouldYield()` says stop. Returns true when drained. */
    process(shouldYield) {
      let counter = 0;
      this.bgMemo = new Map();
      for (;;) {
        if (!this.job) {
          const next = this.nextJob();
          if (!next) {
            this.visited = new WeakSet();
            if (typeof this.onDrain === 'function') {
              try { this.onDrain(); } catch (e) { /* listener errors must not break scanning */ }
            }
            return true;
          }
          this.job = next;
        }
        const job = this.job;
        while (job.stack.length) {
          const el = job.stack.pop();
          if (job.deep && el !== job.root && this.visited.has(el)) continue; // already classified in this cycle
          let descend = false;
          try {
            descend = this.processElement(el);
            this.visited.add(el);
          } catch (e) {
            this.stats.errors = ++this.errors;
            if (this.opts.debug) console.warn('[ACDM] scan error', e);
            if (this.errors > 200) {
              this.stop();
              return true;
            }
          }
          if (descend && job.deep) this.pushChildren(job, el);
          if ((++counter & 15) === 0 && shouldYield()) return false;
        }
        this.job = null;
      }
    }

    nextJob() {
      for (;;) {
        const it = this.pending.entries().next();
        if (it.done) return null;
        const [el, mode] = it.value;
        this.pending.delete(el);
        if (!el.isConnected) continue;
        if (mode === 'tree' && this.visited.has(el)) continue; // reached through its parent's deep job already
        let deep = mode === 'tree';
        if (mode === 'class') deep = el.getElementsByTagName('*').length <= T.SUBTREE_DEEP_MAX;
        return { root: el, deep, stack: [el] };
      }
    }

    pushChildren(job, el) {
      const kids = el.children;
      for (let i = kids.length - 1; i >= 0; i--) job.stack.push(kids[i]);
      const sr = this.shadowOf(el);
      if (!sr && el.localName.indexOf('-') > 0) this.trackLateHost(el);
      if (sr) {
        if (!this.roots.has(sr) && this.observer) {
          this.observeRoot(sr);
          this.stats.shadowRoots++;
          if (this.engine) this.engine.adoptShadowRoot(sr);
        }
        const sk = sr.children;
        for (let i = sk.length - 1; i >= 0; i--) job.stack.push(sk[i]);
      }
    }

    unvisit(n) {
      if (!this.visited.has(n)) return;
      this.visited.delete(n);
      const all = n.getElementsByTagName('*');
      for (let i = 0; i < all.length; i++) this.visited.delete(all[i]);
    }

    // Custom elements often attach their shadow root a little after being created. There is no DOM event for
    // that, so remember such hosts and look again a few times (1.2 s, 3.5 s, 9 s); then stop (bounded work).
    trackLateHost(el) {
      if (typeof WeakRef !== 'function' || this.lateHosts.length >= 3000) return;
      this.lateHosts.push(new WeakRef(el));
      if (this.sweepTimer) return;
      const delays = [1200, 3500, 9000];
      let i = 0;
      const step = () => {
        this.sweepTimer = 0;
        if (!this.active) return;
        this.sweepLateShadows();
        if (++i < delays.length) this.sweepTimer = setTimeout(step, delays[i]);
        else this.lateHosts = [];
      };
      this.sweepTimer = setTimeout(step, delays[0]);
    }

    sweepLateShadows() {
      const keep = [];
      for (const ref of this.lateHosts) {
        const el = ref.deref();
        if (!el || !el.isConnected) continue;
        const sr = this.shadowOf(el);
        if (sr && !this.roots.has(sr)) {
          this.visited.delete(el);
          this.enqueue(el, 'tree'); // pushChildren() observes the new root, adopts the stylesheet, walks it
        } else if (!sr) {
          keep.push(ref);
        }
      }
      this.lateHosts = keep;
    }

    shadowOf(el) {
      try {
        const c = g.chrome;
        if (c && c.dom && typeof c.dom.openOrClosedShadowRoot === 'function') return c.dom.openOrClosedShadowRoot(el);
      } catch (e) { /* fall back */ }
      return el.shadowRoot || null;
    }

    // ───────────────────────── classification ─────────────────────────

    parentCtx(el) {
      let p = el.parentElement;
      if (!p) {
        const pn = el.parentNode;
        p = pn && pn.nodeType === 11 ? pn.host : null;
      }
      return (p && this.ctxMemo.get(p)) || this.rootCtx;
    }

    strip(el) {
      MARKS.forEach((a) => el.removeAttribute(a));
    }

    protect(el, pctx) {
      el.setAttribute(ATTR.SKIP, '');
      this.touched.add(el);
      if (el.firstElementChild) {
        el.querySelectorAll(MARK_SELECTOR).forEach((n) => MARKS.forEach((a) => n.removeAttribute(a)));
      }
      this.ctxMemo.set(el, pctx);
      this.stats.protectedRoots++;
    }

    set(el, attr, value) {
      el.setAttribute(attr, value);
      this.touched.add(el);
    }

    /** Classifies one element. Returns true if its children should be visited. */
    processElement(el) {
      const tag = el.localName;
      const tagLc = tag.toLowerCase();
      if (SKIP_TAGS.has(tagLc)) return false;
      const pctx = this.parentCtx(el);
      if (this.touched.has(el)) this.strip(el);
      if (this.guard.isProtectedRoot(el)) {
        this.protect(el, pctx);
        return false;
      }
      this.stats.elements++;
      // <html>'s own background is painted by the theme (canvas colour) and must not become the parent context,
      // otherwise a white <body> would be classed one level above a "dark" root in real browsers.
      if (el === this.doc.documentElement) {
        this.ctxMemo.set(el, pctx);
        return true;
      }
      const cs = this.win.getComputedStyle(el);

      if (el.namespaceURI === SVG_NS) return this.processSvg(el, tagLc, cs, pctx);

      // ── background ──
      const bgc = C.parse(cs.backgroundColor);
      let own = null;
      let gradientLight = false;
      if (bgc && bgc.a >= T.MIN_ALPHA_BG) {
        own = { L: C.lstar(C.over(bgc, WHITE)), chroma: C.chroma(bgc), hue: C.hue(bgc) };
      }
      const bi = cs.backgroundImage;
      if (bi && bi !== 'none' && bi.indexOf('url(') === -1 && bi.indexOf('gradient(') !== -1) {
        const gl = this.gradientLightness(bi);
        if (gl !== null) {
          gradientLight = true;
          if (!own) own = { L: gl, chroma: 0, hue: 0 };
        }
      }

      let ctx = pctx;
      let surface = null;
      if (own) {
        if (own.L >= T.LIGHT_BG) {
          if (own.chroma < T.CHROMA_TINT) {
            let level = nextLevel(pctx, own.L, 3);
            const role = el.getAttribute('role') || '';
            if (OVERLAY_ROLE.test(role)) level = 4;
            else if (this.looksLikeOverlay(el, cs)) level = Math.max(level, 3);
            surface = String(level);
            ctx = { level, L: own.L, dark: true, Y: this.levelY[level] };
          } else if (own.L >= T.PASTEL) {
            const level = Math.min(3, Math.max(2, pctx.level + 1));
            surface = 't';
            this.set(el, ATTR.HUE, String(C.hueBucket(own.hue)));
            ctx = { level, L: own.L, dark: true, Y: this.levelY[level] * 1.15 };
          } else {
            ctx = { level: pctx.level, L: own.L, dark: false, Y: yFromL(own.L) }; // saturated mid/bright colour: keep it
          }
        } else {
          ctx = { level: pctx.level, L: own.L, dark: true, Y: yFromL(own.L) }; // natively dark/mid: keep it
        }
      }
      if (surface !== null) {
        this.set(el, ATTR.SURFACE, surface);
        if (surface === 't') this.stats.tinted++;
        else this.stats.surfaces++;
        if (gradientLight) this.set(el, ATTR.GRADIENT, '1');
        const role = el.getAttribute('role') || '';
        if (cs.cursor === 'pointer' || INTERACTIVE_TAGS.has(tagLc) || el.hasAttribute('tabindex') || INTERACTIVE_ROLE.test(role)) {
          this.set(el, ATTR.INTERACTIVE, '1');
        }
      }

      // ── text ──
      let hasText = TEXT_FORM.has(tagLc) || hasOwnText(el) || el.isContentEditable === true;
      if (!hasText && !el.firstElementChild && el.classList.length) hasText = this.hasPseudoContent(el);
      if (ctx.Y < DARK_Y) {
        if (hasText) {
          const tc = C.parse(cs.color);
          const p = tc && planText(tc, ctx.Y);
          if (p) {
            this.set(el, ATTR.TEXT, p);
            this.stats.texts++;
          }
        }
      }

      // ── borders ──
      let bd = '';
      const sides = [['t', 'Top'], ['r', 'Right'], ['b', 'Bottom'], ['l', 'Left']];
      for (const [k, name] of sides) {
        const style = cs['border' + name + 'Style'];
        if (style === 'none' || style === 'hidden' || !(parseFloat(cs['border' + name + 'Width']) > 0)) continue;
        const bc = C.parse(cs['border' + name + 'Color']);
        if (bc && bc.a >= 0.2 && C.chroma(bc) < 20 && C.lstar(C.over(bc, WHITE)) >= T.BORDER_LIGHT) bd += (bd ? ' ' : '') + k;
      }
      if (bd) {
        this.set(el, ATTR.BORDER, bd);
        this.stats.borders++;
      }

      this.ctxMemo.set(el, ctx);
      if (hasText) this.auditText(el, cs);

      if (tagLc === 'img') {
        this.considerIcon(el, cs, ctx);
        return false;
      }
      if (!own) this.considerBgIcon(el, cs, ctx);
      return true;
    }

    /**
     * Safety net: after marks are applied, compare the colour the browser will really paint with the
     * background it will really paint it on (computed styles of the themed ancestors). Whatever the
     * prediction missed gets corrected here, so text can never end up unreadable on a dark surface.
     */
    auditText(el, cs) {
      const bgY = this.actualBgY(el);
      if (bgY === null) return; // an image sits behind the text: cannot judge, leave as is
      const fg = C.parse(cs.color);
      if (!fg || fg.a < 0.05) return;
      if (bgY < DARK_Y) {
        if (unreadable(fg, bgY)) {
          this.set(el, ATTR.TEXT, '1');
          this.stats.audit++;
        }
      } else if (el.hasAttribute(ATTR.TEXT) && bgY >= 0.35 && contrastY(C.luminance(fg), bgY) < 3) {
        el.removeAttribute(ATTR.TEXT); // we lifted text onto a surface that turned out to be light
        this.stats.audit++;
      }
    }

    actualBgY(el) {
      if (this.bgMemo.has(el)) return this.bgMemo.get(el);
      let n = el, result = this.levelY[0];
      for (let i = 0; n && i < 40; i++) {
        const cs = this.win.getComputedStyle(n);
        const bi = cs.backgroundImage;
        if (bi && bi.indexOf('url(') !== -1) { result = null; break; }
        const c = C.parse(cs.backgroundColor);
        if (c && c.a >= 0.5) { result = C.luminance(c); break; }
        const p = n.parentElement || (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : null);
        n = p;
      }
      this.bgMemo.set(el, result);
      return result;
    }

    processSvg(el, tagLc, cs, pctx) {
      if (tagLc === 'svg') {
        const r = el.getBoundingClientRect();
        if (r.width > T.SVG_UI_MAX || r.height > T.SVG_UI_MAX) {
          this.protect(el, pctx); // big vector graphics are content (diagrams, whiteboard, charts)
          return false;
        }
        this.ctxMemo.set(el, pctx);
        return true;
      }
      if (SVG_SKIP.has(tagLc)) return false;
      this.ctxMemo.set(el, pctx);
      if (pctx.Y >= DARK_Y) return true;
      const fill = C.parse(cs.fill);
      if (fill && fill.a > 0.05) {
        const col = fill.a < 1 ? C.over(fill, WHITE) : fill;
        const L = C.lstar(col);
        if (unreadable(fill, pctx.Y) && C.chroma(col) < T.CHROMA_TINT) {
          this.set(el, ATTR.FILL, L < T.TEXT_PRIMARY ? '1' : '2');
          this.stats.svg++;
        }
      }
      const stroke = C.parse(cs.stroke);
      if (stroke && stroke.a > 0.05) {
        const col = stroke.a < 1 ? C.over(stroke, WHITE) : stroke;
        const L = C.lstar(col);
        if (unreadable(stroke, pctx.Y) && C.chroma(col) < T.CHROMA_TINT) {
          this.set(el, ATTR.STROKE, L < T.TEXT_PRIMARY ? '1' : '2');
          this.stats.svg++;
        }
      }
      return true;
    }

    looksLikeOverlay(el, cs) {
      const pos = cs.position;
      if (pos !== 'fixed' && pos !== 'absolute') return false;
      if (!(parseInt(cs.zIndex, 10) > 0)) return false;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return false;
      return !(r.width >= (this.win.innerWidth || 1) * 0.9 && r.height >= (this.win.innerHeight || 1) * 0.9);
    }

    /** Average lightness of a CSS gradient if (and only if) every stop is a light neutral. */
    gradientLightness(bi) {
      const stops = bi.match(/rgba?\([^)]*\)/g);
      if (!stops) return null;
      let sum = 0, n = 0;
      for (const s of stops) {
        const c = C.parse(s);
        if (!c || c.a < 0.3) continue;
        const L = C.lstar(C.over(c, WHITE));
        if (L < T.LIGHT_BG || C.chroma(c) >= T.CHROMA_TINT) return null;
        sum += L;
        n++;
      }
      return n ? sum / n : null;
    }

    // Icon fonts draw glyphs through ::before/::after on otherwise empty elements.
    hasPseudoContent(el) {
      const r = el.getBoundingClientRect();
      if (r.width > 80 || r.height > 80) return false;
      try {
        for (const p of ['::before', '::after']) {
          const c = this.win.getComputedStyle(el, p).content;
          if (c && c !== 'none' && c !== 'normal' && c !== '""' && c !== "''") return true;
        }
      } catch (e) { /* pseudo-element styles unavailable */ }
      return false;
    }

    // ───────────────────────── raster & sprite icons ─────────────────────────
    // Only dark MONOCHROME icons are lifted (filter). Coloured icons carry meaning and are preserved.
    // Pixels are sampled from same-origin images only; no third-party URL is ever requested.

    iconVerdict(stats) {
      return !!stats && stats.L < T.ICON_DARK_L && stats.chroma < T.ICON_MONO_CHROMA;
    }

    isRound(cs, r) {
      const v = cs.borderTopLeftRadius || '';
      const n = parseFloat(v) || 0;
      return /%/.test(v) ? n >= 40 : n >= Math.min(r.width, r.height) * 0.4;
    }

    sameOrigin(url) {
      try {
        const u = new URL(url, this.doc.baseURI);
        return u.protocol === 'data:' || u.protocol === 'blob:' || u.origin === this.win.location.origin;
      } catch (e) {
        return false;
      }
    }

    cacheIcon(key, stats) {
      if (this.iconCache.size > 400) this.iconCache.clear();
      this.iconCache.set(key, stats);
    }

    /** <img> icons. */
    considerIcon(el, cs, ctx) {
      if (!this.opts.adaptiveIcons || ctx.Y >= DARK_Y) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.width > T.ICON_MAX || r.height > T.ICON_MAX || this.isRound(cs, r)) return; // round = avatar/photo
      if (!el.complete || !el.naturalWidth) {
        el.addEventListener('load', () => this.enqueue(el, 'shallow'), { once: true });
        return;
      }
      const key = el.currentSrc || el.src;
      let stats = this.iconCache.get(key);
      if (stats === undefined) {
        stats = this.sampleStats(el);
        this.cacheIcon(key, stats);
      }
      if (this.iconVerdict(stats)) {
        this.set(el, ATTR.ICON, '1');
        this.stats.icons++;
      }
    }

    /** CSS background-image icons (single url(), pure icon elements without own background colour/text). */
    considerBgIcon(el, cs, ctx) {
      if (!this.opts.adaptiveIcons || ctx.Y >= DARK_Y) return;
      const bi = cs.backgroundImage;
      if (!bi || bi.indexOf('url(') === -1) return;
      if (el.firstElementChild || hasOwnText(el)) return; // the filter would also hit label text
      const m = /^url\(\s*(["']?)(.+?)\1\s*\)$/.exec(bi);
      if (!m) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.width > T.BG_ICON_MAX || r.height > T.BG_ICON_MAX || this.isRound(cs, r)) return;
      const url = m[2];
      if (!this.sameOrigin(url)) return;
      const stats = this.iconCache.get(url);
      if (stats === undefined) {
        this.loadIcon(url, el);
        return;
      }
      if (this.iconVerdict(stats)) {
        this.set(el, ATTR.ICON, '1');
        this.stats.icons++;
      }
    }

    loadIcon(url, el) {
      let waiting = this.iconWaiters.get(url);
      if (waiting) {
        waiting.add(el);
        return;
      }
      waiting = new Set([el]);
      this.iconWaiters.set(url, waiting);
      const img = new this.win.Image();
      img.onload = () => {
        this.cacheIcon(url, this.sampleStats(img));
        const list = this.iconWaiters.get(url);
        this.iconWaiters.delete(url);
        if (this.active && list) list.forEach((n) => { if (n.isConnected) this.enqueue(n, 'shallow'); });
      };
      img.onerror = () => {
        this.cacheIcon(url, null);
        this.iconWaiters.delete(url);
      };
      img.src = url;
    }

    /** Mean lightness (L*) and chroma of the opaque pixels. Tainted/unreadable images return null. */
    sampleStats(source) {
      try {
        const c = this.doc.createElement('canvas');
        c.width = c.height = 16;
        const x = c.getContext('2d', { willReadFrequently: true });
        if (!x) return null;
        x.drawImage(source, 0, 0, 16, 16);
        const d = x.getImageData(0, 0, 16, 16).data;
        let sumL = 0, sumC = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 64) continue;
          const px = { r: d[i], g: d[i + 1], b: d[i + 2] };
          sumL += C.lstar(px);
          sumC += C.chroma(px);
          n++;
        }
        return n >= 6 ? { L: sumL / n, chroma: sumC / n } : null;
      } catch (e) {
        return null;
      }
    }

    // ───────────────────────── diagnostics (QA tooling) ─────────────────────────

    effectiveOpacity(el) {
      let o = 1;
      let n = el;
      for (let i = 0; n && i < 30; i++) {
        const v = parseFloat(this.win.getComputedStyle(n).opacity);
        if (v < 1) o *= v;
        n = n.parentElement || (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : null);
      }
      return o;
    }

    describe(el) {
      let d = el.localName;
      if (el.id) d += '#' + el.id;
      if (typeof el.className === 'string' && el.className.trim()) d += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
      const role = el.getAttribute('role');
      if (role) d += '[role=' + role + ']';
      return d;
    }

    /**
     * WCAG-style contrast audit of what is really rendered: effective (themed) background of the
     * ancestor chain, text alpha multiplied by inherited opacity, large-text threshold of 3:1.
     * Text on top of a background image cannot be judged and is skipped.
     */
    auditAll(limit) {
      this.bgMemo = new Map();
      const out = [];
      const stack = [this.doc.documentElement];
      let visited = 0;
      while (stack.length && visited < 30000) {
        const el = stack.pop();
        visited++;
        if (!el || SKIP_TAGS.has(el.localName) || el.hasAttribute(ATTR.SKIP)) continue;
        for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
        const sr = this.shadowOf(el);
        if (sr) for (let i = sr.children.length - 1; i >= 0; i--) stack.push(sr.children[i]);
        if (!hasOwnText(el) && !TEXT_FORM.has(el.localName)) continue;
        const cs = this.win.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const fg = C.parse(cs.color);
        const bgY = fg ? this.actualBgY(el) : null;
        if (!fg || bgY === null) continue;
        const a = fg.a * this.effectiveOpacity(el);
        const actual = C.over({ r: fg.r, g: fg.g, b: fg.b, a }, grayFor(bgY));
        const ratio = contrastY(C.luminance(actual), bgY);
        const size = parseFloat(cs.fontSize) || 14;
        const large = size >= 24 || (size >= 18.66 && parseInt(cs.fontWeight, 10) >= 700);
        const need = large ? 3 : 4.5;
        if (ratio < need) {
          out.push({
            el: this.describe(el),
            text: (el.textContent || el.value || '').trim().slice(0, 40),
            ratio: Math.round(ratio * 100) / 100,
            need,
            color: cs.color,
            bgLuminance: Math.round(bgY * 1000) / 1000,
            marked: el.getAttribute(ATTR.TEXT)
          });
        }
      }
      out.sort((x, y) => x.ratio - y.ratio);
      return out.slice(0, limit || 60);
    }

    /** Component inventory of the frame, to adapt rules to the real DOM. */
    inventory() {
      const q = (sel) => { try { return this.doc.querySelectorAll(sel).length; } catch (e) { return 0; } };
      const classes = new Map();
      this.doc.querySelectorAll('[class]').forEach((el) => {
        if (typeof el.className !== 'string') return;
        el.className.split(/\s+/).forEach((c) => { if (c) classes.set(c, (classes.get(c) || 0) + 1); });
      });
      return {
        buttons: q('button,[role="button"]'), inputs: q('input'), checkboxes: q('input[type="checkbox"]'), radios: q('input[type="radio"]'),
        ranges: q('input[type="range"]'), textareas: q('textarea'), selects: q('select'),
        editable: q('[contenteditable]:not([contenteditable="false"])'), tabs: q('[role="tab"]'), menus: q('[role="menu"],[role="menuitem"]'),
        dialogs: q('[role="dialog"],dialog,[aria-modal="true"]'), tooltips: q('[role="tooltip"]'),
        svg: q('svg'), img: q('img'), canvas: q('canvas'), video: q('video'), iframes: q('iframe'),
        shadowRoots: this.stats.shadowRoots,
        topClasses: Array.from(classes.entries()).sort((x, y) => y[1] - x[1]).slice(0, 40)
      };
    }

    getStats() {
      return Object.assign({}, this.stats, { roots: this.roots.size, pending: this.pending.size });
    }
  }

  ACDM.SurfaceScanner = SurfaceScanner;
  ACDM.scannerConst = { MARKS, MARK_SELECTOR, T };
})(typeof globalThis !== 'undefined' ? globalThis : self);
