// awsm-renderer-kit v0.1.16: js/tune-banner.js, copied by the kit's scripts/sync-js.sh.
// Do not edit this copy: change the kit, then sync again.
//
// tune-banner.js — the auto-tuner's default word to the player (0.1.9): a
// small banner, for an app that does not handle the tuner's `onStruggling` /
// `onAdvice` itself. The twin of the crate's `TuneBannerUi` (ui feature).
//
//   'struggling'  every lever at its floor and still under 60 fps: points at
//                 Settings (a lighter anti-aliasing mode)
//   'slow'        the user's own resolution is too heavy for 60 fps: offers
//                 Auto (settings.useAuto())
//
// The Tuner shows it at a good moment with no input, at most once a session
// per kind, and only for a kind whose hook the app left out; `new Tuner({
// banner: false })` turns it off, `banner: { container, ...words }` places
// and words it, and `banner: { show(kind, detail) }` replaces it. The Tuner
// loads this file when it first needs it.
//
// Styling is the app's, as for the Settings panel: the kit builds
// `.tune-banner` (with `.tune-banner-text`, `.tune-banner-actions`,
// `.tune-banner-action`, `.tune-banner-dismiss`), shows and hides it with
// `hidden` plus an inline `display: none`, and gives it an inline z-index
// (24, under the notice's 25). A default look comes as one constructed
// stylesheet (document.adoptedStyleSheets: a strict CSP's style-src does not
// block it; a <style> where that is unsupported) whose rules are all
// `:where(…)`, zero specificity: any rule of the app's wins.
//
// The text is a polite live region (role="status", the buttons outside it),
// set just after the banner is displayed so it is announced. Escape
// dismisses it, and neither that Escape nor its keyup reaches the page's
// own key handlers (a game would pause); keys pressed on its buttons (Enter,
// Space) stay in it, down and up. Hidden, it takes no keys.

import { el, setShown } from './kit-web.js';

// The words. `{scale}` and `{suggested}` are percentages.
export const TUNE_BANNER_UI = {
  strugglingText:
    "This device can't hold a steady 60 fps here, even at the lowest resolution. A lighter anti-aliasing mode in Settings may help.",
  slowText: 'Your resolution ({scale}%) is too heavy for a steady 60 fps here; about {suggested}% fits.',
  settingsLabel: 'Settings',
  autoLabel: 'Use Auto',
  dismissLabel: 'Dismiss',
};

// The default look (zero specificity). The crate's TUNE_BANNER_CSS is the
// same text (a crate test checks).
export const TUNE_BANNER_CSS = `:where(.tune-banner) { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); box-sizing: border-box; max-width: min(92vw, 36rem); display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; padding: 0.75rem 1rem; border-radius: 0.6rem; background: rgba(18, 18, 22, 0.92); color: #f4f4f5; font: 14px/1.4 system-ui, sans-serif; box-shadow: 0 0.4rem 1.4rem rgba(0, 0, 0, 0.35); }
:where(.tune-banner-text) { margin: 0; flex: 1 1 16rem; }
:where(.tune-banner-actions) { display: flex; gap: 0.5rem; margin-left: auto; }
:where(.tune-banner-action, .tune-banner-dismiss) { font: inherit; padding: 0.35rem 0.8rem; border-radius: 0.4rem; border: 1px solid rgba(255, 255, 255, 0.3); background: transparent; color: inherit; cursor: pointer; }
:where(.tune-banner-action) { background: #f4f4f5; border-color: #f4f4f5; color: #18181b; }`;

const STYLE_ID = 'awsm-kit-tune-banner-style';
const styled = new WeakSet();

// The default look, once per document.
function addStyle() {
  if (styled.has(document)) return;
  styled.add(document);
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(TUNE_BANNER_CSS);
    document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
    return;
  } catch {}
  if (document.getElementById(STYLE_ID)) return;
  const style = el('style');
  style.id = STYLE_ID;
  style.textContent = TUNE_BANNER_CSS;
  document.head.prepend(style);
}

// After the banner is displayed (a live region announces a change, not a
// node that appears with its text).
const later = (fn) => (globalThis.requestAnimationFrame ? requestAnimationFrame(() => setTimeout(fn, 0)) : setTimeout(fn, 0));

// The banner's text for a kind: the words with the percentages filled in.
export function bannerText(ui, kind, detail) {
  if (kind !== 'slow') return ui.strugglingText;
  const pct = (scale) => String(Math.round(scale * 100));
  return ui.slowText.replaceAll('{scale}', pct(detail.scale)).replaceAll('{suggested}', pct(detail.suggested));
}

export class TuneBanner {
  #settings;
  #ui;
  #container;
  #root = null;
  #text;
  #action;
  #kind = null;
  #shown = 0; // which show() the text belongs to

  // settings: the kit's Settings (the actions open it or press Auto);
  // container: where it goes (default: document.body); the rest overrides
  // TUNE_BANNER_UI. Built on the first show().
  constructor({ settings, container = null, ...ui } = {}) {
    this.#settings = settings;
    this.#container = container;
    this.#ui = { ...TUNE_BANNER_UI, ...ui };
  }

  // kind 'struggling' (detail: the figures) or 'slow' (detail: the advice).
  // Returns a promise settled once the text is in.
  show(kind, detail) {
    this.#build();
    this.#kind = kind;
    const shown = (this.#shown += 1);
    this.#text.textContent = '';
    this.#action.textContent = kind === 'slow' ? this.#ui.autoLabel : this.#ui.settingsLabel;
    setShown(this.#root, true);
    return new Promise((resolve) =>
      later(() => {
        if (shown === this.#shown && this.isShown()) this.#text.textContent = bannerText(this.#ui, kind, detail);
        resolve();
      }),
    );
  }

  hide() {
    if (this.#root) setShown(this.#root, false);
  }

  isShown() {
    return this.#root !== null && !this.#root.hidden;
  }

  // The banner's element (built on the first show()).
  element() {
    return this.#root;
  }

  #build() {
    if (this.#root) return;
    addStyle();
    const root = el('div', 'tune-banner');
    root.style.zIndex = '24';
    this.#text = el('p', 'tune-banner-text');
    this.#text.setAttribute('role', 'status');
    this.#text.setAttribute('aria-live', 'polite');
    const actions = el('div', 'tune-banner-actions');
    this.#action = el('button', 'tune-banner-action');
    this.#action.type = 'button';
    const dismiss = el('button', 'tune-banner-dismiss', this.#ui.dismissLabel);
    dismiss.type = 'button';
    actions.append(this.#action, dismiss);
    root.append(this.#text, actions);
    // Keys pressed on its buttons stay here, down and up (a game listening
    // on the window does not see Enter or Space).
    for (const type of ['keydown', 'keyup']) {
      root.addEventListener(type, (event) => {
        if (event.key !== 'Escape') event.stopPropagation();
      });
    }
    // Escape, while it shows: dismissed here, first (capture), and the page
    // sees neither the key nor its release.
    const swallowed = new Set();
    globalThis.addEventListener?.(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !this.isShown()) return;
        this.hide();
        swallowed.add(event.code || event.key);
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
      },
      { capture: true },
    );
    globalThis.addEventListener?.(
      'keyup',
      (event) => {
        const code = event.code || event.key;
        if (!swallowed.delete(code)) return;
        event.preventDefault?.();
        event.stopImmediatePropagation?.();
      },
      { capture: true },
    );
    this.#action.addEventListener('click', () => {
      this.hide();
      if (this.#kind === 'slow') this.#settings.useAuto();
      else this.#settings.open();
    });
    dismiss.addEventListener('click', () => this.hide());
    setShown(root, false);
    (this.#container ?? document.body).append(root);
    this.#root = root;
  }
}
