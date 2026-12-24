// RUNTIME: shared by every game; your game goes in app/src/game/ and dom/game.js
//
// modal.js — the behaviour every overlay on the page shares.

// Wires up the overlay element `overlay` (one of the `…-overlay` elements in
// index.html) and returns { open(), close() }. A dismissable overlay closes
// on any of its [data-close] buttons, on a click on the backdrop itself (not
// on the card in it), and on Escape. One that is not dismissable is only
// closed by the code that opened it.
export function modal(overlay, { dismissable = true } = {}) {
  // The page sends keys to the app from a window listener that also stops
  // their default action (no scrolling on Space or the arrows). A key pressed
  // on anything in here stays in here instead, so the arrows move a slider,
  // a select or a tab, Space and Enter press a button, and both scroll a panel of
  // text. Escape still goes through, so the overlay closes.
  overlay.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') event.stopPropagation();
  });
  const open = () => {
    overlay.hidden = false;
  };
  const close = () => {
    overlay.hidden = true;
  };
  if (dismissable) {
    for (const button of overlay.querySelectorAll('[data-close]')) {
      button.addEventListener('click', close);
    }
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !overlay.hidden) {
        event.stopImmediatePropagation(); // this Escape is the panel's, not the game's
        close();
      }
    });
  }
  return { open, close };
}
