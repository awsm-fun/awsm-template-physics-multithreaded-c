// awsm-renderer-kit v0.1.24: js/graphics.js, copied by the kit's scripts/sync-js.sh.
// Do not edit this copy: change the kit, then sync again.
//
// graphics.js — "Advanced graphics": how the renderer draws, a switch for every part of the picture, and a report of
// what each costs on this very GPU. The twin of the crate's GraphicsPanel, for a JS page.
//
// The panel stands beside the picture, not over it, so that one can see what a switch does, and it leaves room for the
// stats. The renderer says which switches there are, and how the scene has them (SceneGraphics in the worker). Only what
// somebody changed is stored and sent back, so a new scene brings its own picture along.
//
// How things are drawn can't be changed while the renderer runs, so those two switches load the page again.
//
// The page does this (README, "Advanced graphics"):
//   const how = drawing({ prefix, query, forwardByDefault: true });
//   const worker = new Worker(`worker.js${drawingQuery(how)}`, { type: 'module' });
//   const graphics = createGraphics({ title, container, prefix, drawing: how, settings: () => settings, post: (m) => worker.postMessage(m) });
// and from then on posts what the Settings, the tuner and the stats panel send with graphics.post(), which keeps track of
// what is drawn and keeps those three quiet while costs are measured.

import { setShown, storageGet, storageRemove, storageSet } from './kit-web.js';

// Group → [name, label, what it does]. The names are the renderer's.
export const SWITCHES = [
  ['The whole picture', [
    ['bloom', 'Glow around bright things', 'They bleed light into what is next to them (bloom).'],
    ['grade', 'Film colours', "The scene's own colour grade."],
    ['haze', 'Haze in the distance', 'What is far away fades a little (fog).'],
    ['beams', 'Light beams in the air', 'Lights light up the air itself (volumetric light). Replaces the haze.'],
    ['depth_of_field', 'Blur out of focus', 'What is nearer or further than the focus is blurred (depth of field).'],
    ['reflections', 'Reflections of the scene', 'Smooth surfaces mirror what is around them, and not just the sky (screen-space reflections).'],
    ['sharp_reflections', 'Reflections at full resolution', 'Sharper. Only matters with reflections on.'],
    ['order_free', 'See-through things without an order', 'Blends them without sorting them first (order-independent transparency). Nothing pops, but dense layers lose depth.'],
  ]],
  ['Shadows', [
    ['shadows', 'Shadows', 'From every light that casts them in the scene.'],
    ['soft_shadows', 'Soft edges', 'Off: hard ones, which are cheaper.'],
    ['full_shadows', 'Shadows at full resolution', 'Off: worked out for every fourth pixel.'],
    ['contact_shadows', 'Fine contact shadows', 'Tiny shadows where things touch, which shadow maps miss.'],
  ]],
];

// TAA draws a smaller picture and works out the rest: how much of the cost goes by pixels.
const TAA_SCALES = [1, 0.67, 0.5];
// Each is measured so many times, with and without in turns: a laptop gets warm, and other programs draw too.
const ROUNDS = 3;
const SETTLE = 8;
const SAMPLES = 16;
// Compiling can take this long on a first visit.
const ANSWER_MS = 45_000;

const keysFor = (prefix) => ({ changes: `${prefix}graphics`, forward: `${prefix}forward`, prepass: `${prefix}prepass` });

// How the renderer draws: { forward, prepass }. The address wins for one visit (?forward, ?visibility, ?prepass), then
// what was chosen here, then the game's own default. `stored(key)` is '1', '0' or null.
export function drawing({ prefix, query, stored = storageGet, forwardByDefault = false }) {
  const keys = keysFor(prefix);
  const chosen = stored(keys.forward);
  const forward = query.has('forward') || (!query.has('visibility') && (chosen === null ? forwardByDefault : chosen === '1'));
  return { forward, prepass: forward && (query.has('prepass') || stored(keys.prepass) === '1') };
}

// For the worker's address: '', '?forward' or '?forward&prepass' (Drawing::from_query).
export const drawingQuery = (how) => (how.forward ? `?forward${how.prepass ? '&prepass' : ''}` : '');

// For the stats and the report.
export const drawingLabel = (how) => (how.forward ? `forward${how.prepass ? ', depth first' : ''}` : 'visibility buffer');

// What to store when somebody sets the switch `name` ('forward' or 'prepass') in the panel. Forward as it is now, too:
// it may come from the address, which the choice clears.
export const drawingChoice = (name, checked, { forward }) => ({ forward, [name]: checked });

// The page's address after that: without what would win over the choice, or forget it.
export function addressAfterChoice(href) {
  const url = new URL(href);
  for (const name of ['forward', 'visibility', 'prepass', 'reset']) url.searchParams.delete(name);
  return url.href;
}

// Forgets all that was chosen in the panel. Returns whether there was anything.
export function forgetChoices(prefix) {
  const stored = Object.values(keysFor(prefix)).filter((key) => storageGet(key) !== null);
  stored.forEach(storageRemove);
  return stored.length > 0;
}

// What is stored, without anything that isn't a switch.
export function changesFrom(text, names = SWITCHES.flatMap(([, rows]) => rows.map(([name]) => name))) {
  let stored = null;
  try {
    stored = JSON.parse(text);
  } catch {} // not ours
  return Object.fromEntries(names.filter((name) => typeof stored?.[name] === 'boolean').map((name) => [name, stored[name]]));
}

// ── The report ────────────────────────────────────────────────────────────

const ms = (value) => (Number.isFinite(value) ? `${value.toFixed(2)} ms` : 'n/a');
const signed = (value) => `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(2)}`;
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const spread = (list) => (Math.max(...list) - Math.min(...list)) / 2;

// The figure costs are worked out from: the GPU's own, or the frame's length where the browser has none.
const figure = (m) => m.gpuMs ?? m.frameMs;

// What a part costs, from [as set, switched] pairs, and how far the rounds are apart. `on`: whether it is on as set.
export function costOf(pairs, on) {
  const each = pairs.map(([was, switched]) => (on ? figure(was) - figure(switched) : figure(switched) - figure(was)));
  return { cost: median(each), error: spread(each) };
}

// The picture as set, from every time it was measured. A GPU changes its speed while that goes on, so the middle one
// stands for it, and `range` says how far it went.
export function baseOf(all) {
  const middle = (key) => {
    const known = all.map((m) => m[key]).filter(Number.isFinite);
    return known.length ? median(known) : null;
  };
  const figures = all.map(figure);
  return { gpuMs: middle('gpuMs'), cpuMs: middle('cpuMs'), frameMs: middle('frameMs'), range: [Math.min(...figures), Math.max(...figures)] };
}

const seen = ({ cost, error }) => Math.abs(cost) > error;

export function reportText({ title, about, base, rows, probes }) {
  const line = (name, value) => `${name.padEnd(38)}${value}`;
  const out = [`${title}: what the picture costs`, ...about.map(([name, value]) => line(name, value)), ''];
  const range = base.gpuMs == null ? '' : ` (${base.range.map((value) => value.toFixed(2)).join(' to ')} along the way)`;
  out.push(line('Everything as set, GPU', ms(base.gpuMs) + range), line('CPU, render thread', ms(base.cpuMs)), line('From frame to frame', ms(base.frameMs)));
  if (base.gpuMs == null) out.push('(This browser does not time the GPU: costs are from frame lengths, and only show when frames are late.)');
  const text = (row) => line(`  ${row.label}`, `${signed(row.cost)} ±${row.error.toFixed(2)}${row.on ? '' : '   (off; if it were on)'}`);
  const sorted = [...rows].sort((a, b) => b.cost - a.cost);
  const clear = sorted.filter(seen);
  const lost = sorted.filter((row) => !seen(row));
  out.push('', `Cost of each, in ms per frame (median of ${ROUNDS} rounds, ± half of what lies between them)`, ...clear.map(text));
  if (lost.length) out.push('Too small to tell from noise', ...lost.map(text));
  if (probes.length) out.push('', 'The same picture, drawn another way', ...probes.map((p) => line(`  ${p.label}`, `${ms(p.cost)} ±${p.error.toFixed(2)}   (as set, in turns with it: ${ms(p.asSet)})`)));
  return out.join('\n');
}

// ── The panel ─────────────────────────────────────────────────────────────

// host:
//   title, container, prefix
//   drawing             what drawing() said
//   settings()          the kit's Settings, or null before there are any
//   post(message)       to the renderer
//   extraSwitches       groups of the app's own, as in SWITCHES. The app's worker adds them to `graphics-options`, and
//                       finds them in the `graphics` message.
//   freeze(bool)        optional. While costs are measured: the game can stand still, for steadier figures
//   about()             optional. [[name, value]], more lines for the head of the report
export function createGraphics(host) {
  const keys = keysFor(host.prefix);
  const openAgain = `${host.prefix}graphics_open`;
  const groups = [...SWITCHES, ...(host.extraSwitches ?? [])];
  const ROWS = groups.flatMap(([, rows]) => rows);
  let changes = changesFrom(storageGet(keys.changes), ROWS.map(([name]) => name));
  // What the renderer was last told, by way of post().
  let size = null;
  let antiAliasing = null;
  let taaScale = null;
  let statsView = null;
  let scene = null; // the switches there are, as the scene has them
  let ready = false;
  let run = null; // the measurement that is going on
  let lastId = 0;
  const waiting = new Map(); // id → what to call with the answer

  const el = (tag, props = {}, ...children) => {
    const element = Object.assign(document.createElement(tag), props);
    element.append(...children);
    return element;
  };
  const button = (textContent, onclick, props = {}) => el('button', { type: 'button', textContent, onclick, ...props });
  const boxes = new Map(); // name → { box, label, cost }
  const row = ([name, title, about]) => {
    const box = el('input', { type: 'checkbox', name });
    const cost = el('output');
    const label = el('label', {}, box, el('span', {}, title, el('small', { textContent: about })), cost);
    boxes.set(name, { box, label, cost });
    return label;
  };
  const group = (title, rows) => el('fieldset', {}, el('legend', { textContent: title }), ...rows.map(row));

  const now = el('p', { className: 'graphics-now', textContent: 'GPU …' });
  const go = button('Measure what each costs', () => (run ? (run.stop = true) : measure()), { className: 'graphics-go', disabled: true });
  const IDLE = 'Flips each switch a few times and times your GPU. Takes up to a minute.';
  const state = el('p', { className: 'graphics-state', textContent: IDLE });
  state.setAttribute('role', 'status');
  const text = el('textarea', { readOnly: true, rows: 12, spellcheck: false });
  text.setAttribute('aria-label', 'The report');
  const report = el('div', { className: 'graphics-report', hidden: true }, text, button('Copy the report', copy));
  const form = el(
    'form',
    { onsubmit: (event) => event.preventDefault() },
    group('How it is drawn (loads the page again)', [
      ['forward', 'Forward rendering', 'Lights things as it draws them. Faster for simple scenes, but without temporal anti-aliasing and reflections of the scene.'],
      ['prepass', 'Depth first', 'Forward only: finds out what is hidden before anything is lit. Can be faster or slower.'],
    ]),
    ...groups.map(([title, rows]) => group(title, rows)),
  );
  const close = button('×', hide, { className: 'graphics-close' });
  close.setAttribute('aria-label', 'Close');
  const panel = el(
    'aside',
    { className: 'graphics' },
    button('‹ Settings', () => {
      hide();
      host.settings()?.open();
    }),
    close,
    el('h2', { textContent: 'Advanced graphics' }),
    now,
    go,
    state,
    report,
    form,
    button('Back to normal', () => {
      if (run) return;
      changes = {};
      changed();
    }),
  );
  panel.setAttribute('aria-label', 'Advanced graphics');
  setShown(panel, false);
  addStyle();
  host.container.append(panel);

  const values = () => ({ ...scene, ...changes });
  const about = () => [...rows(), ['pixel ratio', String(window.devicePixelRatio)], ['browser', navigator.userAgent], ...(host.about?.() ?? [])];

  function show() {
    boxes.get('forward').box.checked = host.drawing.forward;
    boxes.get('prepass').box.checked = host.drawing.prepass;
    boxes.get('prepass').box.disabled = !host.drawing.forward;
    for (const [name] of ROWS) {
      const { box, label } = boxes.get(name);
      setShown(label, scene?.[name] !== undefined);
      box.checked = values()[name] ?? false;
    }
    for (const fieldset of form.children) setShown(fieldset, ![...fieldset.querySelectorAll('label')].every((label) => label.hidden));
  }
  show();

  // ── To the renderer and back ──

  function ask(message) {
    lastId += 1;
    const id = lastId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error('the renderer did not answer'));
      }, ANSWER_MS);
      waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      host.post({ ...message, id });
    });
  }
  const apply = async (wanted) => {
    const { error } = await ask({ type: 'graphics', values: wanted });
    if (error) throw new Error(error);
  };
  const time = () => ask({ type: 'measure', settle: SETTLE, samples: SAMPLES });

  function send() {
    if (ready) apply(changes).catch((error) => (state.textContent = `That didn't work: ${error.message}.`));
  }

  function changed() {
    if (Object.keys(changes).length) storageSet(keys.changes, JSON.stringify(changes));
    else storageRemove(keys.changes);
    show();
    send();
  }

  form.addEventListener('change', ({ target }) => {
    const { name, checked } = target;
    if (run) return show();
    if (name === 'forward' || name === 'prepass') {
      for (const [key, on] of Object.entries(drawingChoice(name, checked, host.drawing))) storageSet(keys[key], on ? '1' : '0');
      drawAgain();
      return;
    }
    const { [name]: _, ...others } = changes;
    changes = checked === scene[name] ? others : { ...others, [name]: checked };
    changed();
  });

  // Loads the page again, and the panel comes back.
  function drawAgain() {
    try {
      sessionStorage.setItem(openAgain, '1');
    } catch {}
    window.history.replaceState(null, '', addressAfterChoice(window.location.href));
    window.location.reload();
  }

  // ── What is drawn ──

  const rows = () => {
    const settings = host.settings();
    const mode = settings?.modes().find((each) => each.id === antiAliasing);
    return [
      ['drawn', drawingLabel(host.drawing)],
      ['canvas', size ? `${size.width} × ${size.height} (${Math.round(settings.scale() * 100)}%)` : '—'],
      ['anti-aliasing', `${mode?.label ?? antiAliasing ?? '—'}${taaScale === null ? '' : `, drawing at ${Math.round(taaScale * 100)}%`}`],
    ];
  };

  // Everything from the Settings, the tuner and the stats panel to the renderer comes through here.
  function post(message) {
    if (message.type === 'stats-view') statsView = message;
    else if (message.type === 'resize') size = { width: message.width, height: message.height };
    else if (message.type === 'taa-scale') taaScale = message.scale;
    else if (message.type === 'anti-alias') setMode(message.mode);
    if (!run) host.post(message);
  }
  function setMode(mode) {
    antiAliasing = mode;
    taaScale = host.settings()?.modes().find((each) => each.id === mode)?.taaScale ?? null;
  }

  // While costs are measured the picture is not the Settings': a share of the canvas size, another mode, another scale
  // for TAA to draw at. What is left out is as set.
  let drawn = null; // the mode the renderer has then
  function picture({ share = 1, aa = antiAliasing, scale = taaScale } = {}) {
    if (size) host.post({ type: 'resize', width: Math.max(1, Math.round(size.width * share)), height: Math.max(1, Math.round(size.height * share)) });
    if (aa !== drawn) host.post({ type: 'anti-alias', mode: aa });
    drawn = aa;
    // After the mode, which brings a scale of its own.
    if (scale !== null && aa === antiAliasing) host.post({ type: 'taa-scale', scale });
  }

  // ── Measuring ──

  async function measure() {
    const mine = { stop: false };
    run = mine;
    go.textContent = 'Stop';
    panel.classList.add('measuring');
    for (const { cost } of boxes.values()) cost.textContent = '';
    drawn = antiAliasing;
    host.freeze?.(true);
    // Timing every pass for the stats costs something itself.
    host.post({ type: 'stats-view', shown: false, open: [] });
    const there = ROWS.filter(([name]) => scene[name] !== undefined);
    const set = values();
    const check = () => {
      if (mine.stop) throw new Error('stopped');
      if (document.hidden) throw new Error('the page was hidden');
    };
    const costs = [];
    const probes = [];
    const asSet = [];
    const timeAsSet = async () => {
      asSet.push(await time());
      return asSet.at(-1);
    };
    // As set and changed, then the other way round: whatever drifts, drifts for both. → [as set, changed] pairs
    const inTurns = async (change) => {
      const pairs = [];
      for (let round = 0; round < ROUNDS; round += 1) {
        const pair = [];
        for (const changed of round % 2 ? [1, 0] : [0, 1]) {
          check();
          await change(changed === 1);
          pair[changed] = await (changed ? time() : timeAsSet());
        }
        pairs.push(pair);
      }
      return pairs;
    };
    const probe = async (label, another) => {
      state.textContent = `${label}.`;
      const pairs = await inTurns((changed) => picture(changed ? another : {}));
      const each = pairs.map(([, changed]) => figure(changed));
      probes.push({ label, cost: median(each), error: spread(each), asSet: median(pairs.map(([was]) => figure(was))) });
    };
    try {
      await apply(set);
      await timeAsSet();
      for (const [i, [name, label]] of there.entries()) {
        state.textContent = `${i + 1} of ${there.length}: ${label}.`;
        const pairs = await inTurns((switched) => apply(switched ? { ...set, [name]: !set[name] } : set));
        const result = { label, on: set[name], ...costOf(pairs, set[name]) };
        costs.push(result);
        boxes.get(name).cost.textContent = seen(result) ? `${signed(result.cost)} ms` : '~0';
      }
      await apply(set);
      await probe('Half as wide and high', { share: 0.5 });
      await probe('Without anti-aliasing', { aa: 'off' });
      for (const scale of taaScale === null ? [] : TAA_SCALES) await probe(`TAA drawing at ${Math.round(scale * 100)}%`, { scale });
      text.value = reportText({ title: host.title, about: about(), base: baseOf(asSet), rows: costs, probes });
      report.hidden = false;
      console.info(text.value);
      state.textContent = 'Done. The figures are milliseconds of GPU time per frame.';
    } catch (error) {
      state.textContent = `Not finished: ${error.message}.`;
    } finally {
      picture();
      run = null;
      if (statsView) host.post(statsView);
      host.freeze?.(false);
      send();
      go.textContent = 'Measure again';
      panel.classList.remove('measuring');
    }
  }

  function copy({ target }) {
    text.select();
    navigator.clipboard?.writeText(text.value).then(
      () => (target.textContent = 'Copied'),
      () => {}, // it is selected: Ctrl+C
    );
  }

  // ── Open and closed ──

  function open() {
    show();
    setShown(panel, true);
    panel.scrollTop = 0;
    close.focus({ preventScroll: true });
  }

  function hide() {
    if (run) run.stop = true;
    setShown(panel, false);
  }

  // Keys pressed in here are not the game's, nor the page's.
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') event.stopPropagation();
  });
  // Escape closes it, wherever the focus is, and goes no further: the game opens its settings with it. Those can be open
  // over this, and are first then.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || panel.hidden || host.settings()?.isOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      hide();
    },
    { capture: true },
  );

  return {
    open,
    close: hide,
    isOpen: () => !panel.hidden,
    // While true, don't feed the auto-tuner: the reports are about another picture.
    isMeasuring: () => run !== null,
    post,
    // What `init` told the renderer, which does not come through post().
    started({ width, height, aa }) {
      size = { width, height };
      setMode(aa);
    },
    // [[label, value]] for the stats panel's GPU group.
    rows,

    // From the renderer. Returns whether it was for here.
    message(msg) {
      switch (msg?.type) {
        case 'graphics-options':
          scene = msg.values;
          show();
          return true;
        case 'graphics-done':
        case 'measured': {
          // The renderer leaves out a message that a newer one has replaced, so this answers the older ones too.
          for (const [id, resolve] of [...waiting]) {
            if (id > msg.id) continue;
            waiting.delete(id);
            resolve(msg);
          }
          return true;
        }
        default:
          return false;
      }
    },

    // The scene is being loaded again.
    loading() {
      ready = false;
      go.disabled = true;
      if (run) run.stop = true;
    },

    // The scene is on screen, for the first time or again, and as it was made.
    ready() {
      ready = true;
      go.disabled = false;
      if (Object.keys(changes).length) send();
      try {
        if (sessionStorage.getItem(openAgain)) open();
        sessionStorage.removeItem(openAgain);
      } catch {}
    },

    // The GPU is gone for good (the renderer's `gpu-lost`), and only a reload brings it back. Something that was tried
    // here may be why, and kept it would be sent again on every visit, and be too much again: so it is all forgotten.
    // Returns whether something was being tried: then the device itself may be fine.
    lost() {
      const open = !panel.hidden;
      const chosen = forgetChoices(host.prefix);
      changes = {};
      show();
      this.loading();
      return open || chosen;
    },

    // A stats report, about once a second. In its own words: `summary` has no GPU time while the panel shows the passes.
    stats({ gpu, summary }) {
      if (panel.hidden) return;
      now.textContent = `GPU ${gpu?.headline ?? '—'}${summary?.fps ? ` · ${Math.round(summary.fps)} fps` : ''}`;
    },

    // The way here, for the Settings' extra rows.
    settingsRow: () =>
      button('Advanced graphics…', () => {
        host.settings()?.close();
        open();
      }, { className: 'settings-graphics' }),
  };
}

// The default look: every rule `:where(…)`, so any rule of the app's wins.
const GRAPHICS_STYLE_ID = 'awsm-kit-graphics-style';
const GRAPHICS_CSS = `:where(.settings-graphics) { width: 100%; margin-top: 8px; }
:where(.settings-graphics, .graphics > button, .graphics-report button) { font: inherit; font-size: 13px; color: #e8edf7; background: rgba(20, 30, 48, 0.85); border: 1px solid rgba(127, 209, 255, 0.35); border-radius: 8px; padding: 8px 12px; cursor: pointer; }
:where(.settings-graphics, .graphics > button, .graphics-report button):where(:hover) { border-color: #7fd1ff; }
:where(.graphics) { position: fixed; inset: 0 auto 0 0; z-index: 15; box-sizing: border-box; width: min(340px, 92vw); padding: 14px 18px 24px; overflow-y: auto; text-align: left; color: #cfe0f5; background: #0d121c; color-scheme: dark; border-right: 1px solid rgba(127, 209, 255, 0.22); font: 13px/1.4 system-ui, sans-serif; scrollbar-color: rgba(127, 209, 255, 0.35) transparent; }
:where(.graphics > .graphics-close) { float: right; width: 32px; height: 32px; padding: 0; font-size: 18px; line-height: 1; }
:where(.graphics h2) { margin: 16px 0 4px; font-size: 16px; letter-spacing: 0.05em; color: #e8edf7; }
:where(.graphics-now) { margin: 0 0 12px; color: #f1f6ff; font-variant-numeric: tabular-nums; }
:where(.graphics > .graphics-go) { width: 100%; border-color: #7fd1ff; }
:where(.graphics > .graphics-go:disabled) { opacity: 0.5; cursor: default; }
:where(.graphics-state) { margin: 8px 0; color: #9fb0cc; }
:where(.graphics-report textarea) { box-sizing: border-box; width: 100%; margin-bottom: 6px; color: #c9d7ee; background: #0b0d12; border: 1px solid rgba(127, 209, 255, 0.22); border-radius: 6px; font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre; }
:where(.graphics fieldset) { min-width: 0; margin: 16px 0; padding: 0; border: 0; }
:where(.graphics legend) { box-sizing: border-box; width: 100%; margin-bottom: 4px; padding: 0 0 4px; color: #7fd1ff; border-bottom: 1px solid rgba(127, 209, 255, 0.16); }
:where(.graphics label) { display: flex; align-items: flex-start; gap: 10px; padding: 5px 0; cursor: pointer; }
:where(.graphics label:has(:disabled)) { opacity: 0.5; cursor: default; }
:where(.graphics input) { flex: none; width: 16px; height: 16px; margin: 1px 0 0; accent-color: #7fd1ff; }
:where(.graphics label span) { flex: 1; }
:where(.graphics small) { display: block; font-size: 11.5px; color: #9fb0cc; }
:where(.graphics output) { white-space: nowrap; color: #7ddc9a; font-variant-numeric: tabular-nums; }
:where(.graphics.measuring form) { opacity: 0.6; pointer-events: none; }`;

function addStyle() {
  if (document.getElementById(GRAPHICS_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = GRAPHICS_STYLE_ID;
  style.textContent = GRAPHICS_CSS;
  document.head.prepend(style);
}
