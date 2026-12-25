// awsm-renderer-kit v0.1.16: js/tune.js, copied by the kit's scripts/sync-js.sh.
// Do not edit this copy: change the kit, then sync again.
//
// tune.js — the resolution auto-tuner: the JS twin of the
// awsm-renderer-settings crate's `TunePolicy` (crates/settings/src/tune.rs,
// whose docs say why each rule is there), and `Tuner`, which runs it on the
// page's Settings (settings.js).
//
// What it is for: at least 60 fps with headroom, then the sharpest picture
// that fits. It follows the stats reports (the `stats` message, about once a
// second; `summary.gpuMs` is null for a window without a fresh GPU sample).
// The frame rate says when a frame is in trouble; the GPU time is a relative
// figure: drivers run the GPU in a slower power state when frames finish
// early, or hold it busy at a share of their choosing (the same frame
// ~1.35–1.4× dearer), so a slow state hides headroom that more load usually
// uncovers (README, "GPU power states").
//
//   budget  the frame interval of the slowest rate at or above 60 fps that
//           divides the refresh (60 Hz: 16.7 ms, 120 Hz: 16.7, 144 Hz: 13.9,
//           110 Hz: 9.1, 240 Hz: 16.7); a refresh slower than 60 Hz is never
//           believed (a slow GPU holds the page's own frames back too)
//   lower   frames missed (under 95% of the target rate) with the GPU over
//           75%, two reports: any lever, to where the cost model puts the GPU
//           at 75%. Without a GPU figure: under 95%, two reports, 10% lower.
//           The GPU time alone (over 88%, the frame rate held) moves only a
//           canvas above native, toward native, after two reports (five while
//           the reading is a slow power state's: 1.25–1.6× the fastest settled
//           reading of the same frame), and that lowering is a probe: if the
//           reading does not fall by half of what the pixels predict, the
//           canvas goes back and the GPU time alone lowers nothing more. Never
//           TAA's render scale or the canvas below native without missed frames
//   opening for 12 s after ready() and restart() (the page visible again, a
//           mode compiled) missed frames lower nothing: warm-up (compiles,
//           uploads, a GPU not yet stepped up), not cost. Escape hatch: under
//           36 fps three reports in a row. A frame rate rising and heading
//           for the line is recovering, not missing
//   proof   a lowering on missed frames must gain frame rate (3%, where the
//           smoothed rate is heading, against the lower of the reading and its
//           heading when it was made) at the next judged report in its
//           context: gained and holding, proven (startProven(): only then does
//           the Tuner remember a start); not gained, the levers and failed
//           scales go back and missed frames move nothing until the rate holds
//           3 reports, or for 3 minutes (doubling). Within 30 s of the
//           opening (not under 36 fps) a proven lowering is counter-checked:
//           the levers go back once, at a quiet moment 14 s or more in (TAA's
//           any time), and only missed frames lower them again. The levers
//           where the last resort fired (floorStart()) are a start too
//   raise   when the cost at the raised scale, by the cost model (a share of
//           the frame that does not grow with the pixels: learned from the
//           reports either side of a canvas move, else 40%), keeps every
//           context it knows within its aim: play 75%; a menu 82% once play's
//           cost is known and the frame rate holds, 75% otherwise. Play's cost
//           is its peak settled reading (5 minutes) at this size, or play's
//           ratio to a menu (kept across sessions by the Tuner). Only for a
//           gain worth a canvas resize (~10%), on a settled reading, at a good
//           moment (`mayRaise`; the Settings open; 15 s after Auto), never in
//           the first 14 s of a scene (a slow power state often resolves on
//           its own by then), nor within 7 s of a move or a context change, not back to a failed scale (3 minutes,
//           doubling each time the lever fails again). Two settled readings
//           over 82% after a raise put it back where it came from. A raise a
//           settled reading in play allows waits for the next good moment (a
//           minute at most) and is made at its first report
//   trial   no raise fits, the frame rate holds and the GPU reads (and is
//           heading) under the trial line (play 75%; a menu 80%, 70% while
//           play's cost is unknown): one step up if its predicted cost stays
//           under 88% where it is watched (others under their aim). Judged on
//           where the smoothed GPU time is heading (two reports agreeing):
//           kept within the line, else back at once (also on missed frames,
//           or no verdict in 20 s), the scale failed, no trial for a minute.
//           Two trials at most between calibrations, the second only after a
//           kept one or with a slow power state seen
//   bounds  canvas moves that answer no missed frame: four in any ten
//           minutes (Auto clears the count; a resize does not)
//   levers  under TAA: a canvas above native comes down to native first, then
//           TAA's internal render scale (the mode's own down to 50%: a
//           `taa-scale` message to the render worker, no compile, no history
//           reset), then the canvas below native; raising reverses that.
//           Without TAA the canvas is the only lever
//
// The first move after start (and after Auto, a mode change or a cost
// change) goes straight to where the figures point; later ones move at most
// 15%. If a lowering on missed frames gains no frame rate, it was not the
// pixels (a throttled page, a 50 Hz display, a GPU still warming up): see
// `proof` above. A resolution the user chose
// is never moved: `onAdvice` hears if frames are missed at it (or it has room
// for much more), once per choice. Every lever at its floor and still too
// slow for 8 reports, or a lowering that gained nothing gone back and the
// frame rate under 48 fps for 8 reports (the levers do not help: a CPU-bound
// device, a 30 fps cap): `onStruggling`, once (an app's last resort, such as
// lighter graphics). Without those hooks the kit's banner (tune-banner.js)
// says so.
//
//   import { Tuner } from './kit/tune.js';
//   const tuner = new Tuner({ settings, post: (msg) => worker.postMessage(msg) });
//   tuner.ready();                                 // the scene is on screen (again)
//   tuner.report(statsMessage, mayRaise, context); // each stats report
//   tuner.costChanged();                           // the app changed what a frame costs
//
// The render worker applies `{ type: 'taa-scale', scale }` with the crate's
// `apply_taa_scale` (it is one of the kit's `SettingsToWorker` messages).
// fixtures/tune.json holds sequences both twins are tested against.

export const SLOWEST_REFRESH_MS = 1000 / 60;
export const GPU_OVER = 0.88;
export const GPU_AIM = 0.75;
export const GPU_MENU_AIM = 0.82;
export const GPU_UNDER = 0.62;
export const RAISE_CHECK = 0.82;
export const TRIAL_KEEP = 0.8;
export const TRIAL_FIRST_KEEP = 0.7;
export const FPS_MISS_SHARE = 0.95;
export const NO_TIMING_FPS_SHARE = 0.95;
export const NO_TIMING_FACTOR = 0.9;
export const RATE_CAP_GAIN = 1.03;
// The opening: for this long (ms) after ready() and restart() (the page
// visible again, a mode's pipelines compiled) missed frames lower nothing
// (warm-up: pipeline compiles, uploads, a GPU the OS has not stepped up yet;
// the M1 Max stepped up ~10–11 s in, the stats' fps shows it two windows
// later) ...
export const OPENING_GRACE_MS = 12_000;
// ... unless the frame rate is under 60% of its target, 36 fps (a slow power
// state is at most 1.6× dearer: such a frame misses the budget in the fast
// state too, not warm-up) ...
export const OPENING_CRISIS_FPS_SHARE = 0.6;
// ... this many reports in a row (not counter-checked).
export const OPENING_CRISIS_REPORTS = 3;
// A lowering on missed frames within this long (ms) of the opening's start
// is counter-checked once proven: a GPU stepping up 12.5–18 s in reads as the
// lowering's gain. At a quiet moment RAISE_WARMUP_MS or more after the
// opening's start the levers go back (once a grace); only missed frames
// again lower them ...
export const EARLY_LOWERING_MS = 30_000;
// ... back and held this long (ms), the start is proven there.
export const RECHECK_HOLD_MS = 5000;
// A capped frame rate clears after this many reports in a row with the rate
// held, else after FAILED_TTL_MS, doubling each time this session.
export const CAP_CLEAR_REPORTS = 3;
export const HEAVY_HOLD_REPORTS = 5;
export const PROBE_FALL_SHARE = 0.5;
export const FLIP_MIN = 1.25;
export const FLIP_MAX = 1.6;
export const STATS_EMA = 0.35;
export const TRIAL_AGREE = 0.03;
export const TRIAL_WATCH_MS = 20_000;
export const TRIAL_BACKOFF_MS = 60_000;
export const TRIAL_MAX = 2;
export const CONTEXT_SETTLE_MS = 5000;
export const RAISE_SETTLE_MS = 7000;
export const PENDING_TTL_MS = 60_000;
export const MENU_ALONE_MS = 120_000;
export const MOVE_BUDGET = 4;
export const MOVE_WINDOW_MS = 600_000;
export const PLAY_RATIO_MIN = 0.25;
export const PLAY_RATIO_MAX = 4;
export const TUNE_MAX_STEP = 0.15;
export const TUNE_GAP_MS = 3000;
export const TUNE_WARMUP_MS = 2500;
export const RAISE_WARMUP_MS = 14_000;
export const RAISE_NOW_MS = 15_000;
export const FAILED_TTL_MS = 180_000;
export const FAILED_TTL_MAX_MS = 1_440_000;
export const TAA_MIN_SCALE = 0.5;
// The cost model of every move. Not resolution-independent work (~1 ms of ~8
// in a Metal trace): the GPU time grows slower than the pixel count (100% →
// 145%: 8.4 → 11.9 ms in play, a share of ~0.6; the title 8.05 → 13.8, ~0.35;
// M1 Max, the fast power state). See the crate's docs.
export const RAISE_FIXED_SHARE = 0.4;
export const RAISE_MIN_GAIN = 0.1;
export const SETTLE_SHARE = 0.02;
export const LEARN_WINDOW_MS = 30_000;
export const LEARN_MIN_SPREAD = 0.1;
export const LEARN_MAX_SHARE = 0.6;
export const MOMENT_WINDOW_MS = 300_000;
// 0.1.8's cap on how much dearer play may read than a menu; unused since
// 0.1.9 (each context's own readings limit a raise).
export const MOMENT_MAX_RATIO = 3;
export const ADVICE_REPORTS = 3;
export const ADVICE_GAP = 0.15;
export const STRUGGLE_REPORTS = 8;
export const STRUGGLE_FPS_SHARE = 0.8;
export const STRUGGLE_FPS_SHARE_TIMED = 0.92;
// The page adapter: with no `mayRaise` from the app, a good moment is this
// long (ms) without input (keys, pointer, wheel, touch, a gamepad), and
// nothing held down.
export const INPUT_IDLE_MS = 3000;

const believed = (refreshMs) =>
  Math.min(Number.isFinite(refreshMs) && refreshMs > 0 ? refreshMs : SLOWEST_REFRESH_MS, SLOWEST_REFRESH_MS);

// Refreshes per frame for a measured refresh period (null: not yet): the
// slowest rate at or above 60 fps that divides the refresh (1 at 60–119 Hz,
// 2 at 120–179, 4 at 240). A frame pacer should present at this interval.
export function frameInterval(refreshMs) {
  return Math.max(1, Math.floor(SLOWEST_REFRESH_MS / believed(refreshMs) + 0.02));
}

// The frame budget (ms): that many refreshes.
export function frameBudget(refreshMs) {
  return believed(refreshMs) * frameInterval(refreshMs);
}

// Rounded down to the step (float error forgiven).
function onGrid(scale, step) {
  const steps = Math.max(Math.round(1 / step), 1);
  return Math.floor(scale * steps + 1e-9) / steps;
}

// How many times the pixels a frame costing `ms` can have for `aim`, with
// `share` of it not growing with them.
const room = (aim, ms, share) => Math.max((aim / ms - share) / (1 - share), 0);

const has = (value) => value !== null && value !== undefined;

// The same frame: the same pixels, TAA scale and context.
const sameFrame = (a, b) => a.context === b.context && a.taa === b.taa && Math.abs(a.pixels - b.pixels) <= 1e-6 * a.pixels;

// The context of a report from `mayRaise` alone (0.1.8's meaning): a good
// moment is a menu, the rest is play.
export const contextOf = (mayRaise) => (mayRaise ? 'menu' : 'play');

// A failed scale, while it is remembered.
const live = (failed, now) => (failed !== null && now - failed.at <= failed.ttl ? failed.scale : null);

// `scale` failed at `now` (the lower of it and a live earlier failure), the
// `count`th failure of its lever: its TTL doubles each time.
function fail(failed, scale, now, count) {
  const was = live(failed, now);
  const ttl = Math.min(FAILED_TTL_MS * 2 ** Math.min(Math.max(count - 1, 0), 8), FAILED_TTL_MAX_MS);
  return { scale: was === null ? scale : Math.min(was, scale), at: now, ttl };
}

// Not back up to a failed scale: under it by the room between the aim and
// the lowering line.
function cap(failed, now, step) {
  const was = live(failed, now);
  return was === null ? Infinity : onGrid(was * Math.sqrt(GPU_AIM / GPU_OVER), step);
}

// The policy, pure and clock-free (`now` is passed in): the twin of the
// crate's TunePolicy (whose docs say why each rule is there). `view` is
// Settings.tuneView(); `summary` a stats report's { gpuMs, fps, refreshMs };
// `context` 'menu' or 'play' (default: contextOf(mayRaise)). report()
// returns { canvas, taa, advice, struggling } (each null when there is
// nothing to do).
export class TunePolicy {
  #readyAt = null;
  #graceFrom = null; // the opening grace runs from here (OPENING_GRACE_MS)
  #crisisCount = 0; // reports in a row under OPENING_CRISIS_FPS_SHARE in the opening
  #lastFps = null; // the frame rate of the report before (its heading)
  #recheck = null; // an early lowering being counter-checked: { origin, backAt, context }
  #rechecked = false; // a counter-check made this grace
  #cappedAt = 0; // when the frame rate was last found capped, for how long, how often
  #cappedTtl = 0;
  #caps = 0;
  #holdCount = 0; // reports in a row with the frame rate held
  #floor = null; // { canvas, taa }: where the last resort fired at the floor
  #noGain = false; // a lowering gained nothing: the last resort may fire with the levers where they are
  #firstAt = null; // the first judged report (MENU_ALONE_MS)
  #playSeen = false; // a report in play has come
  #contextSince = null; // { context, at }: the context of the report before, and since when
  #changedAt = null; // the last lever move or context change (RAISE_SETTLE_MS)
  #tunedAt = 0;
  #overCount = 0;
  #taaScale = null; // the render scale asked of the worker; null: the mode's
  #calibrated = false;
  #raiseUntil = null; // after Auto: raising needs no good moment until then
  #check = null; // a move awaiting its check: { strikes, canvas, taa, trial: { to, at, heading } | null }
  #lastGpu = null; // the report before's GPU time (settled readings)
  #failedCanvas = null; // { scale, at, ttl }: went over budget
  #failedTaa = null;
  #canvasFails = 0; // failures of each lever since the last calibration
  #taaFails = 0;
  #movedAt = null; // the measurement at the last canvas move
  #pair = null; // [before, after] a canvas move
  #menuRef = null; // a menu's latest settled reading
  #playPeaks = []; // play's peak settled reading of each frame
  #learnedRatio = null; // play's cost over a menu's: learned here …
  #seededRatio = null; // … and from an earlier session
  #fastest = []; // the fastest settled reading of each frame
  #pending = null; // a raise worked out in play: { from, to, taa, at, menu, play }
  #trials = 0;
  #trialFails = 0;
  #trialAfter = null;
  #moves = []; // when canvas moves that answered no missed frame were made
  #gpuProbe = null; // a lowering on the GPU time alone: { from, context, pixels, before, failed }
  #gpuLoweringOff = false;
  #probe = null; // a lowering on missed frames not yet proven: { before, origin, fps, pending, context, early }
  #rateCapped = false; // the frame rate is capped by something else
  #struggleCount = 0;
  #struggled = false;
  #advice = null; // { kind, count }
  #advised = false;

  // The scene is on screen, after start-up and after every reload: the
  // warm-ups start again.
  ready(now) {
    this.#readyAt = now;
    this.restart(now);
  }

  taaScale() {
    return this.#taaScale;
  }

  // Whether the levers as they are may be remembered as the display's start:
  // no lowering on missed frames awaits its proof (the frame rate gained
  // after it and holds). The Tuner remembers a start only then.
  startProven() {
    return this.#probe === null && this.#recheck === null;
  }

  // The levers ({ canvas, taa }) at which the last resort fired since the
  // last calibration, or null: every lever was tried higher this session, so
  // the Tuner may remember them as the start while they are in effect, the
  // frame rate held or not.
  floorStart() {
    return this.#floor;
  }

  // How much dearer play reads than a menu at the same pixels, as learned in
  // this session (null: not yet): the Tuner keeps it for the next session.
  playRatio() {
    return this.#learnedRatio;
  }

  // Play's cost relative to a menu's from an earlier session (null: none).
  seedPlayRatio(ratio) {
    this.#seededRatio = Number.isFinite(ratio) ? Math.min(Math.max(ratio, PLAY_RATIO_MIN), PLAY_RATIO_MAX) : null;
  }

  // Starts from a TAA render scale an earlier session settled at: the Tuner
  // remembers it per display and resumes it when lower than the mode's own
  // (never higher). The normal raise path takes it back up.
  resumeTaa(scale) {
    this.#taaScale = Number.isFinite(scale) ? scale : null;
  }

  // Judge afresh (the page visible again, a mode's pipelines compiled): a
  // warm-up, so the opening grace starts again too.
  restart(now) {
    this.#rejudge(now);
    this.#graceFrom = now;
    this.#rechecked = false;
  }

  // Judge afresh without a grace (a resize, a slider move, a mode or cost
  // change). A lowering awaiting its proof stays unproven, but is no longer
  // judged on the frame rate before.
  #rejudge(now) {
    this.#contextSince = null;
    this.#struggleCount = 0;
    this.#crisisCount = 0;
    this.#overCount = 0;
    this.#advice = null;
    this.#lastGpu = null;
    this.#lastFps = null;
    this.#holdCount = 0;
    if (this.#probe !== null) this.#probe = { ...this.#probe, pending: false, fps: null };
    this.#pending = null;
    this.#tunedAt = now;
  }

  // The size changed: measured afresh, failed scales may be tried again; the
  // trials and the moves made still count.
  resized(now) {
    this.#advised = false;
    this.#failedCanvas = null;
    this.#failedTaa = null;
    this.#rateCapped = false;
    this.#caps = 0;
    this.#noGain = false;
    this.#check = null;
    this.#gpuProbe = null;
    this.#gpuLoweringOff = false;
    this.#rejudge(now);
  }

  userChose(now) {
    this.#advised = false;
    this.#rejudge(now);
  }

  // Another mode: tune afresh; call restart() when its pipelines are compiled.
  modeChanged(now) {
    this.#taaScale = null;
    this.#calibrated = false;
    this.#advised = false;
    this.#check = null;
    this.#probe = null;
    this.#recheck = null;
    this.#floor = null;
    this.#failedCanvas = null;
    this.#failedTaa = null;
    this.#canvasFails = 0;
    this.#taaFails = 0;
    this.#movedAt = null;
    this.#pair = null;
    this.#menuRef = null;
    this.#playPeaks = [];
    this.#learnedRatio = null;
    this.#fastest = [];
    this.#trials = 0;
    this.#trialFails = 0;
    this.#trialAfter = null;
    this.#gpuProbe = null;
    this.#gpuLoweringOff = false;
    this.#rateCapped = false;
    this.#caps = 0;
    this.#noGain = false;
    this.#rejudge(now);
  }

  // The app changed what a frame costs (lighter graphics, another scene):
  // tune afresh, and forget a seeded play ratio. Returns whether the TAA
  // render scale was the tuner's (post the mode's own again).
  costChanged(now) {
    const hadTaa = this.#taaScale !== null;
    this.modeChanged(now);
    this.#seededRatio = null;
    return hadTaa;
  }

  // The Auto button: costChanged, the moves made no longer count, and
  // raising needs no good moment for a while (the user asked).
  recalibrate(now) {
    const hadTaa = this.costChanged(now);
    this.#moves = [];
    this.#raiseUntil = now + RAISE_NOW_MS;
    return hadTaa;
  }

  report(now, summary, view, mayRaise, context = null) {
    const out = { canvas: null, taa: null, advice: null, struggling: null };
    if (this.#readyAt === null || now - this.#readyAt < TUNE_WARMUP_MS) return out;
    const ctx = context ?? contextOf(mayRaise);
    this.#firstAt ??= now;
    if (ctx === 'play') this.#playSeen = true;
    if (this.#contextSince === null) {
      this.#contextSince = { context: ctx, at: now };
    } else if (this.#contextSince.context !== ctx) {
      this.#contextSince = { context: ctx, at: now };
      this.#changedAt = now;
    }
    const gpu = has(summary.gpuMs) ? summary.gpuMs : null;
    const fps = has(summary.fps) ? summary.fps : null;
    const previous = this.#lastGpu;
    // The opening (OPENING_GRACE_MS after ready or restart): warm-up.
    const opening = this.#graceFrom !== null && now - this.#graceFrom < OPENING_GRACE_MS;
    // Settled: within SETTLE_SHARE of the report before (the stats smooth
    // the GPU time; right after a resize it still carries the old cost). Not
    // in the opening: a warm-up reading teaches no cost, raises nothing and
    // judges no move.
    const settled = !opening && gpu !== null && previous !== null && Math.abs(gpu - previous) <= SETTLE_SHARE * gpu;
    this.#lastGpu = gpu;
    // The frame rate is smoothed as the GPU time is: where it is heading.
    const prevFps = this.#lastFps;
    this.#lastFps = fps;
    const fpsHeading = fps !== null && prevFps !== null ? prevFps + (fps - prevFps) / STATS_EMA : null;
    if (now - this.#tunedAt < TUNE_GAP_MS) return out;
    const budget = frameBudget(summary.refreshMs);
    const target = 1000 / budget;
    const taa = has(view.taaScale) ? (this.#taaScale ?? view.taaScale) : null;
    const fpsHolds = fps !== null && fps >= target * FPS_MISS_SHARE;
    // A capped frame rate clears once the rate holds a few reports, or when
    // its time is up.
    this.#holdCount = fpsHolds ? this.#holdCount + 1 : 0;
    if (this.#rateCapped && (this.#holdCount >= CAP_CLEAR_REPORTS || now - this.#cappedAt > this.#cappedTtl)) this.#rateCapped = false;
    // Rising toward the line by where the smoothed rate is heading: the
    // smoothing still carrying a lowering's (or warm-up's) end, not a frame
    // being missed (the frame rate's catchingUp).
    const recovering = fps !== null && prevFps !== null && fps > prevFps && fpsHeading >= target * FPS_MISS_SHARE;
    // In the opening, missed frames are warm-up's, unless the frame rate is
    // under OPENING_CRISIS_FPS_SHARE for OPENING_CRISIS_REPORTS reports in a
    // row.
    const crisis = !this.#rateCapped && fps !== null && fps < target * OPENING_CRISIS_FPS_SHARE;
    this.#crisisCount = opening && crisis ? this.#crisisCount + 1 : 0;
    const excused = opening && !crisis; // missed frames say nothing now …
    const heldBack = opening && this.#crisisCount < OPENING_CRISIS_REPORTS; // … nor lower anything yet
    out.struggling = this.#judgeStruggle(gpu, fps, budget, view, taa, excused);
    if (view.user) {
      if (excused) this.#advice = null;
      else out.advice = this.#advise(gpu, fps, budget, view, mayRaise);
      return out;
    }
    this.#moves = this.#moves.filter((at) => now - at < MOVE_WINDOW_MS);
    // A lowering on missed frames must gain frame rate, judged on where the
    // smoothed rate is heading against the lower of the reading and its
    // heading when it was made. Gained and holding: proven (an early one is
    // counter-checked first); not gained: not the pixels, the levers go back,
    // no other lever is tried, and missed frames move nothing for a while.
    // No verdict without a frame rate, nor in another context than the
    // lowering's (it stays unproven).
    const probe = this.#probe;
    if (probe?.pending && fps !== null) {
      if (probe.context !== ctx) {
        this.#probe = { ...probe, pending: false, fps: null };
      } else {
        const rate = fpsHeading ?? fps;
        if (!(probe.fps !== null && rate > probe.fps * RATE_CAP_GAIN)) {
          this.#probe = null;
          this.#overCount = 0;
          this.#capRate(now);
          this.#noGain = true;
          this.#restore(probe.before, view, taa, now, out);
          return out;
        }
        if (fpsHolds) this.#settle(probe);
        else this.#probe = { ...probe, pending: false };
      }
    } else if (probe !== null && !probe.pending && probe.context === ctx && fpsHolds && !opening) {
      // Gained but still short then, or judged afresh since: the frame rate
      // holds at these levers now.
      this.#settle(probe);
    }
    const raiseOk = Boolean(mayRaise) || (this.#raiseUntil !== null && now <= this.#raiseUntil);
    // A counter-check: an early lowering that held goes back at a quiet
    // moment (TAA's lever any time: no resize); back and held, proven.
    const recheck = this.#recheck;
    if (recheck !== null) {
      if (recheck.backAt === null) {
        const origin = recheck.origin;
        const canvasUp = origin.canvas > view.scale + 0.01;
        const taaUp = origin.taa !== null && taa !== null && origin.taa > taa + 0.01;
        if (!canvasUp && !taaUp) {
          this.#recheck = null; // back up already (raised by the figures)
        } else if (
          !opening &&
          this.#graceFrom !== null &&
          now - this.#graceFrom >= RAISE_WARMUP_MS &&
          fpsHolds &&
          !this.#rateCapped &&
          this.#check === null &&
          (raiseOk || !canvasUp)
        ) {
          this.#rechecked = true;
          this.#recheck = { ...recheck, backAt: now };
          this.#overCount = 0;
          this.#restore(origin, view, taa, now, out);
          return out;
        }
      } else if (ctx === recheck.context && fpsHolds && this.#overCount === 0 && now - recheck.backAt >= RECHECK_HOLD_MS) {
        this.#recheck = null;
      }
    }
    const reading = gpu === null ? null : { at: now, pixels: view.nativePixels * view.scale * view.scale, taa, context: ctx, ms: gpu };
    const sample = settled ? reading : null;
    // Where the smoothed GPU time is heading (the report before plus the
    // change over the stats' smoothing).
    const heading = gpu !== null && previous !== null ? previous + (gpu - previous) / STATS_EMA : null;
    // What a raise goes by: a settled reading at least RAISE_SETTLE_MS after a
    // change, or where it is heading if that is higher (a few seconds after a
    // move the 2% test passes a reading still a few percent short of where the
    // smoothing goes).
    const calm = this.#changedAt === null || now - this.#changedAt >= RAISE_SETTLE_MS;
    const figure = settled && calm ? (heading === null ? gpu : Math.max(gpu, heading)) : null;
    const slow = this.#observe(reading, sample, now);
    const missed = !this.#rateCapped && !recovering && fps !== null && fps < target * FPS_MISS_SHARE;
    const holding = !this.#rateCapped && fpsHolds;
    // A lowering on the GPU time alone: did the reading fall as the pixels
    // did? If not, back, and the GPU time alone lowers no more.
    const gpuProbe = this.#gpuProbe;
    if (gpuProbe !== null && sample !== null && sample.context === gpuProbe.context) {
      this.#gpuProbe = null;
      const share = RAISE_FIXED_SHARE;
      const expected = gpuProbe.before * (share + ((1 - share) * sample.pixels) / gpuProbe.pixels);
      if (gpuProbe.before - sample.ms < PROBE_FALL_SHARE * (gpuProbe.before - expected)) {
        this.#gpuLoweringOff = true;
        this.#overCount = 0;
        this.#failedCanvas = gpuProbe.failed;
        if (Math.abs(view.scale - gpuProbe.from) >= 0.01) this.#countedCanvas(gpuProbe.from, now, out);
        this.#movedAt = null;
        return out;
      }
    }
    // A trial is judged on the GPU time it is heading for: two reports
    // agreeing, kept within its line. A failed one goes back at the next good
    // moment (no resize over the action), at once on missed frames.
    const check = this.#check;
    if (check?.trial) {
      const trial = check.trial;
      const line = budget * this.#trialLine(ctx, now, taa);
      let verdict = null;
      if (trial.failed || missed || now - trial.at > TRIAL_WATCH_MS) verdict = false;
      else if (heading !== null && trial.heading !== null && Math.abs(heading - trial.heading) <= TRIAL_AGREE * Math.max(heading, trial.heading)) {
        verdict = (heading + trial.heading) / 2 <= line;
      }
      if (verdict === true) {
        this.#check = null;
      } else if (verdict === false) {
        if (!trial.failed) this.#trialFailed(trial.to, now);
        if (missed || raiseOk) {
          this.#check = null;
          this.#overCount = 0;
          if (check.canvas !== null && Math.abs(view.scale - check.canvas) >= 0.01) this.#countedCanvas(check.canvas, now, out);
          this.#movedAt = null;
          return out;
        }
        this.#check = { ...check, trial: { ...trial, failed: true } };
      } else {
        this.#check = { ...check, trial: { ...trial, heading } };
      }
    }
    let lower = null; // { gpu } or { factor }
    let gpuOnly = false;
    if (gpu === null) {
      // No GPU figure (no timestamp queries, or none fresh): the frame rate.
      const over = !this.#rateCapped && !excused && !recovering && fps !== null && fps < target * NO_TIMING_FPS_SHARE;
      this.#overCount = over ? this.#overCount + 1 : 0;
      if (this.#overCount >= 2 && !heldBack) lower = { factor: NO_TIMING_FACTOR };
    } else {
      const heavy = gpu > budget * GPU_OVER;
      // Still coming down, the frame rate held: the smoothed figure catching
      // up with a lowering overstates the frame.
      const catchingUp = holding && previous !== null && gpu < previous * (1 - SETTLE_SHARE);
      // A GPU this busy and frames missing: a 1 s mean near the budget hides
      // the frames over it.
      const missing = missed && !excused && gpu > budget * GPU_AIM;
      // The GPU time alone: only a canvas above native comes down for it,
      // while that shows it helps (not in the opening: its readings are
      // warm-up's).
      const alone =
        heavy &&
        !missing &&
        !catchingUp &&
        !opening &&
        view.scale > 1 + 1e-3 &&
        !this.#gpuLoweringOff &&
        this.#moves.length < MOVE_BUDGET;
      this.#overCount = missing || alone ? this.#overCount + 1 : 0;
      if (missing && this.#overCount >= 2 && !heldBack) {
        lower = { gpu };
      } else if (alone && this.#overCount >= (slow ? HEAVY_HOLD_REPORTS : 2)) {
        lower = { gpu };
        gpuOnly = true;
      }
    }
    // A raise is checked: two settled readings over its line put it back.
    let takeBack = null;
    if (lower === null && this.#check !== null && !this.#check.trial && sample !== null) {
      if (sample.ms > budget * this.#checkLine(ctx, now, taa, holding)) {
        this.#check = { ...this.#check, strikes: this.#check.strikes + 1 };
        if (this.#check.strikes >= 2) takeBack = this.#check;
      } else {
        this.#check = null;
      }
    }
    if (takeBack !== null) {
      this.#check = null;
      this.#overCount = 0;
      this.#pending = null;
      if (takeBack.canvas !== null) {
        this.#canvasFails += 1;
        this.#failedCanvas = fail(this.#failedCanvas, view.scale, now, this.#canvasFails);
        if (Math.abs(view.scale - takeBack.canvas) >= 0.01) this.#countedCanvas(takeBack.canvas, now, out);
      }
      if (takeBack.taa !== null && taa !== null) {
        this.#taaFails += 1;
        this.#failedTaa = fail(this.#failedTaa, taa, now, this.#taaFails);
        if (Math.abs(taa - takeBack.taa) >= 0.01) this.#moveTaa(takeBack.taa, now, out);
      }
      return out;
    }
    const warm = now - this.#readyAt >= RAISE_WARMUP_MS;
    if (lower !== null) {
      this.#overCount = 0;
      const pendingCheck = this.#check;
      this.#check = null;
      this.#pending = null;
      const before = this.#levers(view.scale, taa);
      if (pendingCheck?.trial) {
        // A trial that reads heavy before its verdict (or failed and waiting
        // for a good moment): back where it came from.
        if (!pendingCheck.trial.failed) this.#trialFailed(pendingCheck.trial.to, now);
        if (pendingCheck.canvas !== null && Math.abs(view.scale - pendingCheck.canvas) >= 0.01) {
          this.#countedCanvas(pendingCheck.canvas, now, out);
        }
      } else if (gpuOnly) {
        this.#lowerAlone(lower.gpu, budget, now, view, taa, ctx, holding, out);
      } else {
        // Missed frames: the lowering must show it helps (busy GPU or not: a
        // reading the same at every scale is not pixels).
        this.#lower(lower, budget, now, view, taa, ctx, out);
        if (out.canvas !== null || out.taa !== null) {
          // Judged against the lower of the reading and its heading. Early
          // (not a crisis): counter-checked once proven. A chain of lowerings
          // keeps its origin.
          const early =
            !(opening && crisis) && !this.#rechecked && this.#graceFrom !== null && now - this.#graceFrom < EARLY_LOWERING_MS;
          const chain = this.#probe !== null && !this.#probe.pending ? this.#probe : null;
          this.#recheck = null;
          this.#probe = {
            before,
            origin: chain?.origin ?? before,
            fps: fps === null ? null : fpsHeading === null ? fps : Math.min(fps, fpsHeading),
            pending: true,
            context: ctx,
            early: early || Boolean(chain?.early),
          };
        }
      }
    } else if (this.#check === null && warm && this.#overCount === 0 && this.#moves.length < MOVE_BUDGET) {
      if (raiseOk) {
        const pending = this.#pending;
        this.#pending = null;
        const before = { canvas: view.scale, taa };
        const to = pending === null || !holding ? null : this.#pendingTo(pending, now, view, taa, ctx);
        if (to !== null) {
          this.#raiseUntil = null;
          this.#countedCanvas(to, now, out);
        } else if (figure !== null) {
          this.#raiseUntil = null;
          this.#raise(figure, budget, { holding, slow, heading }, now, view, taa, ctx, out);
        }
        if ((out.canvas !== null || out.taa !== null) && this.#check === null) {
          this.#check = {
            strikes: 0,
            canvas: out.canvas !== null ? before.canvas : null,
            taa: out.taa !== null ? before.taa : null,
            trial: null,
          };
        }
      } else if (figure !== null && holding) {
        this.#pending = this.#plan(figure, budget, now, view, taa, ctx, holding);
      }
    }
    if (out.canvas !== null) this.#movedAt = sample;
    return out;
  }

  // ── private ──

  #stepped(current, next, step) {
    if (this.#calibrated) next = Math.min(Math.max(next, current - TUNE_MAX_STEP), current + TUNE_MAX_STEP);
    return onGrid(next, step);
  }

  // The levers as they are, with the failures remembered now.
  #levers(canvas, taa) {
    return {
      canvas,
      taa,
      failedCanvas: this.#failedCanvas,
      failedTaa: this.#failedTaa,
      canvasFails: this.#canvasFails,
      taaFails: this.#taaFails,
    };
  }

  // Back to `levers`: the failures remembered then, the canvas (a counted
  // move) and TAA's render scale.
  #restore(levers, view, taa, now, out) {
    this.#failedCanvas = levers.failedCanvas;
    this.#failedTaa = levers.failedTaa;
    this.#canvasFails = levers.canvasFails;
    this.#taaFails = levers.taaFails;
    if (Math.abs(view.scale - levers.canvas) >= 0.01) this.#countedCanvas(levers.canvas, now, out);
    if (levers.taa !== null && taa !== null && Math.abs(taa - levers.taa) >= 0.01) this.#moveTaa(levers.taa, now, out);
    this.#movedAt = null;
  }

  // The frame rate is capped by something else: missed frames move nothing
  // until it clears (CAP_CLEAR_REPORTS, or its time, doubling each time).
  #capRate(now) {
    this.#rateCapped = true;
    this.#caps += 1;
    this.#cappedAt = now;
    this.#cappedTtl = Math.min(FAILED_TTL_MS * 2 ** Math.min(Math.max(this.#caps - 1, 0), 8), FAILED_TTL_MAX_MS);
    this.#holdCount = 0;
  }

  // A lowering that gained and holds: proven, or for an early one with no
  // counter-check this grace, counter-checked.
  #settle(probe) {
    this.#probe = null;
    this.#noGain = false;
    if (probe.early && !this.#rechecked) this.#recheck = { origin: probe.origin, backAt: null, context: probe.context };
  }

  #moveCanvas(scale, now, out) {
    out.canvas = scale;
    this.#changedAt = now;
    this.#calibrated = true;
    this.#pending = null;
    this.#gpuProbe = null;
    this.#tunedAt = now;
  }

  // A canvas move that answers no missed frame: it counts toward MOVE_BUDGET.
  #countedCanvas(scale, now, out) {
    this.#moves.push(now);
    this.#moveCanvas(scale, now, out);
  }

  #moveTaa(scale, now, out) {
    this.#changedAt = now;
    this.#taaScale = scale;
    out.taa = scale;
    this.#calibrated = true;
    this.#pending = null;
    this.#gpuProbe = null;
    this.#tunedAt = now;
  }

  // A trial to `to` failed: the scale counts as failed, and trials pause.
  #trialFailed(to, now) {
    this.#trialFails += 1;
    this.#trialAfter = now + TRIAL_BACKOFF_MS;
    this.#canvasFailed(to, now);
  }

  #canvasFailed(scale, now) {
    this.#canvasFails += 1;
    this.#failedCanvas = fail(this.#failedCanvas, scale, now, this.#canvasFails);
  }

  // A menu's latest settled reading, if believed: at this TAA scale, recent.
  #menuReference(now, taa) {
    const ref = this.#menuRef;
    return ref !== null && ref.taa === taa && now - ref.at <= MOMENT_WINDOW_MS ? ref : null;
  }

  // Play's peak reading that is believed (at this TAA scale, recent): the one
  // at `pixels` if play was measured there, else the frame play was measured
  // at last; null if none.
  #peak(now, taa, pixels) {
    const believed = this.#playPeaks.filter((p) => p.taa === taa && now - p.at <= MOMENT_WINDOW_MS);
    const here = believed.find((p) => Math.abs(p.pixels - pixels) <= 1e-6 * pixels);
    if (here) return here;
    let latest = null;
    for (const p of believed) if (latest === null || p.at > latest.at) latest = p;
    return latest;
  }

  #ratio() {
    return this.#learnedRatio ?? this.#seededRatio;
  }

  // 'known', 'alone' (no play reported, long enough: the menu is the app) or
  // 'unknown'.
  #playCost(now, taa) {
    if (this.#peak(now, taa, 0) !== null || this.#ratio() !== null) return 'known';
    if (!this.#playSeen && this.#firstAt !== null && now - this.#firstAt >= MENU_ALONE_MS) return 'alone';
    return 'unknown';
  }

  // Where a raise holds `context`: play to GPU_AIM; a menu to GPU_MENU_AIM
  // once play's cost is known and the frame rate holds.
  #aimOf(context, now, taa, holding) {
    return context === 'menu' && holding && this.#playCost(now, taa) === 'known' ? GPU_MENU_AIM : GPU_AIM;
  }

  // Over this share, a settled reading after a raise is a strike.
  #checkLine(context, now, taa, holding) {
    return this.#aimOf(context, now, taa, holding) > GPU_AIM ? GPU_OVER : RAISE_CHECK;
  }

  // A trial is made under and kept within this share: play's aim in play; in
  // a menu TRIAL_KEEP, TRIAL_FIRST_KEEP while play's cost is unknown.
  #trialLine(context, now, taa) {
    if (context === 'play') return GPU_AIM;
    return this.#playCost(now, taa) === 'unknown' ? TRIAL_FIRST_KEEP : TRIAL_KEEP;
  }

  // Missed frames: down to where the cost model puts the GPU at the aim (by
  // `lowering.factor` without a GPU figure), the levers in order.
  #lower(lowering, budget, now, view, taa, context, out) {
    const aim = budget * GPU_AIM;
    const factor = (share) => (lowering.gpu !== undefined ? Math.sqrt(room(aim, lowering.gpu, share)) : lowering.factor);
    const canvasFactor = lowering.gpu !== undefined ? factor(this.#fixedShare(lowering.gpu, now, taa, context)) : lowering.factor;
    const scale = view.scale;
    if (has(view.taaScale) && taa !== null) {
      // A canvas above native comes back down to native first.
      if (scale > 1 + 1e-3) {
        const target = Math.max(this.#stepped(scale, scale * canvasFactor, view.step), 1);
        if (scale - target >= 0.01) {
          this.#canvasFailed(scale, now);
          this.#moveCanvas(target, now, out);
          return;
        }
      }
      // Then TAA's own render scale, down to its floor.
      if (taa > TAA_MIN_SCALE + 1e-3) {
        const target = Math.min(Math.max(this.#stepped(taa, taa * factor(RAISE_FIXED_SHARE), view.step), TAA_MIN_SCALE), view.taaScale);
        if (taa - target >= 0.01) {
          this.#taaFails += 1;
          this.#failedTaa = fail(this.#failedTaa, taa, now, this.#taaFails);
          this.#moveTaa(target, now, out);
          return;
        }
      }
      // TAA already at its floor: the canvas, below native.
    }
    const target = Math.min(Math.max(this.#stepped(scale, scale * canvasFactor, view.step), view.minScale), view.tuneCeiling);
    if (scale - target >= 0.01) {
      this.#canvasFailed(scale, now);
      this.#moveCanvas(target, now, out);
    }
  }

  // The GPU time alone: a canvas above native toward native, by the cost
  // model, watched by a probe.
  #lowerAlone(gpu, budget, now, view, taa, context, holding, out) {
    const scale = view.scale;
    const aim = budget * this.#aimOf(context, now, taa, holding);
    const share = this.#fixedShare(gpu, now, taa, context);
    const target = Math.max(this.#stepped(scale, scale * Math.sqrt(room(aim, gpu, share)), view.step), 1);
    if (scale - target < 0.01) return;
    const failed = this.#failedCanvas;
    this.#canvasFailed(scale, now);
    this.#countedCanvas(target, now, out);
    this.#gpuProbe = { from: scale, context, pixels: view.nativePixels * scale * scale, before: gpu, failed };
  }

  // How many times the pixels a frame has now it may have: the reading now
  // within `limit` of the budget; a menu's believed reading within its aim;
  // play's peaks (or, from a menu, play's ratio) within GPU_AIM. The canvas
  // lever (`learned`) predicts with a measured pair's share where there is
  // one; TAA's with RAISE_FIXED_SHARE.
  #roomFor(gpu, budget, now, view, taa, context, limit, learned, holding) {
    const share = (ms, each) => (learned ? this.#fixedShare(ms, now, taa, each) : RAISE_FIXED_SHARE);
    const pixels = view.nativePixels * view.scale * view.scale;
    let fit = room(budget * limit, gpu, share(gpu, context));
    if (context === 'play') {
      const m = this.#menuReference(now, taa);
      if (m !== null) {
        const aim = budget * this.#aimOf('menu', now, taa, holding);
        fit = Math.min(fit, (room(aim, m.ms, share(m.ms, 'menu')) * m.pixels) / pixels);
      }
    }
    // Play's peaks: within the limit when play is the context watched, else
    // within play's aim.
    const aim = budget * (context === 'play' ? limit : GPU_AIM);
    const peak = this.#peak(now, taa, pixels);
    const ratio = this.#ratio();
    if (peak !== null) fit = Math.min(fit, (room(aim, peak.ms, share(peak.ms, 'play')) * peak.pixels) / pixels);
    else if (context === 'menu' && ratio !== null) fit = Math.min(fit, room(aim, gpu * ratio, share(gpu, context)));
    return fit;
  }

  // The canvas raise the figures allow now, if one is worth a resize; else
  // null.
  #canvasRaise(gpu, budget, now, view, taa, context, holding) {
    const limit = this.#aimOf(context, now, taa, holding);
    if (!(gpu > 0 && gpu < budget * limit)) return null;
    const scale = view.scale;
    const fit = scale * Math.sqrt(this.#roomFor(gpu, budget, now, view, taa, context, limit, true, holding));
    const target = Math.min(
      this.#stepped(scale, fit, view.step),
      view.tuneCeiling,
      cap(this.#failedCanvas, now, view.step),
    );
    const gain = Math.min(scale * RAISE_MIN_GAIN, 2 * view.step);
    return target - scale >= gain - 1e-9 ? target : null;
  }

  #raise(gpu, budget, { holding, slow, heading }, now, view, taa, context, out) {
    if (has(view.taaScale) && taa !== null && taa < view.taaScale - 1e-3) {
      // TAA's own lever first, back toward the mode's scale, held to every
      // context's cost as the canvas is; the canvas only with it back.
      const limit = this.#aimOf(context, now, taa, holding);
      if (!(gpu > 0 && gpu < budget * limit)) return;
      const fit = this.#roomFor(gpu, budget, now, view, taa, context, limit, false, holding);
      const target = Math.min(
        this.#stepped(taa, taa * Math.sqrt(fit), view.step),
        view.taaScale,
        cap(this.#failedTaa, now, view.step),
      );
      if (target - taa >= 0.01) this.#moveTaa(target, now, out);
      return;
    }
    const target = this.#canvasRaise(gpu, budget, now, view, taa, context, holding);
    if (target !== null) {
      this.#countedCanvas(target, now, out);
      return;
    }
    // A trial: one step, watched.
    const mayTry = this.#trials < TRIAL_MAX && (this.#trialFails === 0 || slow);
    const line = budget * this.#trialLine(context, now, taa);
    const due = this.#trialAfter === null || now >= this.#trialAfter;
    if (!(holding && mayTry && due && gpu > 0 && gpu < line && (heading === null || heading < line))) return;
    const scale = view.scale;
    const gain = Math.min(scale * RAISE_MIN_GAIN, 2 * view.step);
    const to = Math.min(onGrid(scale + gain, view.step), view.tuneCeiling, cap(this.#failedCanvas, now, view.step));
    if (to - scale < gain - 1e-9) return;
    const fit = scale * Math.sqrt(this.#roomFor(gpu, budget, now, view, taa, context, GPU_OVER, true, holding));
    if (to <= fit + 1e-9) {
      this.#trials += 1;
      this.#countedCanvas(to, now, out);
      this.#check = { strikes: 0, canvas: scale, taa: null, trial: { to, at: now, heading: null, failed: false } };
    }
  }

  // Not a good moment: the raise a settled reading allows, kept for the next
  // good moment (canvas only).
  #plan(gpu, budget, now, view, taa, context, holding) {
    if (has(view.taaScale) && taa !== null && taa < view.taaScale - 1e-3) return null;
    const to = this.#canvasRaise(gpu, budget, now, view, taa, context, holding);
    if (to === null) return null;
    const menu = context === 'menu' || this.#menuReference(now, taa) !== null;
    const play = context === 'play' || this.#playCost(now, taa) === 'known';
    return { from: view.scale, to, taa, at: now, menu, play };
  }

  // A kept raise, if it still holds at this good moment; else null.
  #pendingTo(pending, now, view, taa, context) {
    const covers = context === 'menu' ? pending.menu : pending.play;
    const to = Math.min(pending.to, view.tuneCeiling, cap(this.#failedCanvas, now, view.step));
    const holds =
      covers &&
      now - pending.at <= PENDING_TTL_MS &&
      Math.abs(view.scale - pending.from) < 1e-9 &&
      pending.taa === taa &&
      to - view.scale >= 0.01;
    return holds ? to : null;
  }

  // A reading: against the fastest settled one of the same frame, whether the
  // GPU is in a slow power state (returned). A settled one (`sample`): a
  // menu's latest, play's peak of its frame, the fastest of its frame, play's
  // ratio to a menu, and with the one at the last canvas move, the pair
  // #fixedShare reads.
  #observe(reading, sample, now) {
    let slow = false;
    if (reading) {
      this.#fastest = this.#fastest.filter((f) => now - f.at <= MOMENT_WINDOW_MS);
      const fastest = this.#fastest.find((f) => sameFrame(f, reading));
      if (fastest) {
        const ratio = reading.ms / fastest.ms;
        slow = ratio >= FLIP_MIN && ratio <= FLIP_MAX;
      }
    }
    // A context teaches its cost once it has run CONTEXT_SETTLE_MS (the
    // stats' smoothing still carries the other context's before).
    const teaches = this.#contextSince !== null && now - this.#contextSince.at >= CONTEXT_SETTLE_MS;
    if (sample && teaches) {
      if (sample.context === 'menu') {
        this.#menuRef = sample;
      } else {
        this.#playPeaks = this.#playPeaks.filter((p) => now - p.at <= MOMENT_WINDOW_MS);
        const index = this.#playPeaks.findIndex((p) => sameFrame(p, sample));
        if (index < 0) this.#playPeaks.push(sample);
        else if (sample.ms >= this.#playPeaks[index].ms) this.#playPeaks[index] = sample;
      }
      this.#learnRatio(now, sample.taa);
    }
    if (sample) {
      const index = this.#fastest.findIndex((f) => sameFrame(f, sample));
      if (index < 0) this.#fastest.push(sample);
      else if (sample.ms < this.#fastest[index].ms) this.#fastest[index] = sample;
    }
    const before = this.#movedAt;
    if (before && sample) {
      this.#movedAt = null;
      const spread = Math.abs(sample.pixels - before.pixels);
      if (
        sample.at - before.at <= LEARN_WINDOW_MS &&
        before.taa === sample.taa &&
        before.context === sample.context &&
        spread >= LEARN_MIN_SPREAD * Math.max(sample.pixels, before.pixels)
      ) {
        this.#pair = [before, sample];
      }
    }
    return slow;
  }

  // Play's peak (at the menu's pixels, else the latest frame's) over the
  // menu's latest, carried to the same pixels with RAISE_FIXED_SHARE, at the
  // same TAA scale.
  #learnRatio(now, taa) {
    const menu = this.#menuReference(now, taa);
    if (menu === null) return;
    const p = this.#peak(now, taa, menu.pixels);
    if (p === null) return;
    const share = RAISE_FIXED_SHARE;
    const ratio = p.ms / (menu.ms * (share + ((1 - share) * p.pixels) / menu.pixels));
    if (Number.isFinite(ratio)) this.#learnedRatio = Math.min(Math.max(ratio, PLAY_RATIO_MIN), PLAY_RATIO_MAX);
  }

  // The share of `gpu` that does not grow with the pixel count: from a recent
  // measured pair at this TAA scale and in this context, else
  // RAISE_FIXED_SHARE.
  #fixedShare(gpu, now, taa, context) {
    if (this.#pair) {
      const [a, b] = this.#pair;
      const perPixel = (b.ms - a.ms) / (b.pixels - a.pixels);
      if (b.taa === taa && b.context === context && now - b.at <= LEARN_WINDOW_MS && Number.isFinite(perPixel) && perPixel > 0) {
        const fixed = b.ms - perPixel * b.pixels;
        return Math.min(Math.max(fixed / gpu, 0), LEARN_MAX_SHARE);
      }
    }
    return RAISE_FIXED_SHARE;
  }

  // The last resort; not on the opening's warm-up (`excused`).
  #judgeStruggle(gpu, fps, budget, view, taa, excused) {
    if (this.#struggled) return null;
    if (excused) {
      this.#struggleCount = 0;
      return null;
    }
    const atFloor = view.scale <= view.minScale + 1e-3 && (taa === null || taa <= TAA_MIN_SCALE + 1e-3);
    const target = 1000 / budget;
    let missing = false;
    if (fps !== null) {
      // Without a GPU figure only the frame rate, and not once it is known
      // to be capped by something else.
      missing =
        gpu === null
          ? !this.#rateCapped && fps < target * STRUGGLE_FPS_SHARE
          : gpu > budget && fps < target * STRUGGLE_FPS_SHARE_TIMED;
    }
    // The levers do not help (a lowering gained nothing and went back): the
    // frame rate under STRUGGLE_FPS_SHARE is the last resort's too, the levers
    // where they are (a CPU-bound phone, a 30 fps cap; not 50 fps at 50 Hz).
    const unhelped = this.#noGain && fps !== null && fps < target * STRUGGLE_FPS_SHARE;
    this.#struggleCount = (atFloor && missing) || unhelped ? this.#struggleCount + 1 : 0;
    if (this.#struggleCount < STRUGGLE_REPORTS) return null;
    this.#struggled = true;
    if (atFloor) this.#floor = { canvas: view.scale, taa };
    return { gpuMs: gpu, fps, budget };
  }

  // "Slow" needs frames missed at the user's scale (or the GPU over the whole
  // budget): a high GPU reading with the frame rate held may be a slow power
  // state.
  #advise(gpu, fps, budget, view, mayRaise) {
    if (this.#advised) return null;
    const scale = view.scale;
    const target = 1000 / budget;
    const missed = !this.#rateCapped && fps !== null && fps < target * FPS_MISS_SHARE;
    let kind = null;
    let factor = 1;
    if (gpu !== null) {
      factor = Math.sqrt((budget * GPU_AIM) / gpu);
      if (gpu > budget || (missed && gpu > budget * GPU_AIM)) kind = 'slow';
      else if (mayRaise && gpu < budget * GPU_UNDER && Math.min(scale * factor, view.ceiling) >= scale + ADVICE_GAP) {
        kind = 'sharper';
      }
    } else if (!this.#rateCapped && fps !== null && fps < target * NO_TIMING_FPS_SHARE) {
      kind = 'slow';
      factor = NO_TIMING_FACTOR;
    }
    if (kind === null) {
      this.#advice = null;
      return null;
    }
    const count = this.#advice?.kind === kind ? this.#advice.count + 1 : 1;
    this.#advice = { kind, count };
    if (count < ADVICE_REPORTS) return null;
    this.#advised = true;
    const suggested = Math.min(Math.max(onGrid(scale * factor, view.step), view.minScale), view.ceiling);
    return { kind, scale, suggested };
  }
}

const pct = (scale) => Math.round(scale * 100);

// Reports are ignored this long after an anti-aliasing pick if no
// `aa-compile-done` arrives (an older worker).
const COMPILE_WAIT_MS = 30_000;

// Play's cost relative to a menu's, kept across sessions (the app's storage
// prefix + `tune_play`, + `:<scene>` with a scene key), is believed this long;
// so is the last settled start (`tune_start2[:<scene>]:<display>`; 0.1.9's
// first `tune_start…` keys, written by a build that ratcheted, are dropped).
export const PLAY_RATIO_TTL_MS = 30 * 24 * 3600 * 1000;
// The levers count as settled after this long (ms) without a move, the frame
// rate held and any lowering proven (TunePolicy.startProven), or at the levers
// where the last resort fired (TunePolicy.floorStart): remembered as the
// display's start.
export const START_SAVE_MS = 30_000;
// The stored start's key under the app's prefix (0.1.9: versioned).
export const START_KEY = 'tune_start2';

// The input that makes a moment busy (with no `mayRaise` from the app), and
// what is held down until it is let go.
const INPUT_EVENTS = ['keydown', 'keyup', 'pointerdown', 'pointerup', 'pointercancel', 'pointermove', 'wheel', 'touchstart', 'touchend', 'touchcancel'];

// A gamepad in use now: a button down or a stick off centre. Never throws (a
// frame without the gamepad permission refuses getGamepads).
function gamepadActive() {
  try {
    for (const pad of globalThis.navigator?.getGamepads?.() ?? []) {
      if (pad && (pad.buttons.some((b) => b.pressed) || pad.axes.some((a) => Math.abs(a) > 0.3))) return true;
    }
  } catch {}
  return false;
}

function storage(kind) {
  try {
    return globalThis[kind] ?? null;
  } catch {
    return null;
  }
}

// The banner is shown at most once a session (this tab), per page and per
// kind: a 'slow' one does not keep a later 'struggling' one away.
const bannerKey = (kind) => `awsm-renderer-kit:tune-banner:${globalThis.location?.pathname ?? ''}:${kind}`;
function bannerShownThisSession(kind) {
  try {
    return storage('sessionStorage')?.getItem(bannerKey(kind)) === '1';
  } catch {
    return false;
  }
}
function markBannerShown(kind) {
  try {
    storage('sessionStorage')?.setItem(bannerKey(kind), '1');
  } catch {}
}

// A stored start ("<canvas>,<taa or empty>,<budget ms>,<epoch ms>"), if
// recent: { canvas, taa, budget }; else null.
export function parseStart(value, nowEpoch) {
  const parts = String(value ?? '').split(',');
  if (parts.length !== 4) return null;
  const [canvas, taa, budget, at] = [Number(parts[0]), parts[1] === '' ? null : Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const ok = [canvas, budget, at].every(Number.isFinite) && (taa === null || Number.isFinite(taa)) && nowEpoch - at <= PLAY_RATIO_TTL_MS;
  return ok ? { canvas, taa, budget } : null;
}

// A stored play ratio ("1.300,<epoch ms>"), if recent; else null.
export function parsePlayRatio(value, nowEpoch) {
  const [ratio, at] = String(value ?? '').split(',').map(Number);
  return Number.isFinite(ratio) && Number.isFinite(at) && nowEpoch - at <= PLAY_RATIO_TTL_MS ? ratio : null;
}

// The auto-tuner on the page's Settings (settings.js). It attaches itself:
// the Settings tell it about window resizes, slider moves, mode changes (and
// when the new mode's pipelines are compiled), a new display density and the
// Auto button (which re-tunes from scratch at once).
//
//   settings      the kit's Settings
//   post          sends a message to the render worker ({ type: 'taa-scale', scale })
//   log           a line for the console (default: console.info with [tune])
//   onAdvice      ({ kind: 'slow' | 'sharper', scale, suggested }): a user's
//                 resolution looks well off; offer settings.useAuto(). Once
//                 per choice. Without it, 'slow' shows the kit's banner.
//   onStruggling  ({ gpuMs, fps, budget }): still too slow with every lever
//                 at its floor. Once. Without it, the kit's banner says so.
//   banner        the kit's banner (tune-banner.js, loaded when first shown)
//                 when a hook above is missing: false for none; { container,
//                 ...TUNE_BANNER_UI words } to place and word it; or your own
//                 { show(kind, detail) } (kind 'slow' with the advice,
//                 'struggling' with the figures). Only at a good moment with
//                 no input for INPUT_IDLE_MS; once a session per kind.
//   scene         a key for what play costs relative to a menu, kept across
//                 sessions (default: one per app); setScene() changes it
export class Tuner {
  #settings;
  #post;
  #log;
  #onAdvice;
  #onStruggling;
  #now;
  #policy = new TunePolicy();
  #compilingUntil = null;
  #lastInput = -Infinity;
  #held = new Set(); // keys, pointers and touches down
  #bannerOptions;
  #banner = null;
  #bannerQueued = null; // { kind, detail } until a good moment
  #bannerShown = new Set(); // kinds shown on this page (without sessionStorage, still once)
  #scene;
  #storedRatio = null;
  #resumed = false; // the display's remembered start, applied (once)
  #lastChange = null; // the last lever move (or the first report)
  #savedStart = null; // the levers last stored (or resumed): "<canvas>,<taa>"

  constructor({
    settings,
    post,
    log = (line) => console.info(`[tune] ${line}`),
    onAdvice = null,
    onStruggling = null,
    banner = {},
    scene = '',
    now = () => performance.now(),
  }) {
    this.#settings = settings;
    this.#post = post;
    this.#log = log;
    this.#onAdvice = onAdvice;
    this.#onStruggling = onStruggling;
    this.#bannerOptions = banner;
    this.#scene = scene;
    this.#now = now;
    settings.attachTuner(this);
    this.#dropOldStarts();
    globalThis.document?.addEventListener('visibilitychange', () => {
      this.#held.clear();
      this.#policy.restart(this.#now());
    });
    const input = (event) => {
      this.#lastInput = this.#now();
      const type = event?.type ?? '';
      if (type === 'keydown') this.#held.add(`k${event.code ?? event.key}`);
      else if (type === 'keyup') this.#held.delete(`k${event.code ?? event.key}`);
      else if (type === 'pointerdown') this.#held.add(`p${event.pointerId}`);
      else if (type === 'pointerup' || type === 'pointercancel') this.#held.delete(`p${event.pointerId}`);
      else if (type === 'touchstart') for (const t of event.changedTouches ?? []) this.#held.add(`t${t.identifier}`);
      else if (type === 'touchend' || type === 'touchcancel') for (const t of event.changedTouches ?? []) this.#held.delete(`t${t.identifier}`);
    };
    for (const type of INPUT_EVENTS) {
      globalThis.addEventListener?.(type, input, { capture: true, passive: true });
    }
    globalThis.addEventListener?.('blur', () => this.#held.clear());
    this.#seed();
  }

  // The scene is on screen: after start-up and after every reload.
  ready() {
    this.#policy.ready(this.#now());
  }

  // A stats report (the whole `stats` message, or `stats.lastReport()`).
  //   mayRaise  a good moment for a canvas resize (a menu, between rounds, a
  //             countdown, a pause). Not given: when there has been no input
  //             for INPUT_IDLE_MS and nothing is held down (0.1.9; it was
  //             always). The Settings being open counts as one.
  //   context   'menu' or 'play' (0.1.9): what the frames show. Not given:
  //             a good moment the app named is a menu and the rest play (as
  //             in 0.1.8); with no mayRaise either, play.
  report(report, mayRaise, context) {
    const summary = report?.summary;
    if (report?.status || !summary) return; // starting… / warming up…
    if (globalThis.document?.hidden) return;
    // (As the crate's adapter: nothing, not even the remembered start, while
    // a mode compiles.)
    if (this.#compilingUntil !== null && this.#now() < this.#compilingUntil) return;
    const named = mayRaise !== undefined && mayRaise !== null;
    const idle = this.#idle();
    const open = this.#settings.isOpen();
    const may = (named ? Boolean(mayRaise) : idle) || open;
    // The Settings open make a good moment, not a menu: the frames behind are
    // still the app's.
    const ctx = context ?? (named ? contextOf(Boolean(mayRaise)) : 'play');
    if (!this.#resumed) this.#resume(summary);
    const out = this.#policy.report(this.#now(), summary, this.#settings.tuneView(), may, ctx);
    this.#apply(out, may && (idle || open));
    if (out.canvas !== null || out.taa !== null) this.#lastChange = this.#now();
    this.#persist();
    this.#remember(summary);
  }

  // The app changed what a frame costs (switched to lighter graphics,
  // loaded another kind of scene): tune afresh from the default, TAA back at
  // the mode's own scale.
  costChanged() {
    this.#bannerQueued = null;
    this.#savedStart = null; // another display's key, maybe
    this.#resumed = true;
    this.#lastChange = this.#now();
    this.#restartFromDefault(this.#policy.costChanged(this.#now()));
    this.#seed();
    this.#log('cost changed: tuning afresh');
  }

  // Another kind of scene whose play cost is kept apart (a key of the app's).
  setScene(scene) {
    this.#scene = scene ?? '';
    this.#seed();
  }

  // From the Settings (and for an app that needs them itself).
  resized() {
    // The start key names the display's CSS size: a new size, a new key.
    this.#savedStart = null;
    this.#policy.resized(this.#now());
  }

  userChose() {
    this.#bannerQueued = null;
    this.#policy.userChose(this.#now());
  }

  // A mode was picked: reports wait for its pipelines (compiled()).
  modeChanged() {
    this.#bannerQueued = null;
    this.#policy.modeChanged(this.#now());
    // The worker builds the new mode at its own render scale.
    this.#settings.clearAutoScale();
    this.#compilingUntil = this.#now() + COMPILE_WAIT_MS;
  }

  // `aa-compile-done`: the new mode runs; its figures start now.
  compiled() {
    this.#compilingUntil = null;
    this.#policy.restart(this.#now());
  }

  // The Auto button (Settings.useAuto() has gone back to the default).
  recalibrate() {
    this.#bannerQueued = null;
    this.#forgetStarts();
    this.#resumed = true;
    this.#lastChange = this.#now();
    this.#restartFromDefault(this.#policy.recalibrate(this.#now()));
    this.#log('Auto: tuning from scratch');
  }

  // Shows the banner now: kind 'struggling' (detail: the figures) or 'slow'
  // (detail: the advice). Once a session per kind; nothing with banner:
  // false. The Tuner calls it itself for a missing hook; an app's own may too.
  showBanner(kind, detail) {
    const options = this.#bannerOptions;
    if (options === false || options === null || this.#bannerShown.has(kind) || bannerShownThisSession(kind)) return;
    this.#bannerShown.add(kind);
    markBannerShown(kind);
    this.#log(`banner: ${kind}`);
    if (typeof options.show === 'function') {
      options.show(kind, detail);
      return;
    }
    if (!globalThis.document) return;
    // Loaded when first needed: a page whose copy lacks the file still tunes.
    import('./tune-banner.js')
      .then(({ TuneBanner }) => {
        this.#banner ??= new TuneBanner({ settings: this.#settings, ...options });
        this.#banner.show(kind, detail);
      })
      .catch((error) => this.#log(`banner: not shown (${error?.message ?? error})`));
  }

  #restartFromDefault(resetTaa) {
    this.#settings.clearAutoScale();
    const own = this.#settings.tuneView().taaScale;
    if (resetTaa && own !== null) this.#post({ type: 'taa-scale', scale: own });
  }

  // No input for INPUT_IDLE_MS and nothing held (a gamepad in use counts as
  // input now).
  #idle() {
    if (gamepadActive()) this.#lastInput = this.#now();
    return this.#held.size === 0 && this.#now() - this.#lastInput >= INPUT_IDLE_MS;
  }

  #startKey() {
    const prefix = this.#settings.prefix?.() ?? '';
    return `${prefix}${START_KEY}${this.#scene ? `:${this.#scene}` : ''}:${this.#settings.displayKey?.() ?? ''}`;
  }

  // 0.1.9's first remembered starts (`tune_start:…`), written by a build whose
  // opening ratcheted them down: never resumed, dropped.
  #dropOldStarts() {
    try {
      const local = storage('localStorage');
      const old = `${this.#settings.prefix?.() ?? ''}tune_start:`;
      for (const key of Object.keys(local ?? {})) if (key.startsWith(old)) local.removeItem(key);
    } catch {}
  }

  // The display's last settled start, if it is lower than the default (never
  // higher: a raise is earned by measurement), at the first report (when the
  // refresh is known): a machine that needed the lowering does not replay
  // the missed frames each visit. The figures still raise it later. Resumed
  // and unchanged, it is not stored again: its 30 days run from when a
  // session proved it, so one bad session cannot hold a display low for good.
  #resume(summary) {
    this.#resumed = true;
    this.#lastChange = this.#now();
    const view = this.#settings.tuneView();
    if (view.user) return;
    let stored = null;
    try {
      stored = parseStart(storage('localStorage')?.getItem(this.#startKey()), Date.now());
    } catch {}
    if (stored === null || Math.abs(stored.budget - frameBudget(summary.refreshMs)) > 0.3) return;
    if (stored.taa !== null && view.taaScale !== null && stored.taa < view.taaScale - 1e-3) {
      this.#policy.resumeTaa(stored.taa);
      this.#post({ type: 'taa-scale', scale: stored.taa });
      this.#log(`resumed: TAA render scale ${pct(stored.taa)}% (this display's last)`);
    }
    if (stored.canvas < view.scale - 1e-3) {
      const applied = this.#settings.setAutoScale(stored.canvas);
      if (applied !== null) this.#log(`resumed: resolution ${pct(applied)}% (this display's last)`);
    }
    this.#savedStart = this.#levers();
  }

  // The levers as a stored start has them: "<canvas>,<taa or empty>".
  #levers() {
    const taa = this.#policy.taaScale();
    return `${this.#settings.tuneView().scale.toFixed(2)},${taa === null ? '' : taa.toFixed(2)}`;
  }

  // Settled (no move for START_SAVE_MS, the scale the tuner's), and either the
  // frame rate held with any lowering proven, or the levers where the last
  // resort fired (a device that never reaches the rate would otherwise replay
  // its descent each load): remembered for this display.
  #remember(summary) {
    const view = this.#settings.tuneView();
    if (view.user || this.#lastChange === null || this.#now() - this.#lastChange < START_SAVE_MS) return;
    const budget = frameBudget(summary.refreshMs);
    const holding = summary.fps >= (1000 / budget) * FPS_MISS_SHARE;
    const floor = this.#policy.floorStart();
    const taa = this.#policy.taaScale() ?? view.taaScale;
    const atFloor =
      floor !== null &&
      Math.abs(floor.canvas - view.scale) < 1e-3 &&
      (floor.taa === null || taa === null ? floor.taa === taa : Math.abs(floor.taa - taa) < 1e-3);
    if (!atFloor && !(holding && this.#policy.startProven())) return;
    const levers = this.#levers();
    if (levers === this.#savedStart) return;
    this.#savedStart = levers;
    try {
      storage('localStorage')?.setItem(this.#startKey(), `${levers},${budget.toFixed(2)},${Date.now()}`);
    } catch {}
  }

  // Auto: every remembered start goes.
  #forgetStarts() {
    this.#savedStart = null;
    try {
      const local = storage('localStorage');
      const prefix = `${this.#settings.prefix?.() ?? ''}tune_start`;
      for (const key of Object.keys(local ?? {})) if (key.startsWith(prefix)) local.removeItem(key);
    } catch {}
  }

  #ratioKey() {
    const prefix = this.#settings.prefix?.() ?? '';
    return `${prefix}tune_play${this.#scene ? `:${this.#scene}` : ''}`;
  }

  // The stored play ratio for this scene, into the policy.
  #seed() {
    let stored = null;
    try {
      stored = storage('localStorage')?.getItem(this.#ratioKey()) ?? null;
    } catch {}
    this.#storedRatio = parsePlayRatio(stored, Date.now());
    this.#policy.seedPlayRatio(this.#storedRatio);
  }

  // A learned play ratio that differs from the stored one by 2% or more:
  // stored (it replaces an older measurement).
  #persist() {
    const ratio = this.#policy.playRatio();
    if (ratio === null || (this.#storedRatio !== null && Math.abs(ratio - this.#storedRatio) < 0.02 * this.#storedRatio)) return;
    this.#storedRatio = ratio;
    try {
      storage('localStorage')?.setItem(this.#ratioKey(), `${ratio.toFixed(3)},${Date.now()}`);
    } catch {}
  }

  #apply(out, quiet) {
    if (out.canvas !== null) {
      const applied = this.#settings.setAutoScale(out.canvas);
      if (applied !== null) this.#log(`auto-tune: resolution ${pct(applied)}%`);
    }
    if (out.taa !== null) {
      this.#post({ type: 'taa-scale', scale: out.taa });
      this.#log(`auto-tune: TAA render scale ${pct(out.taa)}%`);
    }
    if (out.advice) {
      const { kind, scale, suggested } = out.advice;
      this.#log(
        `advice: the chosen resolution ${pct(scale)}% looks ${kind === 'slow' ? 'too heavy' : 'low'} (about ${pct(suggested)}% fits)`,
      );
      if (this.#onAdvice) this.#onAdvice(out.advice);
      else if (kind === 'slow') this.#bannerQueued ??= { kind: 'slow', detail: out.advice };
    }
    if (out.struggling) {
      const { gpuMs, fps, budget } = out.struggling;
      this.#log(
        `struggling: every lever at its floor, still over budget (GPU ${gpuMs === null ? 'n/a' : `${gpuMs.toFixed(1)} ms`}, ` +
          `${fps === null ? 'n/a' : fps.toFixed(0)} fps, budget ${budget.toFixed(1)} ms)`,
      );
      if (this.#onStruggling) this.#onStruggling(out.struggling);
      else this.#bannerQueued = { kind: 'struggling', detail: out.struggling };
    }
    // At a good moment with no input, not over the action.
    if (this.#bannerQueued && quiet) {
      const { kind, detail } = this.#bannerQueued;
      this.#bannerQueued = null;
      this.showBanner(kind, detail);
    }
  }
}
