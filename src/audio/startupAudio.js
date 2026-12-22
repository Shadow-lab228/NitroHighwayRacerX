/**
 * PH.2 vehicle start-up sound (recorded, plays once per race start).
 *
 *   - Plays the approved start-up recording when the car starts (race
 *     countdown), once per run: a second request while it plays, or again in
 *     the same run, is ignored (no overlapping ignition).
 *   - Hands over to the existing idle engine audio: the idle loop is ducked
 *     while the start-up's crank and bark play, then brought back over
 *     `idleBlendSec` from `settleSec`, while the recording's own idle tail
 *     continues underneath (its original sound is not filtered or re-made).
 *   - When the asset is not integrated (missing or licence pending), nothing
 *     is requested and the game's existing engine audio is used, unchanged.
 */
export function createStartupAudio({ getContext, loader, assetId, destination = null, duck = null, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (h) => clearTimeout(h), enabled = true } = {}) {
  let playing = null; // { src, gain }
  let runToken = null;
  let lastRunPlayed = null;
  let isEnabled = !!enabled;
  let timer = null;
  const stats = { requests: 0, plays: 0, ignoredOverlap: 0, ignoredRepeat: 0, unavailable: 0 };

  function restoreIdle(rampSec = 0.2) {
    if (timer != null) clearTimer(timer);
    timer = null;
    duck?.(1, rampSec);
  }

  /**
   * Request the start-up for run `token` (any value that changes per run).
   * Resolves to 'played' | 'overlap' | 'repeat' | 'disabled' | 'unavailable'.
   */
  async function play(token = 'run') {
    stats.requests += 1;
    if (!isEnabled) return 'disabled';
    if (playing) {
      stats.ignoredOverlap += 1;
      return 'overlap';
    }
    if (lastRunPlayed === token) {
      stats.ignoredRepeat += 1;
      return 'repeat';
    }
    runToken = token;
    const res = await loader.load(assetId);
    if (!res) {
      stats.unavailable += 1;
      return 'unavailable';
    }
    if (playing || runToken !== token || !isEnabled) return playing ? 'overlap' : 'disabled';
    const ctx = getContext();
    if (!ctx) return 'unavailable';
    const src = ctx.createBufferSource();
    src.buffer = res.buffer;
    const gain = ctx.createGain();
    gain.gain.value = Math.pow(10, (res.asset.gainDb || 0) / 20);
    src.connect(gain);
    gain.connect(destination || ctx.destination);
    playing = { src, gain };
    lastRunPlayed = token;
    stats.plays += 1;
    // Idle loop: ducked now, brought back from settleSec over idleBlendSec.
    duck?.(0.15, 0.05);
    const settle = res.asset.settleSec ?? 3;
    const blend = res.asset.idleBlendSec ?? 4;
    timer = setTimer(() => {
      timer = null;
      duck?.(1, blend);
    }, settle * 1000);
    src.onended = () => {
      try { src.disconnect(); gain.disconnect(); } catch { /* already */ }
      if (playing && playing.src === src) playing = null;
    };
    src.start();
    return 'played';
  }

  /** Stop at once (race abandoned / back to menu). */
  function stop() {
    if (playing) {
      try { playing.src.onended = null; playing.src.stop(); playing.src.disconnect(); playing.gain.disconnect(); } catch { /* already */ }
      playing = null;
    }
    restoreIdle();
  }

  return {
    play,
    stop,
    setEnabled(v) {
      isEnabled = !!v;
      if (!isEnabled) stop();
    },
    /** A new run may play the start-up again. */
    newRun() {
      lastRunPlayed = null;
    },
    dispose() {
      stop();
      runToken = null;
    },
    get playing() { return !!playing; },
    get enabled() { return isEnabled; },
    stats,
  };
}
