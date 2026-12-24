/**
 * NVDE PH.1 experimental scoring and saved results.
 *
 * Ruleset 'nvde-ph1-experimental' (never leaderboard-eligible):
 *   - 1 point per metre actually travelled (integral of |v| dt);
 *   - air-time bonus 1,400 points per second for a jump longer than 0.35 s,
 *     measured from the physics (all four wheels and the chassis off the
 *     ground), paid on landing;
 *   - pickups keep their legacy points (boost pad 600, N2O 350, barrel 300,
 *     smash barrier 200);
 *   - drift points: 2 per metre travelled while the rear tyres' measured
 *     slip angle exceeds 0.15 rad, banked when the slide ends (>= 60).
 * Results are saved under NVDE-only localStorage keys and never touch the
 * legacy best score.
 */
import { storageKeys, nvdeStorageKeys, isNvdeCar, PHYSICS_MODES, RULESETS, PH2_PHYSICS_VERSION, PH3_PHYSICS_VERSION, PH4_PHYSICS_VERSION } from '../game/physicsMode.js';

export const NVDE_SCORE = Object.freeze({
  perMetre: 1,
  airBonusPerSec: 1400,
  airMinSec: 0.35,
  pickup: Object.freeze({ boost: 600, nitro: 350, barrel: 300, smashBarrier: 200 }),
  driftSlipRad: 0.15,
  driftPerMetre: 2,
  driftBankMin: 60,
});

export function createNvdeScore() {
  const s = { distancePts: 0, bonusPts: 0, driftPts: 0, drifting: false, lastDistanceM: 0 };
  return {
    reset() {
      s.distancePts = 0;
      s.bonusPts = 0;
      s.driftPts = 0;
      s.drifting = false;
      s.lastDistanceM = 0;
    },
    /** Called each step with the sim state and telemetry; returns banked drift points (0 if none). */
    step(state, tel) {
      const dM = state.distanceM - s.lastDistanceM;
      s.lastDistanceM = state.distanceM;
      s.distancePts += dM * NVDE_SCORE.perMetre;
      const rearSlip = tel.wheelInContact[2] && tel.wheelInContact[3]
        ? (Math.abs(tel.wheelSlipAngle[2]) + Math.abs(tel.wheelSlipAngle[3])) / 2
        : 0;
      const sliding = !state.airborne && Math.abs(state.speedMs) > 12 && rearSlip > NVDE_SCORE.driftSlipRad;
      let banked = 0;
      if (sliding) {
        s.drifting = true;
        s.driftPts += dM * NVDE_SCORE.driftPerMetre;
      } else if (s.drifting) {
        s.drifting = false;
        if (s.driftPts >= NVDE_SCORE.driftBankMin) {
          banked = Math.floor(s.driftPts);
          s.bonusPts += banked;
        }
        s.driftPts = 0;
      }
      return banked;
    },
    landing(airTimeSec) {
      if (!(airTimeSec > NVDE_SCORE.airMinSec)) return 0;
      const pts = Math.floor(airTimeSec * NVDE_SCORE.airBonusPerSec);
      s.bonusPts += pts;
      return pts;
    },
    pickup(kind) {
      const pts = NVDE_SCORE.pickup[kind] || 0;
      s.bonusPts += pts;
      return pts;
    },
    get total() {
      return s.distancePts + s.bonusPts;
    },
    get driftPts() {
      return s.driftPts;
    },
    get drifting() {
      return s.drifting;
    },
  };
}

const KEYS = storageKeys(PHYSICS_MODES.NVDE);

export function readNvdeBest(storage = globalThis.localStorage, handling = null, drivetrain = 'ph2', car = null) {
  const keys = handling ? nvdeStorageKeys(handling, drivetrain, car) : KEYS;
  try {
    return Number(storage?.getItem(keys.bestScore)) || 0;
  } catch {
    return 0;
  }
}

/**
 * Save one experimental result (technical, non-personal). Keeps the last 20.
 * Returns the stored record.
 */
export function saveNvdeResult(result, storage = globalThis.localStorage, handling = null, drivetrain = 'ph2', car = null) {
  // PH.2: with a handling profile, results go to that profile's own keys and
  // record the PH.2 physics version, so profiles are never compared.
  // PH.4: with a car as well (PH.3 drivetrain), keys and version are PH.4's.
  const perCar = !!(handling && car && drivetrain === 'ph3' && isNvdeCar(car));
  const keys = handling ? nvdeStorageKeys(handling, drivetrain, car) : KEYS;
  const record = {
    rulesetId: RULESETS.nvde.id,
    physicsVersion: handling ? (perCar ? PH4_PHYSICS_VERSION : drivetrain === 'ph3' ? PH3_PHYSICS_VERSION : PH2_PHYSICS_VERSION) : RULESETS.nvde.physicsVersion,
    ...(handling ? { drivetrain: drivetrain === 'ph3' ? 'ph3' : 'ph2' } : {}),
    ...(handling ? { handling } : {}),
    finishedAt: new Date().toISOString(),
    ...result,
  };
  try {
    const list = JSON.parse(storage?.getItem(keys.results) || '[]');
    const arr = Array.isArray(list) ? list : [];
    arr.push(record);
    while (arr.length > 20) arr.shift();
    storage?.setItem(keys.results, JSON.stringify(arr));
    if ((Number(result.score) || 0) > readNvdeBest(storage, handling, drivetrain, car)) storage?.setItem(keys.bestScore, String(Math.floor(result.score)));
  } catch {
    /* storage unavailable: results are not essential */
  }
  return record;
}

export function readNvdeResults(storage = globalThis.localStorage, handling = null, drivetrain = 'ph2', car = null) {
  const keys = handling ? nvdeStorageKeys(handling, drivetrain, car) : KEYS;
  try {
    const list = JSON.parse(storage?.getItem(keys.results) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
