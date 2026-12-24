/**
 * NVDE PH.3 engine model: a rotating crankshaft with its own inertia, driven
 * by a full-throttle torque curve and slowed by friction and pumping losses.
 * Pure and DOM-free; the powertrain (powertrain.js) couples it to the
 * gearbox through the clutch.
 *
 *   torque(rpm, plate) = plate · T_wot(rpm) · torqueScale · powerScale
 *                        − (1 − plate) · T_drag(rpm)
 *
 *   T_wot   full-throttle (net, at the crank) torque curve, piecewise linear
 *   T_drag  friction + pumping torque with the throttle shut:
 *           c0 + c1·rpm + c2·rpm² (this is the engine braking torque)
 *   plate   effective throttle 0..1 after the throttle-body lag, the idle
 *           controller, the rev limiter and any torque cut (shift, traction
 *           control, top-speed governor)
 *
 * Engine speed is integrated from the net torque on the crank inertia, so it
 * free-revs quickly in neutral or with the clutch open and is held by the
 * drivetrain when the clutch is locked. RPM is never derived from road speed.
 *
 * PH.4 optional engine features (absent = the PH.3 naturally aspirated
 * engine, unchanged):
 *   turbo     `{ boostShare, spoolTauSec, bleedTauSec, spoolStartRpm,
 *             fullBoostRpm }`: `boostShare` of the full-throttle curve needs
 *             boost, which builds with a first-order lag toward a target set
 *             by the throttle and the engine speed (turbo lag) and bleeds off
 *             faster when the throttle closes.
 *   electric  `{ torqueNm, powerW }`: a motor on the crank (hybrid) adding
 *             min(torqueNm, powerW / ω) times the driver's throttle, with no
 *             lag (it fills the turbo lag, as on the McLaren P1).
 *
 * Rev limiter: fuel cut at `limiterRpm`, restored below
 * `limiterRpm − limiterHysteresisRpm` (a hard-cut limiter, as on most
 * performance engines).
 */

export const RAD_PER_RPM = (2 * Math.PI) / 60;
export const RPM_PER_RAD = 60 / (2 * Math.PI);

/** Piecewise-linear interpolation in a sorted [[x, y], …] table (clamped). */
export function interpTable(table, x) {
  const n = table.length;
  if (x <= table[0][0]) return table[0][1];
  if (x >= table[n - 1][0]) return table[n - 1][1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (table[mid][0] <= x) lo = mid;
    else hi = mid;
  }
  const [x0, y0] = table[lo];
  const [x1, y1] = table[hi];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

/** Validate and freeze an engine definition (throws on nonsense). */
export function checkEngineSpec(e) {
  const need = ['idleRpm', 'redlineRpm', 'limiterRpm', 'inertiaKgM2', 'torqueCurve'];
  for (const k of need) if (e[k] == null) throw new Error(`engine spec: ${k} is required`);
  if (!(e.idleRpm > 300 && e.idleRpm < e.redlineRpm && e.redlineRpm <= e.limiterRpm)) throw new Error('engine spec: need 300 < idle < redline <= limiter');
  if (!(e.inertiaKgM2 > 0)) throw new Error('engine spec: inertia must be positive');
  const c = e.torqueCurve;
  if (!Array.isArray(c) || c.length < 2) throw new Error('engine spec: torque curve needs at least two points');
  for (let i = 1; i < c.length; i++) if (!(c[i][0] > c[i - 1][0])) throw new Error('engine spec: torque curve rpm must increase');
  return e;
}

/** Peak torque and peak power of a definition (diagnostics, tests, report). */
export function enginePeaks(e, scale = e.torqueScale ?? 1) {
  let peakT = 0;
  let peakTRpm = 0;
  let peakP = 0;
  let peakPRpm = 0;
  for (let rpm = e.idleRpm; rpm <= e.limiterRpm; rpm += 10) {
    const m = e.electric ? Math.min(e.electric.torqueNm, e.electric.powerW / (rpm * RAD_PER_RPM)) : 0;
    const t = (interpTable(e.torqueCurve, rpm) + m) * scale;
    const p = t * rpm * RAD_PER_RPM;
    if (t > peakT) { peakT = t; peakTRpm = rpm; }
    if (p > peakP) { peakP = p; peakPRpm = rpm; }
  }
  return { peakTorqueNm: peakT, peakTorqueRpm: peakTRpm, peakPowerW: peakP, peakPowerRpm: peakPRpm };
}

export function createEngine(def) {
  const e = checkEngineSpec(def);
  const scale = Number.isFinite(e.torqueScale) && e.torqueScale > 0 ? e.torqueScale : 1;
  const drag = e.drag || { c0: 20, c1: 0.008, c2: 0 };
  const tau = Number.isFinite(e.throttleTauSec) && e.throttleTauSec > 0 ? e.throttleTauSec : 0.06;
  const hyst = Number.isFinite(e.limiterHysteresisRpm) ? e.limiterHysteresisRpm : 150;
  const idleKp = Number.isFinite(e.idleGainPer1000Rpm) ? e.idleGainPer1000Rpm : 0.6;
  const inertia = e.inertiaKgM2;
  const idleOmega = e.idleRpm * RAD_PER_RPM;
  const minOmega = 0.5 * idleOmega; // the clutch opens long before this; floor for safety only
  const limiterOmega = e.limiterRpm * RAD_PER_RPM;

  function dragTorque(rpm) {
    const r = Math.max(0, rpm);
    return drag.c0 + drag.c1 * r + (drag.c2 || 0) * r * r;
  }
  const turbo = e.turbo || null;
  const motor = e.electric || null;
  let boost = turbo ? 0 : 1; // 0..1 turbo boost level (1 for an engine without a turbo)
  function boostFactor() {
    return turbo ? 1 - turbo.boostShare + turbo.boostShare * boost : 1;
  }
  function motorTorque(rpm) {
    if (!motor) return 0;
    const w = Math.max(1, rpm * RAD_PER_RPM);
    return Math.min(motor.torqueNm, motor.powerW / w);
  }
  function wotTorque(rpm) {
    return interpTable(e.torqueCurve, Math.max(0, rpm)) * boostFactor() * scale;
  }
  // Throttle that exactly holds idle with no load: plate·T_wot = (1 − plate)·T_drag.
  const idlePlate = dragTorque(e.idleRpm) / (wotTorque(e.idleRpm) + dragTorque(e.idleRpm));

  const state = {
    omega: idleOmega, // rad/s
    rpm: e.idleRpm,
    plate: idlePlate, // effective throttle after lag, idle control, cuts
    driverPlate: 0, // lagged driver throttle (before idle control / cuts)
    torqueNm: 0, // net crank torque at the current plate and rpm
    wotTorqueNm: 0,
    powerW: 0,
    load: 0, // 0..1: positive torque / full-throttle torque at this rpm
    overrun: false, // throttle shut and the engine absorbing torque (engine braking)
    fuelCut: false, // rev limiter (hard cut)
    limiterScale: 1, // soft look-ahead below the limit (1 = no effect)
    idleActive: false,
    boost, // PH.4 turbo boost 0..1 (1 without a turbo)
  };

  /**
   * Set the throttle demand for this step. demand: driver 0..1, cut: 0..1
   * fraction of torque removed (shift cut, traction control, governor),
   * powerScale: nitro / boost multiplier on the full-throttle curve.
   */
  let powerScale = 1;
  let cut = 0;
  let demand = 0;
  function setDemand(driver, cutFrac = 0, ps = 1) {
    demand = Number.isFinite(driver) ? Math.max(0, Math.min(1, driver)) : 0;
    cut = Number.isFinite(cutFrac) ? Math.max(0, Math.min(1, cutFrac)) : 0;
    powerScale = Number.isFinite(ps) && ps > 0 ? Math.min(3, ps) : 1;
  }

  /**
   * Advance the throttle body and the limiter state by dt (call once per
   * step). riseHintRpm: how much the engine rose last step (the powertrain
   * passes it), so the limiter cuts before a step would carry the engine
   * past the limit rather than after.
   */
  function updateControls(dt, riseHintRpm = 0) {
    const k = 1 - Math.exp(-dt / tau);
    state.driverPlate += (demand - state.driverPlate) * k;
    if (turbo) {
      // Boost target: throttle × how far the engine is into its boost band.
      const band = Math.max(0, Math.min(1, (state.rpm - turbo.spoolStartRpm) / (turbo.fullBoostRpm - turbo.spoolStartRpm)));
      const target = state.driverPlate * (1 - cut) * band;
      const t = target > boost ? turbo.spoolTauSec : turbo.bleedTauSec ?? turbo.spoolTauSec * 0.5;
      boost += (target - boost) * (1 - Math.exp(-dt / t));
      state.boost = boost;
    }
    // Hard cut at the limit; just below it the look-ahead scales the throttle
    // so the next step lands at the limit instead of past it.
    if (state.rpm >= e.limiterRpm) state.fuelCut = true;
    else if (state.rpm < e.limiterRpm - hyst) state.fuelCut = false;
    const hint = Math.max(0, riseHintRpm);
    state.limiterScale = hint > 0 && state.rpm + hint > e.limiterRpm ? Math.max(0, Math.min(1, (e.limiterRpm - state.rpm) / hint)) : 1;
    let plate = state.driverPlate * (1 - cut) * state.limiterScale;
    // Idle controller: proportional air bypass holding idle rpm.
    const idleNeed = idlePlate + (idleKp * (e.idleRpm - state.rpm)) / 1000;
    state.idleActive = idleNeed > plate && state.rpm < e.idleRpm + 400;
    if (state.idleActive) plate = Math.min(1, idleNeed);
    if (state.fuelCut) plate = 0;
    state.plate = Math.max(0, Math.min(1, plate));
  }

  /** Net crank torque at rpm with the current plate (N·m). */
  function torqueAt(rpm) {
    const p = state.plate;
    let t = p * wotTorque(rpm) * powerScale - (1 - p) * dragTorque(rpm);
    // Hybrid motor: follows the driver's (lagged) throttle and the same cuts
    // as the engine (shift, traction control, limiter), never the idle air.
    if (motor && p > 0) t += Math.min(p, state.driverPlate) * motorTorque(rpm) * scale * powerScale;
    return t;
  }

  /** Integrate the crank with an external load torque (clutch) for dt. */
  function integrate(loadTorqueNm, dt) {
    // The limiter also acts between steps (free-revving engines rise fast).
    if (state.rpm >= e.limiterRpm) {
      state.fuelCut = true;
      state.plate = 0;
    }
    const t = torqueAt(state.rpm);
    const w0 = state.omega;
    let w1 = w0 + ((t - loadTorqueNm) / inertia) * dt;
    // PH.4: the fuel cut also acts inside the step. The engine's own
    // combustion torque never carries it past the limiter: when this step
    // would cross it, the cut lands at the limit (or wherever the shut
    // throttle alone would leave it, if that is higher because a load is
    // dragging it up; the powertrain bounds that case).
    if (w1 > limiterOmega && w1 > w0 && state.plate > 0) {
      const wShut = w0 + ((-dragTorque(state.rpm) - loadTorqueNm) / inertia) * dt;
      w1 = Math.max(Math.min(w1, Math.max(limiterOmega, w0)), wShut);
      state.fuelCut = true;
      state.plate = 0;
    }
    state.omega = w1;
    if (state.omega < minOmega) state.omega = minOmega;
    state.rpm = state.omega * RPM_PER_RAD;
  }

  /** Clutch locked: the crank turns with the gearbox input. */
  function setOmega(omega) {
    state.omega = Math.max(minOmega, omega);
    state.rpm = state.omega * RPM_PER_RAD;
  }

  /** Refresh the reported torque / power / load after the step. */
  function report() {
    const rpm = state.rpm;
    const wot = wotTorque(rpm) * powerScale + motorTorque(rpm) * scale * powerScale;
    const t = torqueAt(rpm);
    state.wotTorqueNm = wot;
    state.torqueNm = t;
    state.powerW = t * state.omega;
    state.load = wot > 1e-6 ? Math.max(0, Math.min(1, t / wot)) : 0;
    state.overrun = t < 0;
  }

  function reset() {
    state.omega = idleOmega;
    state.rpm = e.idleRpm;
    state.plate = idlePlate;
    state.driverPlate = 0;
    state.fuelCut = false;
    state.limiterScale = 1;
    state.idleActive = false;
    boost = turbo ? 0 : 1;
    state.boost = boost;
    demand = 0;
    cut = 0;
    powerScale = 1;
    report();
  }
  report();

  return {
    def: e,
    state,
    inertia,
    idlePlate,
    setDemand,
    updateControls,
    torqueAt,
    wotTorque,
    motorTorque,
    dragTorque,
    integrate,
    setOmega,
    limiterOmega,
    report,
    reset,
  };
}
