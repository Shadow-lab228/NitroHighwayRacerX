/**
 * A.1 recorded engine sound bank: definitions and the pure layer-mixing
 * maths (no Web Audio here, so it is tested in Node).
 *
 * A bank is a set of looped recordings ("layers"), each recorded at a
 * roughly steady engine speed and load:
 *
 *   { id, label, source, layers: [
 *       { id, assetId, role: 'idle' | 'on' | 'off', nominalRpm,
 *         nominalRpmSource: 'measured' | 'estimated' | 'assigned',
 *         gainDb }, … ],
 *     minRate, maxRate, crossfadeRpm }
 *
 *   role 'on'    recorded under load (accelerating): used with the throttle open
 *   role 'off'   recorded off load (decelerating / overrun): throttle shut
 *   role 'idle'  recorded at idle: blended in near idle rpm
 *
 * Mixing for a telemetry frame (rpm, load, throttle):
 *   1. Within each role group, the two layers either side of the current rpm
 *      are equal-power crossfaded across `crossfadeRpm` around the midpoint
 *      between their nominal speeds. Layers further away are silent.
 *   2. Each layer plays at rate = rpm / nominalRpm, clamped to
 *      [minRate, maxRate] (conservative, to keep the recording's timbre).
 *      Past a layer's useful range the next layer takes over instead of the
 *      recording being pitched further.
 *   3. The 'on' and 'off' groups are equal-power crossfaded by the smoothed
 *      engine load (falling back to throttle when load is unknown). A bank
 *      without 'off' layers uses the 'on' layers quieter for overrun.
 *   4. The idle layer fades in below idleRpm + idleBlendRpm.
 *   5. Overall gain follows load (louder under load) within a modest range.
 * Gains sum to (close to) unity power, so the mix never jumps in loudness
 * when it moves from one layer to the next.
 */

export const BANK_ROLES = Object.freeze(['idle', 'on', 'off']);

export function dbToGain(db) {
  return Math.pow(10, (Number.isFinite(db) ? db : 0) / 20);
}

/** Equal-power pair: k in 0..1 → [gainA, gainB] with gA² + gB² = 1. */
export function equalPower(k) {
  const x = Math.max(0, Math.min(1, k));
  return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2)];
}

/** Validate a bank; returns a list of problems (empty when usable). */
export function checkBank(bank) {
  const problems = [];
  if (!bank || !Array.isArray(bank.layers)) return ['bank has no layers'];
  const on = bank.layers.filter((l) => l.role === 'on');
  if (on.length < 1) problems.push('needs at least one on-load layer');
  for (const l of bank.layers) {
    if (!BANK_ROLES.includes(l.role)) problems.push(`${l.id}: unknown role ${l.role}`);
    if (!(l.nominalRpm > 0)) problems.push(`${l.id}: nominalRpm must be positive`);
  }
  if (!(bank.minRate > 0 && bank.maxRate >= bank.minRate)) problems.push('minRate/maxRate invalid');
  return problems;
}

/** Sorted layer indices per role (cached per bank; banks may be frozen). */
const groupCache = new WeakMap();
function groups(bank) {
  const hit = groupCache.get(bank);
  if (hit) return hit;
  const g = { idle: [], on: [], off: [] };
  bank.layers.forEach((l, i) => g[l.role]?.push(i));
  for (const k of Object.keys(g)) g[k].sort((a, b) => bank.layers[a].nominalRpm - bank.layers[b].nominalRpm);
  groupCache.set(bank, g);
  return g;
}

/**
 * Crossfade weights within one role group at rpm. Writes into out[layerIndex].
 * Returns the power sum written (1 when the group has layers).
 */
function groupWeights(bank, idx, rpm, scale, out) {
  if (!idx.length || scale <= 0) return 0;
  const L = bank.layers;
  const xf = Math.max(1, bank.crossfadeRpm ?? 1200);
  if (idx.length === 1 || rpm <= L[idx[0]].nominalRpm) {
    out[idx[0]] += scale;
    return scale;
  }
  const last = idx[idx.length - 1];
  if (rpm >= L[last].nominalRpm) {
    out[last] += scale;
    return scale;
  }
  for (let j = 0; j < idx.length - 1; j++) {
    const a = L[idx[j]].nominalRpm;
    const b = L[idx[j + 1]].nominalRpm;
    if (rpm < a || rpm > b) continue;
    const mid = 0.5 * (a + b);
    const half = Math.min(xf, b - a) / 2;
    const k = (rpm - (mid - half)) / (2 * half);
    const [ga, gb] = equalPower(k);
    out[idx[j]] += ga * scale;
    out[idx[j + 1]] += gb * scale;
    return scale;
  }
  return 0;
}

/**
 * Mix for one frame. state: { rpm, load, throttle, idleRpm } (load may be null).
 * Returns { gains: Float64Array(n) (linear, before layer gainDb and the
 * master), rates: Float64Array(n), onWeight, idleWeight, level }.
 * `out` (optional) is reused to stay allocation-free.
 */
export function mixLayers(bank, state, out = null) {
  const n = bank.layers.length;
  const res = out || { gains: new Float64Array(n), rates: new Float64Array(n), onWeight: 1, idleWeight: 0, level: 1 };
  res.gains.fill(0);
  const g = groups(bank);
  const rpm = Math.max(0, Number(state.rpm) || 0);
  const idleRpm = state.idleRpm || bank.idleRpm || 900;
  const loadRaw = Number.isFinite(state.load) ? state.load : Number(state.throttle) || 0;
  const load = Math.max(0, Math.min(1, loadRaw));

  // Idle blend.
  const idleBlend = bank.idleBlendRpm ?? 700;
  const idleW = g.idle.length ? Math.max(0, Math.min(1, 1 - (rpm - idleRpm) / idleBlend)) : 0;
  const [gRun, gIdle] = equalPower(idleW);
  if (g.idle.length) groupWeights(bank, g.idle, rpm, gIdle, res.gains);

  // On / off load.
  const hasOff = g.off.length > 0;
  const [gOff, gOn] = equalPower(load);
  if (hasOff) {
    groupWeights(bank, g.on, rpm, gRun * gOn, res.gains);
    groupWeights(bank, g.off, rpm, gRun * gOff, res.gains);
  } else {
    // Overrun without dedicated recordings: the on-load layers, quieter.
    const offLevel = dbToGain(bank.offLoadGainDb ?? -7);
    groupWeights(bank, g.on, rpm, gRun * Math.sqrt(gOn * gOn + gOff * gOff * offLevel * offLevel), res.gains);
  }

  // Playback rates: rpm / nominal, clamped.
  for (let i = 0; i < n; i++) {
    const l = bank.layers[i];
    const r = rpm / l.nominalRpm;
    res.rates[i] = Math.max(bank.minRate, Math.min(bank.maxRate, r || bank.minRate));
  }
  res.onWeight = gOn;
  res.idleWeight = idleW;
  // Load-dependent loudness (on-load is louder), modest range.
  const lo = dbToGain(bank.levelOffDb ?? -4);
  res.level = lo + (1 - lo) * load;
  return res;
}

/** Sum of squared gains (power): ~1 for any rpm/load (tests use this). */
export function mixPower(gains) {
  let p = 0;
  for (let i = 0; i < gains.length; i++) p += gains[i] * gains[i];
  return p;
}

/**
 * Smooth telemetry for the audio (audio frames arrive at render rate, the
 * simulation steps at 60 Hz): first-order smoothing of rpm and load with
 * separate rise / fall times, plus a short gain dip during gear changes.
 */
export function createEngineAudioSmoother({ rpmTau = 0.03, loadRiseTau = 0.05, loadFallTau = 0.12, shiftDipDb = -6 } = {}) {
  const s = { rpm: 0, load: 0, shiftDip: 1, init: false };
  return {
    state: s,
    update(frame, dt) {
      const rpm = Number(frame.engineRpm) || 0;
      const load = Number.isFinite(frame.engineLoad) ? frame.engineLoad : Number(frame.throttle) || 0;
      if (!s.init) {
        s.rpm = rpm;
        s.load = load;
        s.init = true;
      }
      const kr = 1 - Math.exp(-dt / rpmTau);
      s.rpm += (rpm - s.rpm) * kr;
      const tau = load > s.load ? loadRiseTau : loadFallTau;
      s.load += (load - s.load) * (1 - Math.exp(-dt / tau));
      // Shift dip: deepest in the clutch-open part of the shift.
      const shifting = frame.shiftPhase && frame.shiftPhase !== 'none';
      const ce = Number.isFinite(frame.clutchEngagement) ? frame.clutchEngagement : 1;
      const target = shifting ? dbToGain(shiftDipDb * (1 - ce)) : 1;
      s.shiftDip += (target - s.shiftDip) * (1 - Math.exp(-dt / 0.02));
      return s;
    },
    reset() {
      s.init = false;
      s.shiftDip = 1;
    },
  };
}
