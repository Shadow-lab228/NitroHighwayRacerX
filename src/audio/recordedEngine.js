/**
 * A.1 recorded engine player (Web Audio). Plays a sound bank of looped
 * engine recordings (engineBank.js) driven by real drivetrain telemetry
 * (nvde-audio-2: engineRpm, engineLoad, throttle, shiftPhase,
 * clutchEngagement, revLimiter, airborne).
 *
 *   - One looping AudioBufferSourceNode + GainNode per layer, created once
 *     per start and reused; gains and playback rates follow the mix with
 *     setTargetAtTime ramps (no zipper noise, no per-frame node churn).
 *   - Buffers come from the shared lazy loader (one decode per asset, shared
 *     with every other player; only the selected bank is fetched).
 *   - If any layer of the bank cannot be loaded, the player reports
 *     `available: false` and plays nothing, so the game keeps its existing
 *     engine sound as the fallback.
 *   - stop() / dispose() stop and disconnect every node; restarting a race
 *     or changing car never leaves sources running (stats.liveSources).
 *
 * No oscillator or synthesised combustion sound is produced here: every
 * sample that reaches the speakers is from a recording.
 */
import { mixLayers, checkBank, dbToGain, createEngineAudioSmoother } from './engineBank.js';

const RAMP = 0.025; // setTargetAtTime time constant for gains / rates (s)

export function createRecordedEngine({
  getContext,
  loader,
  bank,
  destination = null,
  buffers = null, // optional { [layerId]: AudioBuffer } (audio lab: local files)
  volume = 1,
} = {}) {
  const problems = checkBank(bank);
  const stats = { starts: 0, stops: 0, liveSources: 0, maxLiveSources: 0, updates: 0, loadFailures: 0 };
  let ctx = null;
  let out = null; // master gain of this engine
  let voices = []; // { layer, src, gain }
  let state = problems.length ? 'invalid' : 'idle'; // idle | loading | ready | playing | unavailable | invalid | disposed
  let loaded = buffers ? { ...buffers } : null;
  let vol = volume;
  let mixOut = null;
  const smoother = createEngineAudioSmoother(bank.smoothing || {});
  let lastUpdateCtx = 0;

  function ensureCtx() {
    if (out) return true;
    ctx = getContext();
    if (!ctx) return false;
    out = ctx.createGain();
    out.gain.value = 0;
    out.connect(destination || ctx.destination);
    return true;
  }

  /** Fetch / decode every layer. Resolves to true when the bank is playable. */
  async function load() {
    if (state === 'invalid' || state === 'disposed') return false;
    if (loaded && bank.layers.every((l) => loaded[l.id])) {
      state = state === 'playing' ? state : 'ready';
      return true;
    }
    if (!loader) {
      state = 'unavailable';
      return false;
    }
    state = 'loading';
    const results = await Promise.all(bank.layers.map((l) => loader.load(l.assetId)));
    if (state === 'disposed') return false;
    if (results.some((r) => !r || !r.buffer)) {
      stats.loadFailures += 1;
      state = 'unavailable';
      return false;
    }
    loaded = {};
    bank.layers.forEach((l, i) => { loaded[l.id] = results[i].buffer; });
    state = 'ready';
    return true;
  }

  function start() {
    if (state !== 'ready' || !ensureCtx()) return false;
    stopVoices();
    const t = ctx.currentTime;
    voices = bank.layers.map((layer) => {
      const buf = loaded[layer.id];
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      if (Number.isFinite(layer.loopStartSec)) src.loopStart = layer.loopStartSec;
      if (Number.isFinite(layer.loopEndSec)) src.loopEnd = layer.loopEndSec;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain);
      gain.connect(out);
      // Random start offset so layers never phase together.
      const offset = buf.duration > 0 ? (Math.random() * buf.duration) % buf.duration : 0;
      src.start(t, offset);
      stats.liveSources += 1;
      return { layer, src, gain, layerGain: dbToGain(layer.gainDb ?? 0) };
    });
    stats.maxLiveSources = Math.max(stats.maxLiveSources, stats.liveSources);
    stats.starts += 1;
    smoother.reset();
    state = 'playing';
    applyMaster();
    return true;
  }

  function applyMaster() {
    if (!out) return;
    const t = ctx.currentTime;
    out.gain.cancelScheduledValues?.(t);
    out.gain.setTargetAtTime(state === 'playing' ? vol * dbToGain(bank.masterGainDb ?? 0) : 0, t, 0.08);
  }

  function stopVoices() {
    for (const v of voices) {
      try { v.src.stop(); } catch { /* already stopped */ }
      try { v.src.disconnect(); v.gain.disconnect(); } catch { /* ignore */ }
      stats.liveSources -= 1;
    }
    voices = [];
  }

  /**
   * One audio frame from telemetry (nvde-audio-2 frame or lab telemetry).
   * dt: seconds since the previous update.
   */
  function update(frame, dt = 1 / 60) {
    if (state !== 'playing' || !voices.length) return null;
    stats.updates += 1;
    const s = smoother.update(frame, Math.max(1e-3, Math.min(0.1, dt)));
    mixOut = mixLayers(bank, { rpm: s.rpm, load: s.load, throttle: frame.throttle, idleRpm: frame.idleRpm }, mixOut);
    const t = ctx.currentTime;
    // Rev limiter: the fuel cut makes the recorded engine stutter in level.
    const limiter = frame.revLimiter ? dbToGain(bank.limiterDipDb ?? -5) : 1;
    const level = mixOut.level * s.shiftDip * limiter;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      v.gain.gain.setTargetAtTime(mixOut.gains[i] * v.layerGain * level, t, RAMP);
      v.src.playbackRate.setTargetAtTime(mixOut.rates[i], t, RAMP);
    }
    lastUpdateCtx = t;
    return mixOut;
  }

  function setVolume(v) {
    vol = Number.isFinite(v) ? Math.max(0, Math.min(1.5, v)) : 1;
    applyMaster();
  }

  function stop() {
    if (state === 'playing') {
      state = 'ready';
      applyMaster();
      stats.stops += 1;
      stopVoices();
    }
  }

  function dispose() {
    stopVoices();
    try { out?.disconnect(); } catch { /* ignore */ }
    out = null;
    loaded = null;
    state = 'disposed';
  }

  /** Snapshot of the layer mix for the audio lab / diagnostics. */
  function inspect() {
    return {
      state,
      bank: bank.id,
      layers: bank.layers.map((l, i) => ({
        id: l.id,
        role: l.role,
        nominalRpm: l.nominalRpm,
        gain: mixOut ? mixOut.gains[i] : 0,
        rate: mixOut ? mixOut.rates[i] : 0,
      })),
      smoothedRpm: smoother.state.rpm,
      smoothedLoad: smoother.state.load,
      shiftDip: smoother.state.shiftDip,
      lastUpdate: lastUpdateCtx,
    };
  }

  return {
    bank,
    problems,
    stats,
    load,
    start,
    stop,
    update,
    setVolume,
    dispose,
    inspect,
    get state() { return state; },
    get available() { return state === 'ready' || state === 'playing'; },
  };
}
