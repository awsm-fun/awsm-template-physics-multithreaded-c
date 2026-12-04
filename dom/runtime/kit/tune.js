// awsm-renderer-kit v0.1.8: js/tune.js, copied by the kit's scripts/sync-js.sh.
// Do not edit this copy: change the kit, then sync again.
//
// tune.js — the resolution auto-tuner: the JS twin of the
// awsm-renderer-settings crate's `TunePolicy` (crates/settings/src/tune.rs,
// whose docs say why each rule is there), and `Tuner`, which runs it on the
// page's Settings (settings.js).
//
// What it is for: at least 60 fps with headroom, then the sharpest picture
// that fits. It follows the GPU from the stats reports (the `stats` message,
// about once a second; `summary.gpuMs` is null for a window without a fresh
// GPU sample, and then only the frame rate counts):
//
//   budget  the frame interval of the slowest rate at or above 60 fps that
//           divides the refresh (60 Hz: 16.7 ms, 120 Hz: 16.7, 144 Hz: 13.9,
//           110 Hz: 9.1, 240 Hz: 16.7); a refresh slower than 60 Hz is never
//           believed (a slow GPU holds the page's own frames back too)
//   lower   after two reports over 88% of the budget, or over 75% with the
//           frame rate under 95% of its target, to 75% of it
//   raise   when the cost at the raised scale, predicted with a fixed share of
//           the frame that does not depend on the pixels (learned from the
//           reports either side of a canvas move, else 40%), stays within
//           75% (at a good moment, 75% of play's cost too, from how much
//           dearer play has read); only for a gain worth a canvas resize (~10%), only on a
//           settled reading (right after a resize the smoothed GPU time
//           lags), only at a good moment (`mayRaise`: between rounds, a title
//           screen, the Settings open; and for 15 s after Auto), never in the
//           first 8 s of a scene, and not back up to a scale that went over
//           budget for 3 minutes. Two settled readings over 82% after a raise
//           take it back
//   levers  under TAA: a canvas above native comes down to native first, then
//           TAA's internal render scale (the mode's own down to 50%: a
//           `taa-scale` message to the render worker, no compile, no history
//           reset), then the canvas below native; raising reverses that.
//           Without TAA the canvas is the only lever
//
// The first move after start (and after Auto, a mode change or a cost
// change) goes straight to where the figures point; later ones move at most
// 15%. If lowering on the frame rate twice gains no frame rate, the rate is
// capped by something else (a throttled page, a 50 Hz display): the levers
// go back, and the frame rate alone moves nothing more. A resolution the user
// chose is never moved: `onAdvice` hears if it looks well off, once per
// choice. Every lever at its floor and still too slow for 8 reports:
// `onStruggling`, once (an app's last resort, such as lighter graphics).
//
//   import { Tuner } from './kit/tune.js';
//   const tuner = new Tuner({ settings, post: (msg) => worker.postMessage(msg) });
//   tuner.ready();                        // the scene is on screen (again)
//   tuner.report(statsMessage, mayRaise); // each stats report
//   tuner.costChanged();                  // the app changed what a frame costs
//
// The render worker applies `{ type: 'taa-scale', scale }` with the crate's
// `apply_taa_scale` (it is one of the kit's `SettingsToWorker` messages).
// fixtures/tune.json holds sequences both twins are tested against.

export const SLOWEST_REFRESH_MS = 1000 / 60;
export const GPU_OVER = 0.88;
export const GPU_AIM = 0.75;
export const GPU_UNDER = 0.62;
export const RAISE_CHECK = 0.82;
export const FPS_MISS_SHARE = 0.95;
export const NO_TIMING_FPS_SHARE = 0.85;
export const NO_TIMING_FACTOR = 0.9;
export const RATE_CAP_GAIN = 1.03;
export const TUNE_MAX_STEP = 0.15;
export const TUNE_GAP_MS = 3000;
export const TUNE_WARMUP_MS = 2500;
export const RAISE_WARMUP_MS = 8000;
export const RAISE_NOW_MS = 15_000;
export const FAILED_TTL_MS = 180_000;
export const TAA_MIN_SCALE = 0.5;
export const RAISE_FIXED_SHARE = 0.4;
export const RAISE_MIN_GAIN = 0.1;
export const SETTLE_SHARE = 0.02;
export const LEARN_WINDOW_MS = 30_000;
export const LEARN_MIN_SPREAD = 0.1;
export const LEARN_MAX_SHARE = 0.6;
export const MOMENT_WINDOW_MS = 300_000;
export const MOMENT_MAX_RATIO = 3;
export const ADVICE_REPORTS = 3;
export const ADVICE_GAP = 0.15;
export const STRUGGLE_REPORTS = 8;
export const STRUGGLE_FPS_SHARE = 0.8;
export const STRUGGLE_FPS_SHARE_TIMED = 0.92;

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

const has = (value) => value !== null && value !== undefined;

// The policy, pure and clock-free (`now` is passed in): the twin of the
// crate's TunePolicy. `view` is Settings.tuneView(); `summary` a stats
// report's { gpuMs, fps, refreshMs }. report() returns { canvas, taa,
// advice, struggling } (each null when there is nothing to do).
export class TunePolicy {
  #readyAt = null;
  #tunedAt = 0;
  #overCount = 0;
  #taaScale = null; // the render scale asked of the worker; null: the mode's
  #calibrated = false;
  #raiseUntil = null; // after Auto: raising needs no good moment until then
  #checking = null; // a raise awaits its check: heavy settled readings so far
  #lastGpu = null; // the report before's GPU time (settled readings)
  #failedCanvas = null; // { scale, at }: went over budget
  #failedTaa = null;
  #movedAt = null; // the measurement at the last canvas move
  #pair = null; // [before, after] a canvas move
  #quietRef = null; // the latest settled reading at a good moment …
  #busyRef = null; // … and at another (in play): how much dearer play is
  #probe = null; // lowering on the frame rate: { canvas, taa, fps, misses, pending }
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

  restart(now) {
    this.#struggleCount = 0;
    this.#overCount = 0;
    this.#advice = null;
    this.#lastGpu = null;
    this.#probe = null;
    this.#tunedAt = now;
  }

  resized(now) {
    this.#advised = false;
    this.#failedCanvas = null;
    this.#failedTaa = null;
    this.#rateCapped = false;
    this.restart(now);
  }

  userChose(now) {
    this.#advised = false;
    this.restart(now);
  }

  modeChanged(now) {
    this.#taaScale = null;
    this.#calibrated = false;
    this.#advised = false;
    this.#checking = null;
    this.#failedCanvas = null;
    this.#failedTaa = null;
    this.#movedAt = null;
    this.#pair = null;
    this.#quietRef = null;
    this.#busyRef = null;
    this.#rateCapped = false;
    this.restart(now);
  }

  // The app changed what a frame costs (lighter graphics, another scene):
  // tune afresh. Returns whether the TAA render scale was the tuner's (post
  // the mode's own again).
  costChanged(now) {
    const hadTaa = this.#taaScale !== null;
    this.modeChanged(now);
    return hadTaa;
  }

  // The Auto button: costChanged, and raising needs no good moment for a
  // while (the user asked).
  recalibrate(now) {
    const hadTaa = this.costChanged(now);
    this.#raiseUntil = now + RAISE_NOW_MS;
    return hadTaa;
  }

  report(now, summary, view, mayRaise) {
    const out = { canvas: null, taa: null, advice: null, struggling: null };
    if (this.#readyAt === null || now - this.#readyAt < TUNE_WARMUP_MS) return out;
    const gpu = has(summary.gpuMs) ? summary.gpuMs : null;
    const fps = has(summary.fps) ? summary.fps : null;
    // Settled: within SETTLE_SHARE of the report before (the stats smooth
    // the GPU time; right after a resize it still carries the old cost).
    const settled = gpu !== null && this.#lastGpu !== null && Math.abs(gpu - this.#lastGpu) <= SETTLE_SHARE * gpu;
    this.#lastGpu = gpu;
    if (now - this.#tunedAt < TUNE_GAP_MS) return out;
    const budget = frameBudget(summary.refreshMs);
    const target = 1000 / budget;
    const taa = has(view.taaScale) ? (this.#taaScale ?? view.taaScale) : null;
    out.struggling = this.#judgeStruggle(gpu, fps, budget, view, taa);
    if (view.user) {
      out.advice = this.#advise(gpu, fps, budget, view, mayRaise);
      return out;
    }
    // A lowering on the frame rate that gained none, twice: something else
    // caps the rate. The levers go back.
    const probe = this.#probe;
    if (probe?.pending) {
      probe.pending = false;
      if (fps !== null && fps > probe.fps * RATE_CAP_GAIN) {
        this.#probe = null;
      } else if ((probe.misses += 1) >= 2) {
        this.#probe = null;
        this.#rateCapped = true;
        if (Math.abs(view.scale - probe.canvas) >= 0.01) this.#moveCanvas(probe.canvas, now, out);
        if (probe.taa !== null && taa !== null && Math.abs(taa - probe.taa) >= 0.01) this.#moveTaa(probe.taa, now, out);
        return out;
      }
    }
    const raiseOk = Boolean(mayRaise) || (this.#raiseUntil !== null && now <= this.#raiseUntil);
    const sample =
      gpu === null || !settled
        ? null
        : { at: now, pixels: view.nativePixels * view.scale * view.scale, taa, quiet: Boolean(mayRaise), ms: gpu };
    this.#learn(sample);
    let lower = null;
    let byFps = false;
    if (gpu === null) {
      // No GPU figure (no timestamp queries, or none fresh): the frame rate.
      const over = !this.#rateCapped && fps !== null && fps < target * NO_TIMING_FPS_SHARE;
      this.#overCount = over ? this.#overCount + 1 : 0;
      if (this.#overCount >= 2) {
        lower = NO_TIMING_FACTOR;
        byFps = true;
      }
    } else {
      const heavy = gpu > budget * GPU_OVER;
      // A GPU this busy and frames missing: a 1 s mean near the budget hides
      // the frames over it.
      const missing = !this.#rateCapped && gpu > budget * GPU_AIM && fps !== null && fps < target * FPS_MISS_SHARE;
      this.#overCount = heavy || missing ? this.#overCount + 1 : 0;
      if (this.#overCount >= 2) {
        lower = Math.sqrt((budget * GPU_AIM) / gpu);
        byFps = !heavy;
      }
    }
    // A raise is checked: two settled readings over RAISE_CHECK take it back.
    if (lower === null && this.#checking !== null && settled) {
      if (gpu > budget * RAISE_CHECK) {
        this.#checking += 1;
        if (this.#checking >= 2) lower = Math.sqrt((budget * GPU_AIM) / gpu);
      } else {
        this.#checking = null;
      }
    }
    const warm = now - this.#readyAt >= RAISE_WARMUP_MS;
    if (lower !== null) {
      this.#overCount = 0;
      this.#checking = null;
      const before = { canvas: view.scale, taa };
      this.#lower(lower, now, view, taa, out);
      if (byFps && (out.canvas !== null || out.taa !== null)) {
        this.#probe ??= { canvas: before.canvas, taa: before.taa, misses: 0 };
        this.#probe.fps = fps;
        this.#probe.pending = true;
      }
    } else if (gpu !== null && raiseOk && settled && warm && this.#checking === null) {
      this.#raiseUntil = null;
      this.#raise(gpu, budget, now, view, taa, Boolean(mayRaise), out);
      if (out.canvas !== null || out.taa !== null) this.#checking = 0;
    }
    if (out.canvas !== null) this.#movedAt = sample;
    return out;
  }

  // ── private ──

  #stepped(current, next, step) {
    if (this.#calibrated) next = Math.min(Math.max(next, current - TUNE_MAX_STEP), current + TUNE_MAX_STEP);
    return onGrid(next, step);
  }

  #moveCanvas(scale, now, out) {
    out.canvas = scale;
    this.#calibrated = true;
    this.#tunedAt = now;
  }

  #moveTaa(scale, now, out) {
    this.#taaScale = scale;
    out.taa = scale;
    this.#calibrated = true;
    this.#tunedAt = now;
  }

  // A scale that went over budget, while it is remembered (FAILED_TTL_MS).
  static #live(failed, now) {
    return failed !== null && now - failed.at <= FAILED_TTL_MS ? failed.scale : null;
  }

  static #fail(failed, scale, now) {
    const live = TunePolicy.#live(failed, now);
    return { scale: live === null ? scale : Math.min(live, scale), at: now };
  }

  // Not back up to a failed scale: under it by the room between the aim and
  // the lowering line.
  static #cap(failed, now, step) {
    const live = TunePolicy.#live(failed, now);
    return live === null ? Infinity : onGrid(live * Math.sqrt(GPU_AIM / GPU_OVER), step);
  }

  #lower(factor, now, view, taa, out) {
    const scale = view.scale;
    if (has(view.taaScale) && taa !== null) {
      // A canvas above native comes back down to native first.
      if (scale > 1 + 1e-3) {
        const target = Math.max(this.#stepped(scale, scale * factor, view.step), 1);
        if (scale - target >= 0.01) {
          this.#failedCanvas = TunePolicy.#fail(this.#failedCanvas, scale, now);
          this.#moveCanvas(target, now, out);
          return;
        }
      }
      // Then TAA's own render scale, down to its floor.
      if (taa > TAA_MIN_SCALE + 1e-3) {
        const target = Math.min(Math.max(this.#stepped(taa, taa * factor, view.step), TAA_MIN_SCALE), view.taaScale);
        if (taa - target >= 0.01) {
          this.#failedTaa = TunePolicy.#fail(this.#failedTaa, taa, now);
          this.#moveTaa(target, now, out);
          return;
        }
      }
      // TAA already at its floor: the canvas, below native.
    }
    const target = Math.min(Math.max(this.#stepped(scale, scale * factor, view.step), view.minScale), view.tuneCeiling);
    if (scale - target >= 0.01) {
      this.#failedCanvas = TunePolicy.#fail(this.#failedCanvas, scale, now);
      this.#moveCanvas(target, now, out);
    }
  }

  #raiseTo(current, gpu, aim, share, step) {
    const room = Math.max((aim / gpu - share) / (1 - share), 0);
    return this.#stepped(current, current * Math.sqrt(room), step);
  }

  #raise(gpu, budget, now, view, taa, quiet, out) {
    const aim = budget * GPU_AIM;
    if (!(gpu > 0 && gpu < aim)) return;
    if (has(view.taaScale) && taa !== null && taa < view.taaScale - 1e-3) {
      // TAA's own lever first, back toward the mode's scale; the canvas only
      // with it back.
      const target = Math.min(
        this.#raiseTo(taa, gpu, aim, RAISE_FIXED_SHARE, view.step),
        view.taaScale,
        TunePolicy.#cap(this.#failedTaa, now, view.step),
      );
      if (target - taa >= 0.01) this.#moveTaa(target, now, out);
      return;
    }
    const scale = view.scale;
    const share = this.#fixedShare(gpu, now, taa, quiet);
    // At a good moment, room for the dearer moments too.
    const roomAim = quiet ? aim / this.#busyRatio(now, taa) : aim;
    const target = Math.min(
      this.#raiseTo(scale, gpu, roomAim, share, view.step),
      view.tuneCeiling,
      TunePolicy.#cap(this.#failedCanvas, now, view.step),
    );
    const gain = Math.min(scale * RAISE_MIN_GAIN, 2 * view.step);
    if (target - scale >= gain - 1e-9) this.#moveCanvas(target, now, out);
  }

  // The first settled measurement after a canvas move, with the (settled)
  // one at the move: the pair #fixedShare reads, if only the pixels changed
  // and not too long after.
  #learn(sample) {
    if (sample) {
      if (sample.quiet) this.#quietRef = sample;
      else this.#busyRef = sample;
    }
    const before = this.#movedAt;
    if (!before || !sample) return;
    this.#movedAt = null;
    const spread = Math.abs(sample.pixels - before.pixels);
    if (
      sample.at - before.at <= LEARN_WINDOW_MS &&
      before.taa === sample.taa &&
      before.quiet === sample.quiet &&
      spread >= LEARN_MIN_SPREAD * Math.max(sample.pixels, before.pixels)
    ) {
      this.#pair = [before, sample];
    }
  }

  // The share of `gpu` that does not depend on the pixel count: from a
  // recent measured pair at this TAA scale and this kind of moment, else
  // RAISE_FIXED_SHARE.
  #fixedShare(gpu, now, taa, quiet) {
    if (this.#pair) {
      const [a, b] = this.#pair;
      const perPixel = (b.ms - a.ms) / (b.pixels - a.pixels);
      if (b.taa === taa && b.quiet === quiet && now - b.at <= LEARN_WINDOW_MS && Number.isFinite(perPixel) && perPixel > 0) {
        const fixed = b.ms - perPixel * b.pixels;
        return Math.min(Math.max(fixed / gpu, 0), LEARN_MAX_SHARE);
      }
    }
    return RAISE_FIXED_SHARE;
  }

  // How much dearer the other moments (play) are than the good ones (a menu)
  // at the same pixels: the latest settled reading of each, at this TAA
  // scale, recent; the quiet one carried to the busy one's pixels with
  // RAISE_FIXED_SHARE. 1 when unknown or cheaper.
  #busyRatio(now, taa) {
    const q = this.#quietRef;
    const b = this.#busyRef;
    if (!q || !b || q.taa !== taa || b.taa !== taa) return 1;
    if (now - q.at > MOMENT_WINDOW_MS || now - b.at > MOMENT_WINDOW_MS) return 1;
    const quietThere = q.ms * (RAISE_FIXED_SHARE + ((1 - RAISE_FIXED_SHARE) * b.pixels) / q.pixels);
    return Math.min(Math.max(b.ms / quietThere, 1), MOMENT_MAX_RATIO);
  }

  #judgeStruggle(gpu, fps, budget, view, taa) {
    if (this.#struggled) return null;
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
    this.#struggleCount = atFloor && missing ? this.#struggleCount + 1 : 0;
    if (this.#struggleCount < STRUGGLE_REPORTS) return null;
    this.#struggled = true;
    return { gpuMs: gpu, fps, budget };
  }

  #advise(gpu, fps, budget, view, mayRaise) {
    if (this.#advised) return null;
    const scale = view.scale;
    let kind = null;
    let factor = 1;
    if (gpu !== null) {
      factor = Math.sqrt((budget * GPU_AIM) / gpu);
      if (gpu > budget * GPU_OVER) kind = 'slow';
      else if (mayRaise && gpu < budget * GPU_UNDER && Math.min(scale * factor, view.ceiling) >= scale + ADVICE_GAP) {
        kind = 'sharper';
      }
    } else if (!this.#rateCapped && fps !== null && fps < (1000 / budget) * NO_TIMING_FPS_SHARE) {
      kind = 'slow';
      factor = NO_TIMING_FPS_SHARE;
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
//                 per choice.
//   onStruggling  ({ gpuMs, fps, budget }): still too slow with every lever
//                 at its floor. Once.
export class Tuner {
  #settings;
  #post;
  #log;
  #onAdvice;
  #onStruggling;
  #now;
  #policy = new TunePolicy();
  #compilingUntil = null;

  constructor({
    settings,
    post,
    log = (line) => console.info(`[tune] ${line}`),
    onAdvice = () => {},
    onStruggling = () => {},
    now = () => performance.now(),
  }) {
    this.#settings = settings;
    this.#post = post;
    this.#log = log;
    this.#onAdvice = onAdvice;
    this.#onStruggling = onStruggling;
    this.#now = now;
    settings.attachTuner(this);
    globalThis.document?.addEventListener('visibilitychange', () => this.#policy.restart(this.#now()));
  }

  // The scene is on screen: after start-up and after every reload.
  ready() {
    this.#policy.ready(this.#now());
  }

  // A stats report (the whole `stats` message, or `stats.lastReport()`).
  // `mayRaise`: a good moment for a canvas resize (between rounds, a menu;
  // default true, for an app without such moments). The Settings being open
  // counts as one.
  report(report, mayRaise = true) {
    const summary = report?.summary;
    if (report?.status || !summary) return; // starting… / warming up…
    if (globalThis.document?.hidden) return;
    if (this.#compilingUntil !== null && this.#now() < this.#compilingUntil) return;
    const may = mayRaise || this.#settings.isOpen();
    const out = this.#policy.report(this.#now(), summary, this.#settings.tuneView(), may);
    this.#apply(out);
  }

  // The app changed what a frame costs (switched to lighter graphics,
  // loaded another kind of scene): tune afresh from the default, TAA back at
  // the mode's own scale.
  costChanged() {
    this.#restartFromDefault(this.#policy.costChanged(this.#now()));
    this.#log('cost changed: tuning afresh');
  }

  // From the Settings (and for an app that needs them itself).
  resized() {
    this.#policy.resized(this.#now());
  }

  userChose() {
    this.#policy.userChose(this.#now());
  }

  // A mode was picked: reports wait for its pipelines (compiled()).
  modeChanged() {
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
    this.#restartFromDefault(this.#policy.recalibrate(this.#now()));
    this.#log('Auto: tuning from scratch');
  }

  #restartFromDefault(resetTaa) {
    this.#settings.clearAutoScale();
    const own = this.#settings.tuneView().taaScale;
    if (resetTaa && own !== null) this.#post({ type: 'taa-scale', scale: own });
  }

  #apply(out) {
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
      this.#onAdvice(out.advice);
    }
    if (out.struggling) {
      const { gpuMs, fps, budget } = out.struggling;
      this.#log(
        `struggling: every lever at its floor, still over budget (GPU ${gpuMs === null ? 'n/a' : `${gpuMs.toFixed(1)} ms`}, ` +
          `${fps === null ? 'n/a' : fps.toFixed(0)} fps, budget ${budget.toFixed(1)} ms)`,
      );
      this.#onStruggling(out.struggling);
    }
  }
}
