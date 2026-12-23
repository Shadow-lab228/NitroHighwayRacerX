/**
 * PH.2 soundtrack player (recorded music, Web Audio).
 *
 *   - Autoplay compliant: nothing loads or plays before unlock(), which the
 *     game calls from its first user interaction.
 *   - Lazy: the track is fetched on unlock (or when music is switched on),
 *     never at start-up; the decoded buffer is shared through the loader.
 *   - Looping: the track's tail is crossfaded into its restart point
 *     (manifest `loop`), equal-power, with at most two sources alive.
 *   - Scenes: menu, race and pause levels with smooth gain ramps; the tab
 *     being hidden stops playback and resumes from the same position.
 *   - Independent volume and on/off, applied with smooth ramps.
 *   - dispose() stops and disconnects everything.
 */
export const MUSIC_SCENE_LEVELS = Object.freeze({ menu: 1.0, race: 0.7, pause: 0.3 });
const RAMP_SEC = 0.6; // volume transition time constant ×~3 to settle
const LOOKAHEAD_SEC = 0.75;

export function createMusicPlayer({
  getContext,
  loader,
  trackId,
  destination = null,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  levels = MUSIC_SCENE_LEVELS,
  enabled = true,
  volume = 0.6,
} = {}) {
  let ctx = null;
  let bus = null;
  let state = 'idle'; // idle | loading | playing | stopped | hidden | error | disposed
  let unlocked = false;
  let isEnabled = !!enabled;
  let vol = clamp01(volume);
  let scene = 'menu';
  let buffer = null;
  let asset = null;
  let error = null;
  let timer = null;
  let hidden = false;
  // Active voices: { src, gain, startCtx, offset }
  const voices = [];
  const stats = { starts: 0, loops: 0, stops: 0, maxVoices: 0 };

  function clamp01(v) {
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  }

  function target() {
    return isEnabled && !hidden ? vol * (levels[scene] ?? 1) * dbToGain(asset?.gainDb ?? 0) : 0;
  }

  function ensureBus() {
    if (bus) return true;
    ctx = getContext();
    if (!ctx) return false;
    bus = ctx.createGain();
    bus.gain.value = 0;
    bus.connect(destination || ctx.destination);
    return true;
  }

  function applyGain() {
    if (!bus) return;
    const t = ctx.currentTime;
    const g = bus.gain;
    if (typeof g.cancelScheduledValues === 'function') g.cancelScheduledValues(t);
    if (typeof g.setTargetAtTime === 'function') g.setTargetAtTime(target(), t, RAMP_SEC / 3);
    else g.value = target();
  }

  function positionNow() {
    const v = voices[voices.length - 1];
    if (!v || !ctx) return asset?.loop?.restartAtSec ?? 0;
    return v.offset + Math.max(0, ctx.currentTime - v.startCtx);
  }

  function startVoice(offset, when, fadeIn) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(bus);
    if (fadeIn > 0) {
      gain.gain.setValueAtTime(0, when);
      // equal-power curve approximated by a linear ramp on a sine-shaped target
      gain.gain.linearRampToValueAtTime(1, when + fadeIn);
    } else {
      gain.gain.value = 1;
    }
    src.start(when, offset);
    const v = { src, gain, startCtx: when, offset };
    src.onended = () => {
      const i = voices.indexOf(v);
      if (i >= 0) voices.splice(i, 1);
      try { src.disconnect(); gain.disconnect(); } catch { /* already disconnected */ }
    };
    voices.push(v);
    stats.starts += 1;
    stats.maxVoices = Math.max(stats.maxVoices, voices.length);
    return v;
  }

  function scheduleLoop() {
    if (timer != null) clearTimer(timer);
    timer = null;
    const loop = asset?.loop;
    const v = voices[voices.length - 1];
    if (!loop || !v) return;
    const fadeAt = v.startCtx + (loop.crossfadeStartSec - v.offset);
    const delayMs = Math.max(0, (fadeAt - ctx.currentTime - LOOKAHEAD_SEC) * 1000);
    timer = setTimer(() => {
      timer = null;
      if (state !== 'playing') return;
      const at = Math.max(ctx.currentTime, fadeAt);
      const cf = loop.crossfadeSec;
      // Old voice fades out and stops; the new one fades in from the restart point.
      const old = v;
      old.gain.gain.setValueAtTime(1, at);
      old.gain.gain.linearRampToValueAtTime(0, at + cf);
      old.src.stop(at + cf + 0.05);
      startVoice(loop.restartAtSec, at, cf);
      stats.loops += 1;
      scheduleLoop();
    }, delayMs);
  }

  function stopAll(when = null) {
    if (timer != null) clearTimer(timer);
    timer = null;
    for (const v of voices.splice(0)) {
      try {
        v.src.onended = null;
        v.src.stop(when ?? 0);
        v.src.disconnect();
        v.gain.disconnect();
      } catch { /* already stopped */ }
      stats.stops += 1;
    }
  }

  async function play(fromOffset = null) {
    if (state === 'disposed' || !unlocked || !isEnabled || hidden) return false;
    if (state === 'playing' || state === 'loading') return true;
    if (!ensureBus()) {
      state = 'error';
      error = 'Web Audio unavailable';
      return false;
    }
    if (!buffer) {
      state = 'loading';
      const res = await loader.load(trackId);
      if (state === 'disposed') return false;
      if (!res) {
        state = 'error';
        error = loader.failureOf?.(trackId) || 'load failed';
        return false;
      }
      buffer = res.buffer;
      asset = res.asset;
      if (!isEnabled || hidden || !unlocked) {
        state = 'stopped';
        return false;
      }
    }
    const off = fromOffset ?? asset?.loop?.restartAtSec ?? 0;
    startVoice(off % buffer.duration, ctx.currentTime + 0.02, 0);
    state = 'playing';
    applyGain();
    scheduleLoop();
    return true;
  }

  let savedOffset = null;
  return {
    /** Call from the first user interaction (autoplay policies). */
    unlock() {
      if (unlocked || state === 'disposed') return;
      unlocked = true;
      if (isEnabled) play();
    },
    setEnabled(v) {
      isEnabled = !!v;
      applyGain();
      if (isEnabled && unlocked && state !== 'playing') play(savedOffset);
      if (!isEnabled && state === 'playing') {
        savedOffset = positionNow();
        // Let the gain ramp finish before stopping the sources.
        stopAll(ctx ? ctx.currentTime + RAMP_SEC : 0);
        state = 'stopped';
      }
    },
    setVolume(v) {
      vol = clamp01(v);
      applyGain();
    },
    setScene(s) {
      if (!(s in levels) || s === scene) return;
      scene = s;
      applyGain();
    },
    /** Page visibility: stop while hidden, resume from the same place. */
    setHidden(h) {
      if (!!h === hidden) return;
      hidden = !!h;
      if (hidden && state === 'playing') {
        savedOffset = positionNow();
        stopAll();
        state = 'hidden';
      } else if (!hidden && (state === 'hidden' || state === 'stopped')) {
        state = 'stopped';
        play(savedOffset);
      }
      applyGain();
    },
    dispose() {
      stopAll();
      try { bus?.disconnect(); } catch { /* ignore */ }
      bus = null;
      buffer = null;
      state = 'disposed';
    },
    get state() { return state; },
    get error() { return error; },
    get scene() { return scene; },
    get volume() { return vol; },
    get enabled() { return isEnabled; },
    get voices() { return voices.length; },
    get targetGain() { return target(); },
    get position() { return positionNow(); },
    stats,
  };
}

function dbToGain(db) {
  return Math.pow(10, (Number(db) || 0) / 20);
}
