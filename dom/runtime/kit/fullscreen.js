// awsm-renderer-kit v0.1.16: js/fullscreen.js, copied by the kit's scripts/sync-js.sh.
// Do not edit this copy: change the kit, then sync again.
//
// fullscreen.js — fullscreen for an app's page (its Fullscreen button and the
// F key): the twin of the awsm-renderer-kit-web crate's `fullscreen` module.
//
// This is the browser's real fullscreen (the Fullscreen API), not a CSS
// imitation: the display shows the page and nothing else. It is the whole
// page that goes fullscreen, not the canvas alone, so the HUD, menus and
// panels drawn over the canvas stay. The canvas follows the screen through
// the Settings ResizeObserver, within the resolution policy's pixel budget.
// In an iframe that allows it (`allow="fullscreen"`, as awsm.fun's does) the
// frame fills the screen with it; the host page sees its iframe become
// `:fullscreen` and can hide everything else.
//
// The app owns the button: where it sits, how it looks, what it says. The
// kit wires it: a click (or F) toggles, `aria-pressed` follows the state (a
// stylesheet can swap the icon on it), and the button is hidden where the
// page cannot go fullscreen (an iPhone; an iframe without
// `allow="fullscreen"`).
//
// The browser keeps Escape while fullscreen (it leaves fullscreen, and the
// page never sees that keydown), so a game that pauses on Escape should
// pause from `onChange(false, { byPage: false })` too: `byPage` tells a
// change this page asked for (its button, F) from one the browser made.

import { setShown } from './kit-web.js';

// The key that toggles fullscreen (a KeyboardEvent.code).
export const FULLSCREEN_KEY = 'KeyF';

// Whether this page may go fullscreen at all.
export function fullscreenAvailable() {
  return document.fullscreenEnabled === true;
}

// Set by toggleFullscreen() until the change it asked for arrives.
let requested = false;

// Whether the page (or something in it) is fullscreen now.
export function isFullscreen() {
  return document.fullscreenElement != null;
}

// Enters or leaves fullscreen. Entering needs a user gesture (a click or a
// key press); without one, or where fullscreen is unavailable, nothing
// happens.
export function toggleFullscreen() {
  const refused = () => {
    requested = false;
  };
  if (isFullscreen()) {
    requested = true;
    return document.exitFullscreen().catch(refused);
  }
  if (!fullscreenAvailable()) return Promise.resolve();
  requested = true;
  return document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(refused);
}

// Keys typed into a field are text, not a shortcut.
function isTyping(target) {
  return (
    target instanceof Element &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null)
  );
}

// Wires the app's Fullscreen `button` (optional) and `key` (null for none).
// Call once: the listeners live as long as the page.
// `onChange(active, { byPage })` runs whenever the page enters or leaves
// fullscreen, however it happened: `byPage` is true for this page's own
// toggle (the button, the key), false for the browser's (Escape, its UI).
export function installFullscreen({ button = null, key = FULLSCREEN_KEY, onChange = null } = {}) {
  const available = fullscreenAvailable();
  if (button) {
    setShown(button, available);
    button.setAttribute('aria-pressed', String(isFullscreen()));
    button.addEventListener('click', () => toggleFullscreen());
  }
  if (key && available) {
    window.addEventListener('keydown', (event) => {
      if (event.code !== key || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (isTyping(event.target)) return;
      event.preventDefault();
      toggleFullscreen();
    });
  }
  document.addEventListener('fullscreenchange', () => {
    const active = isFullscreen();
    const byPage = requested;
    requested = false;
    button?.setAttribute('aria-pressed', String(active));
    onChange?.(active, { byPage });
  });
}
