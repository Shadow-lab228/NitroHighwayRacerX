/**
 * NVDE PH.3 powertrain: engine → clutch → gearbox → final drive → AWD
 * torque split → wheels, with wheel-speed feedback. Replaces the PH.0–PH.2
 * power-limited force model (drivetrain.js, kept for the PH.1H reference car
 * and for `&drivetrain=ph2` A/B runs).
 *
 * Every step (60 Hz), around the wheel solver:
 *
 *   preSolve  1. Reverse logic (brake held at a standstill engages R, as in
 *               PH.0–PH.2), gearbox scheduler and shift sequence.
 *             2. Engine demand: driver throttle, with torque cuts for the
 *               upshift spark cut, the top-speed governor and traction
 *               control; downshifts blip the throttle to match revs.
 *             3. Clutch capacity = engagement × maxTorque. Engagement comes
 *               from the shift sequence and from the launch controller
 *               (opens near idle so the engine never stalls, closes as the
 *               engine or the wheels speed up).
 *             4. Clutch torque. Locked: the engine torque passes straight
 *               through and the engine's inertia is added to the driven
 *               wheels (reflected through the gear: I_e·G²·share). Slipping:
 *               the clutch passes its capacity in the direction of the speed
 *               difference (dry friction).
 *             5. Wheel torque = clutch torque × G × efficiency × share; brake
 *               torque per wheel with the PH.2 balance, capped at the tyre's
 *               traction, with an ABS release on locking wheels.
 *   solver    integrates each wheel's spin against its tyre (wheelSolver.js).
 *   postSolve Gearbox input speed from the new wheel speeds. Locked: the
 *             engine turns with it. Slipping: the engine is integrated on its
 *             own (4 sub-steps) and the clutch locks when the speeds meet and
 *             the capacity can carry the engine torque.
 *
 * Energy: a locked clutch is a rigid link; a slipping clutch only ever
 * removes energy (torque opposes the speed difference). The engine cannot
 * gain speed from nothing: its speed changes only through its own torque,
 * the clutch torque, or the lock to the gearbox when the speeds match within
 * `lockToleranceRpm`.
 *
 * AWD split: fixed front/rear torque share (spec.drivetrain.frontTorqueShare),
 * equal left/right (open differentials). The handbrake decouples the rear
 * axle as in PH.2: all drive goes to the front while it is held.
 */
import { createEngine, RAD_PER_RPM, RPM_PER_RAD } from './engine.js';
import { createTransmission, SHIFT_PHASES } from './transmission.js';

export const POWERTRAIN_MODELS = Object.freeze({ PH3: 'nvde-ph3', PH2: 'ph2-force' });

export const POWERTRAIN_FEATURES = Object.freeze({
  throttle: true,
  braking: true,
  reverse: true,
  engineRpm: true,
  torqueCurve: true,
  engineInertia: true,
  engineBraking: true,
  revLimiter: true,
  idleControl: true,
  transmission: true,
  clutch: true,
  differential: 'open, fixed AWD split',
  wheelSpin: true,
  tractionControl: true,
  abs: true,
  handbrake: true,
  nitro: 'torque multiplier on the full-throttle curve',
});

const REVERSE_ENGAGE_SPEED_MS = 0.8;
const GOVERNOR_FADE_MS = 1.5;
const ENGINE_SUBSTEPS = 4;

function smoothstep(e0, e1, x) {
  const k = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return k * k * (3 - 2 * k);
}

function clamp01(v) {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

export function createPowertrain(spec) {
  const d = spec.drivetrain;
  const engine = createEngine(spec.engine);
  const trans = createTransmission(spec.transmission);
  const clutchDef = spec.transmission.clutch;
  const tc = spec.drivetrain.tractionControl || null;
  const absDef = spec.drivetrain.abs || null;
  const longScale = Number.isFinite(spec.tyre?.muLongScale) && spec.tyre.muLongScale > 0 ? spec.tyre.muLongScale : 1;
  const eff = Number.isFinite(spec.transmission.efficiency) ? spec.transmission.efficiency : d.drivelineEfficiency;
  const idleOmega = engine.def.idleRpm * RAD_PER_RPM;
  const lockTol = (clutchDef.lockToleranceRpm ?? 25) * RAD_PER_RPM;
  const limitOmega = engine.def.limiterRpm * RAD_PER_RPM;
  const overspeedTol = 5 * RAD_PER_RPM;
  const wheelInertia = [spec.wheels.inertiaFront, spec.wheels.inertiaFront, spec.wheels.inertiaRear, spec.wheels.inertiaRear];
  const baseShare = [d.frontTorqueShare / 2, d.frontTorqueShare / 2, (1 - d.frontTorqueShare) / 2, (1 - d.frontTorqueShare) / 2];
  const share = new Float64Array(baseShare);
  // Active centre coupling (AWD): the front share moves away from a slipping
  // axle within [splitMin, splitMax], as an electronically controlled
  // coupling does. Fixed split when no range is given.
  const splitMin = Number.isFinite(d.frontShareMin) ? d.frontShareMin : d.frontTorqueShare;
  const splitMax = Number.isFinite(d.frontShareMax) ? d.frontShareMax : d.frontTorqueShare;
  const splitRate = Number.isFinite(d.splitRatePerSec) ? d.splitRatePerSec : 12;
  let frontShare = d.frontTorqueShare;
  const absFactor = new Float64Array([1, 1, 1, 1]);
  const axleTq = new Float64Array(4);
  const lsd = d.lsd && d.lsd.lockFraction > 0 ? d.lsd : null;
  const esc = d.stability && d.stability.enabled !== false ? d.stability : null;
  const wheelbase = spec.dimensions?.wheelbase || 2.6;
  const gripRef = (spec.tyre?.mu || 1) * 1.1;
  const radius = new Float64Array(4);
  // Axle-ratio compensation: the front and rear tyres have different rolling
  // radii (0.33 / 0.355 m), and the front drive ratio is matched so both axles
  // agree at the same road speed (as on the real car). k[i] = R_i / R_rear:
  // wheel i turns the gearbox at ω_i·k_i and receives torque × k_i.
  const kAxle = new Float64Array([1, 1, 1, 1]);

  const state = {
    model: POWERTRAIN_MODELS.PH3,
    throttle: 0,
    brake: 0,
    handbrake: 0,
    reversing: false,
    powerScale: 1,
    totalDriveN: 0,
    totalBrakeN: 0,
    limiter: 0, // top-speed governor: 0 = no cut, 1 = full cut
    gear: 1,
    gearCount: trans.gearCount,
    targetGear: 1,
    shiftPhase: SHIFT_PHASES.NONE,
    shiftDirection: 0,
    shiftProgress: 0,
    clutchEngagement: 0, // 0..1
    clutchCapacityNm: 0,
    clutchTorqueNm: 0,
    clutchLocked: false,
    clutchSlipRpm: 0,
    inputRpm: 0, // gearbox input speed from the wheels
    rpm: engine.state.rpm,
    idleRpm: engine.def.idleRpm,
    redlineRpm: engine.def.redlineRpm,
    limiterRpm: engine.def.limiterRpm,
    engineTorqueNm: 0,
    enginePowerW: 0,
    engineLoad: 0,
    plate: 0,
    engineBraking: false,
    revLimiter: false,
    tcCut: 0,
    tcTorqueCut: 0,
    escCut: 0, // PH.4 stability-control torque cut 0..1
    yawRateError: 0, // PH.4 oversteer yaw-rate excess (rad/s)
    drivenSlipAngle: 0, // PH.4 driven axle slip angle (rad)
    frontShare: d.frontTorqueShare,
    absActive: false,
    wheelTorqueNm: new Float64Array(4),
    lsdTransferNm: new Float64Array(2), // PH.4: torque moved left→right per axle (front, rear)
    // Counters for tests and diagnostics.
    shifts: 0,
    locks: 0,
    unlocks: 0,
    overspeedUnlocks: 0,
    limiterClamps: 0,
    maxRpm: engine.state.rpm,
  };

  let locked = false;
  let lastRpm = engine.state.rpm;
  let clutchTorque = 0; // N·m at the clutch for this step
  let capacity = 0;
  let hardCapacity = 0;
  let ratioNow = trans.totalRatio(1);

  function drivenOmega(wheels) {
    let w = 0;
    for (let i = 0; i < 4; i++) w += share[i] * wheels[i].omega * kAxle[i];
    return w;
  }
  function fastestDriven(wheels) {
    let w = 0;
    for (let i = 0; i < 4; i++) if (share[i] > 0) w = Math.max(w, Math.abs(wheels[i].omega * kAxle[i]));
    return w;
  }
  function setRadii(wheels) {
    const rRef = wheels[2].radius;
    for (let i = 0; i < 4; i++) {
      radius[i] = wheels[i].radius;
      kAxle[i] = wheels[i].radius / rRef;
    }
  }

  /**
   * Before the wheel solve. input: { throttle, brake, handbrake, powerScale }.
   * wheelIn: [{ front, load, gripMu, inContact }]. wheels: solver wheel objects
   * (omega, radius, slipRatio) whose driveTorqueNm / brakeTorqueNm /
   * inertiaEff / torqueMode this sets.
   */
  function preSolve(input, forwardSpeedMs, wheelIn, wheels, dt) {
    const throttle = clamp01(input.throttle);
    const brake = clamp01(input.brake);
    const handbrake = clamp01(input.handbrake);
    const ps = Number(input.powerScale);
    const powerScale = Number.isFinite(ps) && ps > 0 ? Math.min(3, ps) : 1;
    state.throttle = throttle;
    state.brake = brake;
    state.handbrake = handbrake;
    state.powerScale = powerScale;

    // Reverse logic, unchanged from PH.0–PH.2.
    if (brake > 0 && throttle === 0 && forwardSpeedMs < REVERSE_ENGAGE_SPEED_MS) {
      state.reversing = true;
    } else if (throttle > 0 || brake === 0) {
      state.reversing = state.reversing && forwardSpeedMs < -0.2 && brake > 0;
    }

    // Torque split (handbrake decouples the rear axle; otherwise the active
    // coupling moves torque away from the axle that slips more).
    let grounded = 0;
    for (let i = 0; i < 4; i++) if (wheelIn[i].inContact) grounded += 1;
    if (splitMax > splitMin && grounded > 0) {
      // Predictive part: share the torque in proportion to each axle's
      // traction (load × grip); corrective part: move away from the axle
      // that slips more.
      setRadii(wheels);
      const sgn = Math.sign(trans.totalRatio(trans.state.gear) || 1);
      let fT = 0;
      let rT = 0;
      for (let i = 0; i < 4; i++) {
        const wi = wheelIn[i];
        const t = wi.inContact ? wi.gripMu * Math.max(0, wi.load) : 0;
        if (i < 2) fT += t;
        else rT += t;
      }
      let target = fT + rT > 1 ? fT / (fT + rT) : d.frontTorqueShare;
      const fSlip = Math.max(wheels[0].slipRatio, wheels[1].slipRatio) * sgn;
      const rSlip = Math.max(wheels[2].slipRatio, wheels[3].slipRatio) * sgn;
      if (fSlip > rSlip + 0.05) target -= 0.06;
      else if (rSlip > fSlip + 0.05) target += 0.06;
      target = Math.max(splitMin, Math.min(splitMax, target));
      const stepMax = splitRate * dt;
      frontShare += Math.max(-stepMax, Math.min(stepMax, target - frontShare));
    }
    state.frontShare = frontShare;
    const decouple = handbrake > 0 && d.handbrakeDecouplesRear;
    setRadii(wheels);
    for (let i = 0; i < 4; i++) share[i] = decouple ? (i < 2 ? 0.5 : 0) : i < 2 ? frontShare / 2 : (1 - frontShare) / 2;

    // Gearbox scheduler / sequence.
    ratioNow = trans.totalRatio(trans.state.gear);
    const demand = state.reversing ? brake : throttle;
    // The gearbox controller reads road speed from the slower driven axle, so a
    // spinning axle never triggers an upshift.
    let axleOmega = Infinity;
    for (let a = 0; a < 2; a++) {
      if (share[a * 2] <= 0) continue;
      const wA = 0.5 * (wheels[a * 2].omega * kAxle[a * 2] + wheels[a * 2 + 1].omega * kAxle[a * 2 + 1]);
      if (Math.abs(wA) < Math.abs(axleOmega)) axleOmega = wA;
    }
    if (!Number.isFinite(axleOmega)) axleOmega = drivenOmega(wheels);
    // PH.4: a rear-drive car has no second axle to compare with, so the road
    // speed caps the reference (a spinning axle must not trigger an upshift).
    if (radius[2] > 0 && Math.abs(forwardSpeedMs) > 1) {
      const roadOmega = (Math.abs(forwardSpeedMs) / radius[2]) * 1.15;
      if (Math.abs(axleOmega) > roadOmega) axleOmega = Math.sign(axleOmega) * roadOmega;
    }
    // With the clutch locked and the tyres gripping, the engine speed itself
    // is the shift reference (so a little tyre slip cannot delay an upshift
    // into the limiter).
    let spinNow = 0;
    for (let i = 0; i < 4; i++) if (share[i] > 0 && wheelIn[i].inContact) spinNow = Math.max(spinNow, Math.abs(wheels[i].slipRatio));
    let schedOmega = Math.abs(ratioNow * axleOmega);
    // Look one step ahead (engine speed + last step's rise) so the upshift
    // starts before the step that would reach the limiter.
    if (locked && spinNow < 0.35) schedOmega = Math.max(schedOmega, engine.state.omega + Math.max(0, engine.state.rpm - lastRpm) * RAD_PER_RPM);
    trans.update({
      inputOmegaAbs: schedOmega,
      roadOmegaAbs: Math.abs(ratioNow) * Math.max(Math.abs(forwardSpeedMs / radius[2]), fastestDriven(wheels)),
      throttle: demand,
      reversing: state.reversing,
      airborne: grounded === 0,
      groundedWheels: grounded,
      clutchLocked: locked,
      engineRpm: engine.state.rpm,
      limiterRpm: engine.def.limiterRpm,
    }, dt);
    const ts = trans.state;
    ratioNow = trans.totalRatio(ts.gear);
    const inputOmega = ratioNow * drivenOmega(wheels);

    // Engine demand and torque cuts.
    let demandPlate = demand;
    let shiftCut = 0;
    if (ts.phase === SHIFT_PHASES.ENGAGE && ts.direction > 0) {
      shiftCut = 1 - trans.shiftEngagement(); // torque returns as the clutch closes
    } else if (ts.phase === SHIFT_PHASES.CUT) {
      if (ts.direction > 0) shiftCut = 1; // upshift: spark cut
      else {
        // Downshift: blip toward the new gear's speed.
        const target = Math.abs(trans.totalRatio(ts.targetGear) * drivenOmega(wheels)) * RPM_PER_RAD;
        demandPlate = Math.max(demandPlate, clamp01((target - engine.state.rpm) / 1500));
      }
    }
    // Top-speed governor (game tuning: caps the profile's top speed the way an
    // electronic speed limiter does, by closing the throttle).
    let govCut = 0;
    if (state.reversing) {
      const room = (d.maxReverseSpeedMs + forwardSpeedMs) / GOVERNOR_FADE_MS;
      govCut = 1 - clamp01(room);
    } else if (Number.isFinite(d.topSpeedKmh) && d.topSpeedKmh > 0) {
      const topKmh = powerScale > 1 && Number.isFinite(d.boostTopSpeedKmh) ? d.boostTopSpeedKmh : d.topSpeedKmh;
      govCut = 1 - clamp01((topKmh / 3.6 - forwardSpeedMs) / GOVERNOR_FADE_MS);
    }
    state.limiter = govCut;
    // Traction control, two parts:
    //   torque limit  engine torque capped at what the weaker driven axle can
    //                 put down (axle traction × radius / (share × G × η)),
    //                 with `torqueMargin` head-room so the tyres reach peak slip
    //   slip feedback a further cut while a driven wheel's slip ratio is past
    //                 the target (smoothed attack / release)
    let tcTorqueCut = 0;
    let tcAllowNm = Infinity;
    let tcTractionNm = Infinity;
    // Driven axle slip angle (PH.4): stability control and the cornering
    // reserve of traction control read it.
    let betaSum = 0;
    let betaN = 0;
    for (let i = 0; i < 4; i++) {
      if (share[i] <= 0 || !wheelIn[i].inContact) continue;
      betaSum += wheels[i].slipAngle || 0;
      betaN += 1;
    }
    const drivenBeta = betaN > 0 ? Math.abs(betaSum / betaN) : 0;
    state.drivenSlipAngle = drivenBeta;
    if (tc && tc.enabled !== false && grounded > 0 && demandPlate > 0 && ratioNow !== 0) {
      // Engine torque the driven axles can put down together (the active
      // coupling distributes it; a mismatch shows as slip and moves the split).
      let kMax = 0;
      let tractionNm = 0;
      for (let i = 0; i < 4; i++) {
        if (share[i] <= 0) continue;
        const wi = wheelIn[i];
        // Longitudinal capacity from the solver's last step (μ × load
        // sensitivity × load), or μ × load before the first contact.
        const cap = wheels[i].fMaxLongN > 0 ? wheels[i].fMaxLongN : wi.gripMu * longScale * Math.max(0, wi.load);
        if (wi.inContact) tractionNm += (cap * radius[i]) / kAxle[i];
        const k = wheels[i].slipRatio * Math.sign(ratioNow);
        if (wi.inContact && k > kMax) kMax = k;
      }
      const allowNm = tractionNm / (Math.abs(ratioNow) * eff);
      tcTractionNm = allowNm;
      // Cornering reserve (PH.4, optional): while the driven tyres also carry
      // side force, the torque limit leaves part of their grip for it.
      const margin = tc.torqueMargin - (tc.cornerReserve || 0) * clamp01(drivenBeta / (tc.cornerReserveAngleRad || 0.05));
      tcAllowNm = allowNm * (1 + margin);
      const full = (engine.wotTorque(engine.state.rpm) + engine.motorTorque(engine.state.rpm) * (engine.def.torqueScale ?? 1)) * powerScale * demandPlate;
      if (full > 1e-6) tcTorqueCut = clamp01(1 - (allowNm * (1 + margin)) / full);
      const target = clamp01((kMax - tc.slipTarget) / tc.slipWindow) * tc.maxCut;
      state.tcCut += (target - state.tcCut) * (target > state.tcCut ? tc.attack : tc.release);
    } else {
      state.tcCut *= 1 - (tc ? tc.release : 1);
    }
    state.tcTorqueCut = tcTorqueCut;
    const tcTotal = 1 - (1 - tcTorqueCut) * (1 - state.tcCut);
    // PH.4 stability control (optional): with a rear-drive car at the
    // traction limit the driven tyres have almost no side grip left (friction
    // ellipse), so a small yaw grows into a spin. When the driven axle's slip
    // angle passes the threshold, engine torque is cut to give the tyres their
    // side grip back (what ESC / PSM / CST do on the real cars).
    let escTarget = 0;
    if (esc && grounded > 0 && demandPlate > 0 && Math.abs(forwardSpeedMs) > 4) {
      const beta = drivenBeta;
      escTarget = clamp01((beta - esc.slipAngleRad) / esc.windowRad) * esc.maxCut;
      // Yaw-rate check: the car turning faster than the steering asks for
      // (oversteer) is caught before the slip angle builds.
      if (Number.isFinite(input.yawRate) && esc.yawRateThreshold > 0) {
        const v = Math.abs(forwardSpeedMs);
        const rMax = (gripRef * 9.81) / Math.max(v, 1);
        let rExp = (forwardSpeedMs * (input.steerAngle || 0)) / wheelbase;
        rExp = Math.max(-rMax, Math.min(rMax, rExp));
        const r = input.yawRate;
        const excess = Math.abs(r) > Math.abs(rExp) ? Math.abs(r - rExp) : 0;
        state.yawRateError = excess;
        escTarget = Math.max(escTarget, clamp01((excess - esc.yawRateThreshold) / esc.yawRateWindow) * esc.maxCut);
      }
    }
    state.escCut += (escTarget - state.escCut) * (escTarget > state.escCut ? (esc ? esc.attack : 1) : esc ? esc.release : 1);
    // Launch rpm hold: while the clutch slips in first or reverse, the engine
    // is held near the launch speed instead of running to the limiter.
    // During a launch the slipping clutch sets the drive torque, so traction
    // control acts on the clutch (below) and not on the engine, which would
    // only stop it reaching the launch speed.
    let holdCut = 0;
    const launching = !locked && (ts.gear === 1 || ts.gear === -1) && ts.phase === SHIFT_PHASES.NONE;
    if (launching) holdCut = clamp01((engine.state.rpm - clutchDef.launchRpm) / 800);
    const cut = 1 - (1 - shiftCut) * (1 - govCut) * (1 - (launching ? 0 : tcTotal)) * (1 - holdCut) * (1 - state.escCut);
    engine.setDemand(demandPlate, cut, powerScale);
    // Limiter look-ahead: last step's rise, or in the air (wheels free, engine
    // nearly unloaded) the full-throttle rise of the crank alone.
    let rise = engine.state.rpm - lastRpm;
    if (grounded === 0 && locked) rise = Math.max(rise, (((engine.wotTorque(engine.state.rpm) + engine.motorTorque(engine.state.rpm) * (engine.def.torqueScale ?? 1)) * powerScale * dt) / engine.inertia) * RPM_PER_RAD);
    engine.updateControls(dt, rise);
    lastRpm = engine.state.rpm;

    // Clutch capacity: shift sequence × launch controller.
    const eRpm = engine.state.rpm;
    const inRpm = inputOmega * RPM_PER_RAD; // signed: + = turning the way the gear drives
    // Engine-speed term: the clutch closes as the engine revs up. Road-speed
    // term: once the gearbox input turns fast enough it closes fully; the
    // harder the throttle, the later (a full-throttle launch slips the clutch
    // until the input nears the launch speed, instead of lugging the engine).
    const inFull = engine.def.idleRpm + 300 + (clutchDef.launchRpm * 0.85 - engine.def.idleRpm - 300) * clamp01(demand);
    const launch = Math.max(
      smoothstep(clutchDef.engageStartRpm, clutchDef.launchRpm, eRpm),
      smoothstep(engine.def.idleRpm - 200, inFull, inRpm)
    );
    const engagement = ts.gear === 0 ? 0 : Math.min(trans.shiftEngagement(), launch);
    capacity = engagement * clutchDef.maxTorqueNm;
    hardCapacity = capacity; // what the clutch itself can hold (lock decision)
    // Launch control: while the clutch slips, traction control limits what
    // it passes (otherwise a slipping clutch would bypass the torque limit).
    // A slipping clutch has no engine inertia behind the wheels, so the limit
    // is the traction itself (small margin) reduced by the slip feedback.
    // (PH.4: just after a gear change, with the engine faster than the
    // gearbox, the cap never drops below 1.25 × the engine's own
    // torque, so after an upshift the clutch can always pull the engine down
    // to the new gear's speed; a cap below the engine's torque left a
    // rear-drive car slipping at the limiter. Traction control acts on the
    // engine torque then, as it does with the clutch locked.)
    if (!locked && Number.isFinite(tcAllowNm)) {
      let launchCap = tcTractionNm * (tc.launchFraction ?? 0.97) * (1 - 0.5 * state.tcCut);
      if (!launching && ts.timeInGear < 1.0 && engine.state.omega > inputOmega + 300 * RAD_PER_RPM) launchCap = Math.max(launchCap, 1.25 * Math.abs(engine.torqueAt(eRpm)));
      if (capacity > launchCap) capacity = launchCap;
    }
    state.clutchCapacityNm = capacity;
    state.clutchEngagement = engagement;
    state.clutchCapacityNm = capacity;

    // Clutch torque.
    const te = engine.torqueAt(eRpm);
    const overspeed = Math.abs(inputOmega) > limitOmega + overspeedTol;
    if (locked && (Math.abs(te) > hardCapacity || inputOmega < idleOmega * 0.95 || overspeed || ts.gear === 0)) {
      locked = false;
      state.unlocks += 1;
      if (overspeed) state.overspeedUnlocks += 1;
    }
    if (locked) {
      clutchTorque = te;
    } else {
      const diff = engine.state.omega - inputOmega;
      if (Math.abs(diff) > lockTol) clutchTorque = Math.sign(diff) * capacity;
      else clutchTorque = Math.max(-capacity, Math.min(capacity, te));
    }
    if (ts.gear === 0) clutchTorque = 0;

    // Wheel torques, inertias, brakes.
    const reflected = locked ? engine.inertia * ratioNow * ratioNow : 0;
    let totalDrive = 0;
    let totalBrake = 0;
    let absActive = false;
    // A slipping clutch cannot drive the wheels past the engine's speed (or
    // drag them below it): the wheel solver stops a driven wheel at the
    // engine speed / G, where a real clutch would lock.
    const engineWheelOmega = ratioNow !== 0 ? engine.state.omega / ratioNow : 0;
    // PH.4 rev limiter at the wheels: with the clutch locked, a driven wheel
    // cannot be spun past the speed that puts the engine at the limiter (the
    // fuel cut would stop the drive there).
    const limiterWheelOmega = ratioNow !== 0 ? limitOmega / ratioNow : 0;
    for (let i = 0; i < 4; i++) axleTq[i] = clutchTorque * ratioNow * eff * share[i] * kAxle[i];
    // PH.4 limited-slip differential (optional, per driven axle): a
    // clutch-type LSD moves torque from the faster wheel to the slower one,
    // up to `preloadNm + lockFraction × |axle torque|` (drive) or
    // `coastFraction` (overrun). The transfer conserves the axle's torque and
    // never more than halves the speed difference in one step.
    state.lsdTransferNm[0] = 0;
    state.lsdTransferNm[1] = 0;
    if (lsd) {
      for (let a = 0; a < 2; a++) {
        const l = a * 2;
        const r = l + 1;
        if (share[l] <= 0 || share[r] <= 0) continue;
        const tAxle = axleTq[l] + axleTq[r];
        const dOm = wheels[l].omega - wheels[r].omega;
        const frac = tAxle * Math.sign(ratioNow || 1) >= 0 ? lsd.lockFraction : lsd.coastFraction ?? lsd.lockFraction;
        const cap = (lsd.preloadNm || 0) + frac * Math.abs(tAxle);
        const iMin = Math.min(wheels[l].inertiaEff || wheelInertia[l], wheels[r].inertiaEff || wheelInertia[r]);
        const want = (0.25 * dOm * iMin) / dt; // each wheel moves by a quarter: the gap halves
        const xfer = Math.max(-cap, Math.min(cap, want));
        axleTq[l] -= xfer;
        axleTq[r] += xfer;
        state.lsdTransferNm[a] = xfer;
      }
    }
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const wi = wheelIn[i];
      const tq = axleTq[i];
      if (share[i] > 0 && clutchTorque !== 0 && ratioNow !== 0) {
        if (!locked) w.omegaLimit = engineWheelOmega / kAxle[i];
        else w.omegaLimit = tq * ratioNow > 0 ? limiterWheelOmega / kAxle[i] : null;
      } else {
        w.omegaLimit = null;
      }
      w.omegaLimitDir = Math.sign(tq);
      w.torqueMode = true;
      w.driveTorqueNm = tq;
      w.inertiaEff = wheelInertia[i] + reflected * share[i] * kAxle[i] * kAxle[i];
      state.wheelTorqueNm[i] = tq;
      totalDrive += tq / radius[i];
      // Brakes (the driver's brake is the reverse throttle while reversing).
      const tractionN = wi.inContact ? wi.gripMu * longScale * Math.max(0, wi.load) : 0;
      let brakeN = state.reversing ? 0 : brake * d.maxBrakeForceN * ((wi.front ? d.brakeFrontShare : 1 - d.brakeFrontShare) / 2);
      if (wi.inContact && brakeN > tractionN) brakeN = tractionN;
      // ABS: release a wheel that starts to lock (slip ratio beyond the target).
      if (absDef && absDef.enabled !== false) {
        if (wi.inContact && brakeN > 0 && w.slipRatio < -absDef.slipTarget) absFactor[i] = Math.max(absDef.minFactor, absFactor[i] - absDef.release);
        else absFactor[i] = Math.min(1, absFactor[i] + absDef.recover);
        if (absFactor[i] < 0.999 && brakeN > 0) absActive = true;
        brakeN *= absFactor[i];
      }
      if (!wi.front && handbrake > 0) brakeN += handbrake * Math.max(tractionN, 1500); // handbrake locks the rears (no ABS)
      w.brakeTorqueNm = brakeN * radius[i];
      totalBrake += brakeN;
    }
    state.totalDriveN = totalDrive;
    state.totalBrakeN = totalBrake;
    state.absActive = absActive;
  }

  /** After the wheel solve: engine speed from the clutch state. */
  function postSolve(wheels, dt) {
    const ts = trans.state;
    const inputOmega = ratioNow * drivenOmega(wheels);
    if (locked && Math.abs(inputOmega) > limitOmega + overspeedTol) {
      // PH.4: the wheels were driven past the limiter speed by the road
      // (a landing, a wheel spun up by a kerb or a collision), not by the
      // engine: the clutch slips instead of dragging the engine over the
      // limit, and the slipping clutch then brakes those wheels back down.
      locked = false;
      state.unlocks += 1;
      state.overspeedUnlocks += 1;
      engine.setOmega(limitOmega);
    } else if (locked) {
      engine.setOmega(inputOmega);
    } else if (ts.gear === 0 || capacity <= 0) {
      for (let k = 0; k < ENGINE_SUBSTEPS; k++) engine.integrate(0, dt / ENGINE_SUBSTEPS);
    } else {
      // The clutch torque only ever pulls the engine TOWARD the gearbox
      // speed: it cannot carry it past (clamped each sub-step, which counts as
      // the speeds meeting).
      const w0 = engine.state.omega;
      const pullUp = clutchTorque < 0; // engine slower than the gearbox: dragged up
      // Never dragged past the limiter either (an over-speed gearbox slips the clutch).
      const bound = pullUp ? Math.min(Math.max(inputOmega, w0), Math.max(w0, limitOmega)) : Math.min(inputOmega, w0);
      let crossed = false;
      for (let k = 0; k < ENGINE_SUBSTEPS; k++) {
        engine.integrate(clutchTorque, dt / ENGINE_SUBSTEPS);
        const w = engine.state.omega;
        if ((pullUp && w >= bound) || (!pullUp && w <= bound)) {
          // Only a clutch-driven crossing clamps; an engine revving on its own
          // throttle above a pulling-down clutch is left to the limiter.
          if (pullUp || clutchTorque > 0) engine.setOmega(bound);
          crossed = true;
          break;
        }
        if (Math.abs(w - inputOmega) <= lockTol) {
          crossed = true;
          break;
        }
      }
      if (crossed) {
        const te = engine.torqueAt(engine.state.rpm);
        // No lock onto spinning wheels: the speeds only "meet" because the
        // wheels ran up to the engine, not because the car got there.
        let spin = 0;
        for (let i = 0; i < 4; i++) if (share[i] > 0 && wheels[i].inContact) spin = Math.max(spin, Math.abs(wheels[i].slipRatio));
        if (Math.abs(te) <= hardCapacity && inputOmega >= idleOmega * 1.1 && inputOmega <= limitOmega && spin < 0.3) {
          engine.setOmega(inputOmega);
          locked = true;
          state.locks += 1;
        } else {
          // Cannot lock (gearbox input below idle or torque above capacity):
          // the speeds meet and the clutch keeps slipping; the engine is not
          // pulled below its idle band.
          engine.setOmega(Math.min(Math.max(inputOmega, Math.min(engine.state.omega, idleOmega * 0.9)), Math.max(engine.state.omega, limitOmega)));
        }
      }
    }
    // Last guard: whatever the path above, the engine never reads above the
    // limiter (counted, so tests and benchmarks show if it is ever needed).
    if (engine.state.omega > limitOmega) {
      engine.setOmega(limitOmega);
      state.limiterClamps += 1;
    }
    engine.report();
    const es = engine.state;
    state.gear = ts.gear;
    state.targetGear = ts.targetGear;
    state.shiftPhase = ts.phase;
    state.shiftDirection = ts.direction;
    state.shiftProgress = trans.shiftProgress();
    state.shifts = ts.shifts;
    state.clutchLocked = locked;
    state.clutchTorqueNm = clutchTorque;
    state.inputRpm = inputOmega * RPM_PER_RAD;
    state.clutchSlipRpm = locked ? 0 : (es.omega - inputOmega) * RPM_PER_RAD;
    state.rpm = es.rpm;
    state.engineTorqueNm = es.torqueNm;
    state.enginePowerW = es.powerW;
    state.engineLoad = es.load;
    state.plate = es.plate;
    state.revLimiter = es.fuelCut || es.limiterScale < 0.999;
    state.engineBraking = es.overrun && clutchTorque < 0 && ts.gear !== 0 && state.throttle === 0;
    if (es.rpm > state.maxRpm) state.maxRpm = es.rpm;
  }

  /**
   * The chassis was placed or launched by game code (teleport, scenario
   * launch, network state): pick the gear that suits the new rolling speed
   * and lock the clutch to it, as a car already driving at that speed would
   * be. Call after the wheels' spin has been matched to the ground.
   */
  function syncToRolling(wheels) {
    setRadii(wheels);
    for (let i = 0; i < 4; i++) share[i] = baseShare[i];
    const wDrv = drivenOmega(wheels);
    const cap = 0.85 * trans.def.shift.upshiftRpmFull;
    let g = 1;
    if (wDrv > 0) {
      for (let k = 1; k <= trans.gearCount; k++) {
        g = k;
        if (Math.abs(trans.totalRatio(k) * wDrv) * RPM_PER_RAD <= cap) break;
      }
    }
    const ts = trans.state;
    ts.gear = g;
    ts.targetGear = g;
    ts.phase = SHIFT_PHASES.NONE;
    ts.phaseTime = 0;
    ts.direction = 0;
    ts.timeInGear = 0;
    ratioNow = trans.totalRatio(g);
    const input = ratioNow * wDrv;
    locked = input >= idleOmega;
    engine.setOmega(Math.max(idleOmega, input));
    engine.report();
    lastRpm = engine.state.rpm;
    state.gear = g;
    state.clutchLocked = locked;
    state.rpm = engine.state.rpm;
    state.reversing = false;
    state.tcCut = 0;
    state.escCut = 0;
    absFactor.fill(1);
  }

  function reset() {
    engine.reset();
    trans.reset();
    locked = false;
    lastRpm = engine.state.rpm;
    clutchTorque = 0;
    capacity = 0;
    absFactor.fill(1);
    state.reversing = false;
    state.throttle = 0;
    state.brake = 0;
    state.handbrake = 0;
    state.powerScale = 1;
    state.totalDriveN = 0;
    state.totalBrakeN = 0;
    state.limiter = 0;
    state.tcCut = 0;
    state.tcTorqueCut = 0;
    state.escCut = 0;
    frontShare = d.frontTorqueShare;
    state.gear = 1;
    state.targetGear = 1;
    state.shiftPhase = SHIFT_PHASES.NONE;
    state.shiftProgress = 0;
    state.clutchLocked = false;
    state.clutchEngagement = 0;
    state.clutchTorqueNm = 0;
    state.rpm = engine.state.rpm;
    state.engineBraking = false;
    state.revLimiter = false;
    state.wheelTorqueNm.fill(0);
  }

  return {
    model: POWERTRAIN_MODELS.PH3,
    features: POWERTRAIN_FEATURES,
    engine,
    transmission: trans,
    state,
    preSolve,
    postSolve,
    reset,
    syncToRolling,
    requestShift: (dir) => trans.requestShift(dir),
    setTransmissionMode: (m) => trans.setMode(m),
  };
}
