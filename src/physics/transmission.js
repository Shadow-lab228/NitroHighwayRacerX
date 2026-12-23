/**
 * NVDE PH.3 transmission: gear set, final drive, automatic shift scheduler
 * and the shift sequence. Pure and DOM-free.
 *
 * Gear index: -1 reverse, 0 neutral, 1..n forward.
 *
 * Total ratio G(g) = ratio[g] × finalDrive (negative for reverse), so the
 * gearbox input (clutch side) turns at G × driven-wheel speed.
 *
 * Shift sequence (automated single clutch, like the Aventador's ISR):
 *   cut     clutch opens over `cutSec`; on upshifts the engine's spark is cut,
 *           on downshifts the engine blips toward the new gear's speed
 *   swap    the gear changes at the end of `cut` (no drive while open)
 *   engage  clutch closes over `engageSec`; the clutch slips until the
 *           engine reaches the new gear's speed (energy goes into the clutch)
 * Drive torque is interrupted for the whole sequence because the clutch
 * transmits nothing while open.
 *
 * Automatic scheduler (the TCU), evaluated from the gearbox-input speed
 * measured at the wheels, never from road speed directly:
 *   upshift    input rpm ≥ upRpm(throttle)
 *   downshift  input rpm ≤ downRpm(throttle), and only if the lower gear's
 *              rpm stays below upRpm(throttle) − hysteresisRpm (prevents
 *              hunting between two gears)
 *   kickdown   throttle pressed past `kickdownThrottle` within
 *              `kickdownWindowSec`: drop to the lowest gear whose rpm is at
 *              most `kickdownTargetRpm`
 *   hold       no new shift within `minTimeInGearSec` of the last one, no
 *              shift while airborne (wheels spinning free say nothing about
 *              road speed)
 * Manual mode accepts requestShift(±1) and only refuses shifts that would
 * over-rev the engine; the architecture is ready for paddle / key controls.
 */
import { RPM_PER_RAD } from './engine.js';

export const SHIFT_PHASES = Object.freeze({ NONE: 'none', CUT: 'cut', ENGAGE: 'engage' });
export const TRANSMISSION_MODES = Object.freeze({ AUTO: 'auto', MANUAL: 'manual' });

export function checkTransmissionSpec(t) {
  if (!Array.isArray(t.ratios) || t.ratios.length < 1) throw new Error('transmission: ratios required');
  for (let i = 0; i < t.ratios.length; i++) {
    if (!(t.ratios[i] > 0)) throw new Error('transmission: ratios must be positive');
    if (i > 0 && !(t.ratios[i] < t.ratios[i - 1])) throw new Error('transmission: ratios must decrease');
  }
  if (!(t.finalDrive > 0)) throw new Error('transmission: finalDrive must be positive');
  if (!(t.reverseRatio > 0)) throw new Error('transmission: reverseRatio must be positive');
  return t;
}

function lerp(a, b, k) {
  return a + (b - a) * k;
}

export function createTransmission(def) {
  const t = checkTransmissionSpec(def);
  const s = t.shift;
  const n = t.ratios.length;
  const state = {
    mode: t.mode === TRANSMISSION_MODES.MANUAL ? TRANSMISSION_MODES.MANUAL : TRANSMISSION_MODES.AUTO,
    gear: 1,
    targetGear: 1,
    phase: SHIFT_PHASES.NONE,
    phaseTime: 0,
    direction: 0, // +1 upshift, -1 downshift during a sequence
    timeInGear: 10,
    shifts: 0,
    upshifts: 0,
    downshifts: 0,
    kickdowns: 0,
    lastThrottle: 0,
    throttleRiseTime: 99, // time since the throttle crossed the kickdown level
    pendingManual: 0,
    refusedManual: 0,
  };

  /** Total ratio for a gear (gearbox input / wheel). */
  function totalRatio(g) {
    if (g === 0) return 0;
    if (g < 0) return -t.reverseRatio * t.finalDrive;
    return t.ratios[Math.min(n, g) - 1] * t.finalDrive;
  }

  function upRpm(throttle) {
    return lerp(s.upshiftRpmLight, s.upshiftRpmFull, Math.min(1, Math.max(0, throttle)));
  }
  function downRpm(throttle) {
    return lerp(s.downshiftRpmLight, s.downshiftRpmFull, Math.min(1, Math.max(0, throttle)));
  }

  function beginShift(target) {
    if (target === state.gear) return false;
    state.targetGear = target;
    state.direction = Math.sign(target - state.gear) || 0;
    state.phase = SHIFT_PHASES.CUT;
    state.phaseTime = 0;
    return true;
  }

  /** Clutch engagement allowed by the shift sequence (1 = not shifting). */
  function shiftEngagement() {
    if (state.phase === SHIFT_PHASES.CUT) return Math.max(0, 1 - state.phaseTime / s.cutSec);
    if (state.phase === SHIFT_PHASES.ENGAGE) return Math.min(1, state.phaseTime / s.engageSec);
    return 1;
  }

  /** Fraction of the shift sequence completed (0..1, 0 when not shifting). */
  function shiftProgress() {
    if (state.phase === SHIFT_PHASES.NONE) return 0;
    const total = s.cutSec + s.engageSec;
    return Math.min(1, (state.phase === SHIFT_PHASES.CUT ? state.phaseTime : s.cutSec + state.phaseTime) / total);
  }

  /**
   * One step of the shift state machine and scheduler.
   * ctx: { inputOmegaAbs (rad/s, gearbox input speed from the wheels at the
   * current gear), throttle 0..1, reversing, airborne, engineRpm, limiterRpm }
   */
  function update(ctx, dt) {
    state.timeInGear += dt;
    // Kickdown detection: time since the pedal crossed the kickdown level.
    if (ctx.throttle >= s.kickdownThrottle && state.lastThrottle < s.kickdownThrottle) state.throttleRiseTime = 0;
    else state.throttleRiseTime += dt;
    state.lastThrottle = ctx.throttle;

    // Running shift sequence.
    if (state.phase !== SHIFT_PHASES.NONE) {
      state.phaseTime += dt;
      if (state.phase === SHIFT_PHASES.CUT && state.phaseTime >= s.cutSec) {
        state.gear = state.targetGear;
        state.phase = SHIFT_PHASES.ENGAGE;
        state.phaseTime = 0;
        state.timeInGear = 0;
        state.shifts += 1;
        if (state.direction > 0) state.upshifts += 1;
        else state.downshifts += 1;
      } else if (state.phase === SHIFT_PHASES.ENGAGE && state.phaseTime >= s.engageSec) {
        state.phase = SHIFT_PHASES.NONE;
        state.phaseTime = 0;
        state.direction = 0;
      }
      return;
    }

    // Direction changes are immediate (car at a standstill; no sequence).
    if (ctx.reversing && state.gear !== -1) {
      state.gear = -1;
      state.targetGear = -1;
      state.timeInGear = 0;
      return;
    }
    if (!ctx.reversing && state.gear === -1) {
      state.gear = 1;
      state.targetGear = 1;
      state.timeInGear = 0;
      return;
    }
    if (state.gear <= 0) return;

    const g = state.gear;
    const rpmIn = ctx.inputOmegaAbs * RPM_PER_RAD;
    const ratioNow = totalRatio(g);
    const rpmInGear = (gear) => (rpmIn * totalRatio(gear)) / ratioNow;
    // Downshifts are judged on the higher of the wheel-based and the
    // road-speed-based input speed, so locked or sliding wheels never make
    // the controller pick a gear that would over-rev once they grip again.
    const rpmDown = Math.max(rpmIn, (ctx.roadOmegaAbs ?? 0) * RPM_PER_RAD);
    const rpmDownInGear = (gear) => (rpmDown * totalRatio(gear)) / ratioNow;
    const safeRpm = ctx.limiterRpm - (s.downshiftMarginRpm ?? 300);

    if (state.mode === TRANSMISSION_MODES.MANUAL) {
      const req = state.pendingManual;
      state.pendingManual = 0;
      if (!req) return;
      const target = Math.max(1, Math.min(n, g + req));
      if (target === g) return;
      if (target < g && rpmInGear(target) > ctx.limiterRpm) {
        state.refusedManual += 1; // would over-rev the engine
        return;
      }
      beginShift(target);
      return;
    }

    // Landing recovery: wheels that just touched down are still spinning from the
    // air, so hold automatic shifts briefly until they settle onto the road.
    state.groundTime = ctx.airborne || (ctx.groundedWheels ?? 4) <= 1 ? 0 : (state.groundTime ?? 10) + dt;
    if (ctx.airborne || state.groundTime < (s.landingHoldSec ?? 0.3) || state.timeInGear < s.minTimeInGearSec) return;
    const thr = ctx.throttle;
    const up = upRpm(thr);
    // Kickdown: a fresh full-throttle press drops as many gears as fit.
    if (state.throttleRiseTime <= s.kickdownWindowSec && g > 1) {
      let target = g;
      for (let k = g - 1; k >= 1; k--) {
        if (rpmDownInGear(k) <= Math.min(s.kickdownTargetRpm, safeRpm)) target = k;
        else break;
      }
      if (target < g) {
        state.kickdowns += 1;
        state.throttleRiseTime = 99;
        beginShift(target);
        return;
      }
    }
    // Upshift only with the clutch locked (not while a launch is still slipping).
    if (g < n && rpmIn >= up && ctx.clutchLocked !== false) {
      beginShift(g + 1);
      return;
    }
    if (g > 1 && rpmDown <= downRpm(thr) && rpmDownInGear(g - 1) < Math.min(up - s.hysteresisRpm, safeRpm)) {
      beginShift(g - 1);
    }
  }

  function requestShift(dir) {
    if (state.mode !== TRANSMISSION_MODES.MANUAL) return false;
    state.pendingManual = Math.sign(dir) || 0;
    return true;
  }

  function setMode(mode) {
    state.mode = mode === TRANSMISSION_MODES.MANUAL ? TRANSMISSION_MODES.MANUAL : TRANSMISSION_MODES.AUTO;
  }

  function reset() {
    state.gear = 1;
    state.targetGear = 1;
    state.phase = SHIFT_PHASES.NONE;
    state.phaseTime = 0;
    state.direction = 0;
    state.timeInGear = 10;
    state.lastThrottle = 0;
    state.throttleRiseTime = 99;
    state.pendingManual = 0;
    state.groundTime = 10;
  }

  return {
    def: t,
    gearCount: n,
    state,
    totalRatio,
    upRpm,
    downRpm,
    shiftEngagement,
    shiftProgress,
    update,
    requestShift,
    setMode,
    reset,
  };
}
