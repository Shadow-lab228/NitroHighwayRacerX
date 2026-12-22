/**
 * PH.1H reproducible in-game test scenarios for NVDE (development only).
 *
 *   /?physics=nvde&scenario=ramp-left&speed=60
 *
 * A scenario only chooses where the car starts and how fast it is moving,
 * then holds a speed with throttle (lane-keeping, or a fixed steering input
 * for the angled and barrier cases) until the event is over. It never
 * writes the chassis pose after the start: rotations, airtime and landings
 * are the simulation's own. Control returns to the player when the event
 * is over; Y repeats the scenario (T is the game's sky key).
 *
 * Geometry (matches scripts/ph1h-ramp-study.mjs):
 *   lateral offset +3.0 m from the ramp centre puts the car's LEFT wheels on
 *   a 5.4 m wide ramp (its right wheels stay on the road); -3.0 m the right
 *   wheels. +6 m with a 6° nose-left yaw makes the front-left wheel meet the
 *   ramp's edge first, partway up the slope.
 */
export const SCENARIOS = Object.freeze({
  'ramp-full': { label: 'Full-width launch ramp', target: 'launch', offset: 0, yawDeg: 0, kmh: 100, holdSec: 7 },
  'ramp-left': { label: 'Left wheels on the launch ramp', target: 'launch', offset: 3.0, yawDeg: 0, kmh: 60, holdSec: 8 },
  'ramp-right': { label: 'Right wheels on the launch ramp', target: 'launch', offset: -3.0, yawDeg: 0, kmh: 60, holdSec: 8 },
  'ramp-front-wheel': { label: 'Front-left wheel first, 6° approach', target: 'launch', offset: 6.0, yawDeg: 6, kmh: 90, holdSec: 7, fixedSteer: 0 },
  'ramp-asym-landing': { label: '2° approach across the deck (asymmetric landing)', target: 'launch', offset: 0.8, yawDeg: 2, kmh: 120, holdSec: 7, fixedSteer: 0 },
  'mega-full': { label: 'Full-width mega ramp', target: 'mega', offset: 0, yawDeg: 0, kmh: 160, holdSec: 9 },
  barricade: { label: 'Roadwork barricade, head on', target: 'hazard', offset: 0, yawDeg: 0, kmh: 80, holdSec: 5 },
  guardrail: { label: 'Steer into the guardrail', target: null, laneAbs: 12, yawDeg: 0, kmh: 140, holdSec: 6, fixedSteer: 0.35, aheadM: 300 },
  kerb: { label: 'Drift onto the kerb and apron', target: null, laneAbs: 15, yawDeg: 0, kmh: 60, holdSec: 6, fixedSteer: 0.08, aheadM: 300 },
});

/** Distance from the car's start to the ramp centre (same as the Node study). */
export const APPROACH_M = 45;
/** Only ramps at least this far ahead are used, so the world can stream in. */
export const MIN_AHEAD_M = 120;

export function parseScenario(search = '') {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    return null;
  }
  const id = p.get('scenario');
  if (!id || !Object.prototype.hasOwnProperty.call(SCENARIOS, id)) return null;
  const def = SCENARIOS[id];
  const sp = Number(p.get('speed'));
  const kmh = Number.isFinite(sp) && sp >= 10 && sp <= 330 ? sp : def.kmh;
  return { id, def, kmh };
}

/**
 * Where to start. challenges: [{ kind, s, laneX, halfLen }] in road
 * distance; carS: the car's road distance now.
 * Returns { sStart, lane, yawOffsetRad, kmh, steer (null = keep lane), target } or null.
 */
export function planScenario(sc, challenges, carS) {
  const { def, kmh } = sc;
  const yawOffsetRad = (def.yawDeg || 0) * (Math.PI / 180);
  if (!def.target) {
    return { sStart: carS + (def.aheadM || 300), lane: def.laneAbs || 0, yawOffsetRad, kmh, steer: def.fixedSteer ?? null, target: null };
  }
  const candidates = challenges
    .filter((c) => c.kind === def.target && c.s - carS >= MIN_AHEAD_M)
    .sort((a, b) => a.s - b.s);
  const t = candidates[0];
  if (!t) return null;
  return {
    sStart: t.s - APPROACH_M,
    lane: t.laneX + def.offset,
    yawOffsetRad,
    kmh,
    steer: def.fixedSteer ?? null,
    target: { kind: t.kind, s: t.s, laneX: t.laneX, halfLen: t.halfLen, halfWidth: t.halfWidth, height: t.height },
  };
}

/** Per-step measurements while a scenario runs (same fields as the Node study). */
export function createScenarioRecorder() {
  const r = {
    steps: 0,
    maxRollDeg: 0,
    cumulativeRollDeg: 0,
    peakRollRateDegS: 0,
    airtimeSec: 0,
    peakHeightM: 0,
    firstOnRamp: null,
    wheelSequence: [],
    bumpStopSteps: [0, 0, 0, 0],
    chassisContacts: 0,
    maxContactN: 0,
    landing: null,
    recoveries: 0,
    nan: false,
  };
  let cum = 0;
  let prev = [false, false, false, false];
  const D = 180 / Math.PI;
  const names = ['FL', 'FR', 'RL', 'RR'];
  return {
    data: r,
    step(state, tel, events) {
      r.steps += 1;
      const on = tel.wheelSurface.map((sf) => sf === 'rampSteel');
      for (let k = 0; k < 4; k++) {
        if (on[k] !== prev[k] && r.wheelSequence.length < 24) r.wheelSequence.push(`${(r.steps / 60).toFixed(2)}s ${names[k]} ${on[k] ? 'on' : 'off'}`);
        if (tel.suspensionCompression[k] >= 0.98) r.bumpStopSteps[k] += 1;
      }
      if (!r.firstOnRamp && on.some(Boolean)) r.firstOnRamp = names.filter((_, k) => on[k]);
      prev = on;
      cum += tel.angularVelocity.z / 60;
      if (Math.abs(cum * D) > Math.abs(r.cumulativeRollDeg)) r.cumulativeRollDeg = cum * D;
      r.maxRollDeg = Math.max(r.maxRollDeg, Math.abs(tel.roll * D));
      r.peakRollRateDegS = Math.max(r.peakRollRateDegS, Math.abs(tel.angularVelocity.z * D));
      r.airtimeSec = Math.max(r.airtimeSec, tel.airTimeSec);
      r.peakHeightM = Math.max(r.peakHeightM, state.relY);
      for (const e of events) {
        if (e.type === 'collision' && e.kind !== 'road' && e.kind !== 'apron') {
          r.chassisContacts += 1;
          r.maxContactN = Math.max(r.maxContactN, e.forceN);
        }
        if (e.type === 'landing' && !r.landing && e.airTimeSec > 0.2) r.landing = { airTimeSec: +e.airTimeSec.toFixed(2), peakLoadN: Math.round(e.peakLoadN) };
        if (e.type === 'recover') r.recoveries += 1;
      }
      if (!Number.isFinite(state.carS) || !Number.isFinite(tel.roll)) r.nan = true;
    },
    summary() {
      const out = { ...r };
      for (const k of ['maxRollDeg', 'cumulativeRollDeg', 'peakRollRateDegS', 'airtimeSec', 'peakHeightM']) out[k] = +r[k].toFixed(1);
      out.maxContactN = Math.round(r.maxContactN);
      return out;
    },
  };
}
