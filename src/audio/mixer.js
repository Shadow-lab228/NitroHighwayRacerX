/**
 * A.1 audio mixer: independent buses with a limiter on the master.
 *
 *   engine ──┐
 *   environment ─┤ (game SFX, through the game's mute)
 *   collision ───┘──► listener ──┐
 *   music ───────────────────────┴─► master gain ─► limiter ─► speakers
 *
 * The limiter (DynamicsCompressor, fast attack, high ratio, threshold
 * −3 dBFS) keeps the sum from clipping when the engine, music, impacts and
 * wind all peak together. Levels are linear 0..1 and ramp smoothly.
 */
export const MIXER_BUSES = Object.freeze(['master', 'engine', 'music', 'environment', 'collision']);

export function createAudioMixer(ctx, { levels = {} } = {}) {
  const master = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.knee.value = 3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  const analyser = typeof ctx.createAnalyser === 'function' ? ctx.createAnalyser() : null;
  master.connect(limiter);
  limiter.connect(ctx.destination);
  if (analyser) {
    analyser.fftSize = 1024;
    limiter.connect(analyser);
  }
  const music = ctx.createGain();
  music.connect(master);
  const buses = { master, music, engine: null, environment: null, collision: null };
  const current = { master: 0.9, engine: 0.9, music: 1, environment: 0.8, collision: 0.9, ...levels };

  function apply(name) {
    const node = buses[name];
    if (!node) return;
    const v = Number.isFinite(current[name]) ? Math.max(0, Math.min(1, current[name])) : 1;
    const t = ctx.currentTime;
    if (typeof node.gain.setTargetAtTime === 'function') node.gain.setTargetAtTime(v, t, 0.05);
    else node.gain.value = v;
  }

  /** Attach game-side buses (they already exist inside the SoundEngine). */
  function attach(name, gainNode) {
    buses[name] = gainNode;
    apply(name);
  }

  function setLevels(next) {
    for (const k of MIXER_BUSES) if (next[k] != null) { current[k] = next[k]; apply(k); }
  }

  /** Peak level after the limiter (0..1), for meters. */
  const peakBuf = analyser ? new Float32Array(analyser.fftSize) : null;
  function peak() {
    if (!analyser) return 0;
    analyser.getFloatTimeDomainData(peakBuf);
    let p = 0;
    for (let i = 0; i < peakBuf.length; i++) p = Math.max(p, Math.abs(peakBuf[i]));
    return p;
  }

  for (const k of MIXER_BUSES) apply(k);
  return { buses, limiter, analyser, attach, setLevels, peak, levels: current, input: master };
}
