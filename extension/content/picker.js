/*
 * Element picker: lets the user point at a region of the page (e.g. a shared
 * presentation viewer) and add it to the protected list for the current site.
 * Hover highlights an element, ↑/↓ moves to its parent/child, click confirms,
 * Esc cancels. The overlay lives in a closed shadow root so the page cannot
 * see or style it, and the scanner never touches it.
 */
(function (g) {
  'use strict';
  const ACDM = (g.ACDM = g.ACDM || {});

  const cssEscape = (s) => (g.CSS && g.CSS.escape ? g.CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
  const stableClass = (c) => /^[a-zA-Z_-][\w-]{1,40}$/.test(c) && !/\d{3,}/.test(c) && !/^(ng-|css-|sc-|jsx-|ember)/i.test(c) && !/[a-f0-9]{7,}/i.test(c);
  const stableId = (id) => /^[a-zA-Z_-][\w-]{1,60}$/.test(id) && !/\d{4,}/.test(id);

  function segment(el) {
    if (el.id && stableId(el.id)) return '#' + cssEscape(el.id);
    const classes = Array.from(el.classList).filter(stableClass).slice(0, 2);
    let seg = el.localName + classes.map((c) => '.' + cssEscape(c)).join('');
    const parent = el.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((s) => s.localName === el.localName);
      if (same.length > 1) {
        let unique = false;
        if (classes.length) {
          try {
            unique = Array.from(parent.children).filter((s) => s.matches(seg)).length === 1;
          } catch (e) { unique = false; }
        }
        if (!unique) seg += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
      }
    }
    return seg;
  }

  /** Builds a reasonably short and stable CSS selector that matches only `el` in its tree. */
  function buildSelector(el) {
    const tree = el.getRootNode();
    const parts = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 8 && node !== (tree.documentElement || null); depth++) {
      parts.unshift(segment(node));
      const sel = parts.join(' > ');
      try {
        const all = tree.querySelectorAll(sel);
        if (all.length === 1 && all[0] === el) return sel;
      } catch (e) { /* keep climbing */ }
      if (node.id && stableId(node.id)) break;
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  class Picker {
    constructor(doc, strings, onPick) {
      this.doc = doc;
      this.strings = strings || {};
      this.onPick = onPick;
      this.host = null;
      this.box = null;
      this.label = null;
      this.current = null;
      this.chain = [];
      this.handlers = null;
    }

    start() {
      if (this.host) return;
      const doc = this.doc;
      this.host = doc.createElement('div');
      this.host.setAttribute('data-acdm-skip', '');
      const root = this.host.attachShadow({ mode: 'closed' });
      const accent = '#6ea8fe';
      root.innerHTML =
        '<style>.box{position:fixed;z-index:2147483647;pointer-events:none;border:2px solid ' + accent + ';background:rgba(110,168,254,.16);border-radius:3px;display:none}' +
        '.tip{position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);max-width:min(560px,90vw);padding:10px 14px;border-radius:10px;' +
        'background:#141a2b;color:#e8ecf6;font:13px/1.5 system-ui,Segoe UI,Tahoma,sans-serif;box-shadow:0 0 0 1px #2c3652,0 12px 32px rgba(0,0,0,.5);pointer-events:none}' +
        '.tip code{direction:ltr;unicode-bidi:isolate;display:block;margin-top:4px;color:#9db8f5;font:12px ui-monospace,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style>' +
        '<div class="box"></div><div class="tip"><span class="msg"></span><code></code></div>';
      this.box = root.querySelector('.box');
      this.label = root.querySelector('.msg');
      this.code = root.querySelector('code');
      this.label.textContent = this.strings.hint || '';
      doc.documentElement.appendChild(this.host);

      const targetOf = (e) => {
        const t = (e.composedPath && e.composedPath()[0]) || e.target;
        return t && t.nodeType === 1 && t !== this.host && !this.host.contains(t) ? t : null;
      };
      this.handlers = {
        mousemove: (e) => {
          const t = targetOf(e);
          if (t) this.setCurrent(t, true);
        },
        click: (e) => {
          const t = this.current || targetOf(e);
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          if (!t) return;
          const selector = buildSelector(t);
          this.stop();
          this.onPick(selector);
        },
        keydown: (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            this.stop();
          } else if (e.key === 'ArrowUp' && this.current && this.current.parentElement && this.current.parentElement !== doc.documentElement) {
            e.preventDefault();
            this.chain.push(this.current);
            this.setCurrent(this.current.parentElement, false);
          } else if (e.key === 'ArrowDown' && this.chain.length) {
            e.preventDefault();
            this.setCurrent(this.chain.pop(), false);
          }
        },
        swallow: (e) => {
          if (this.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      };
      doc.addEventListener('mousemove', this.handlers.mousemove, true);
      doc.addEventListener('click', this.handlers.click, true);
      doc.addEventListener('keydown', this.handlers.keydown, true);
      ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu'].forEach((n) => doc.addEventListener(n, this.handlers.swallow, true));
    }

    setCurrent(el, resetChain) {
      if (resetChain) this.chain = [];
      this.current = el;
      const r = el.getBoundingClientRect();
      Object.assign(this.box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      this.code.textContent = buildSelector(el);
    }

    stop() {
      if (!this.host) return;
      const d = this.doc, h = this.handlers;
      d.removeEventListener('mousemove', h.mousemove, true);
      d.removeEventListener('click', h.click, true);
      d.removeEventListener('keydown', h.keydown, true);
      ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu'].forEach((n) => d.removeEventListener(n, h.swallow, true));
      this.host.remove();
      this.host = null;
      this.current = null;
    }

    /** Small confirmation toast with an Undo button. */
    static toast(doc, text, undoLabel, onUndo) {
      const host = doc.createElement('div');
      host.setAttribute('data-acdm-skip', '');
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML =
        '<style>.t{position:fixed;z-index:2147483647;left:50%;bottom:20px;transform:translateX(-50%);display:flex;gap:12px;align-items:center;max-width:min(560px,90vw);' +
        'padding:10px 14px;border-radius:10px;background:#141a2b;color:#e8ecf6;font:13px/1.5 system-ui,Segoe UI,Tahoma,sans-serif;box-shadow:0 0 0 1px #2c3652,0 12px 32px rgba(0,0,0,.5)}' +
        'button{all:unset;cursor:pointer;color:#6ea8fe;font-weight:600;padding:2px 6px;border-radius:6px}button:focus-visible{outline:2px solid #6ea8fe}</style>' +
        '<div class="t"><span></span><button type="button"></button></div>';
      root.querySelector('span').textContent = text;
      const b = root.querySelector('button');
      b.textContent = undoLabel;
      const close = () => host.remove();
      b.addEventListener('click', () => { onUndo(); close(); });
      doc.documentElement.appendChild(host);
      setTimeout(close, 7000);
    }
  }

  ACDM.Picker = Picker;
  ACDM.buildSelector = buildSelector;
})(typeof globalThis !== 'undefined' ? globalThis : self);
