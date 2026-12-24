/**
 * Physics-mode selection and competitive-rules separation (PH.1).
 *
 * Two isolated modes:
 *   legacy - the existing game simulation, unchanged. The default, and the
 *            only mode production players get.
 *   nvde   - the NVDE (Rapier) rigid-body car on the real highway. Opt-in
 *            for development with ?physics=nvde. Never default until the
 *            founder authorises a migration.
 *
 * This module is tiny and dependency-free on purpose: the default game
 * imports it, and it must not pull in any physics code (Rapier and the
 * NVDE modules are loaded with a dynamic import only in nvde mode).
 */
export const PHYSICS_MODES = Object.freeze({ LEGACY: 'legacy', NVDE: 'nvde' });
export const DEFAULT_PHYSICS_MODE = PHYSICS_MODES.LEGACY;

/** Scoring / physics rule sets. Results are only comparable within one id. */
export const RULESETS = Object.freeze({
  legacy: Object.freeze({
    id: 'legacy-v1',
    physicsVersion: 'legacy',
    leaderboardEligible: true,
    label: 'Legacy',
  }),
  nvde: Object.freeze({
    id: 'nvde-ph1-experimental',
    physicsVersion: 'nvde-0.2.0-ph1',
    leaderboardEligible: false,
    label: 'NVDE Experimental (PH.1)',
  }),
});

/** Default NVDE car (PH.1–PH.3 were Aventador-only). */
export const NVDE_CAR_ID = 'nitro-xgt';
/**
 * PH.4: every car in the roster has an NVDE physics configuration
 * (src/physics/handlingProfiles.js HANDLING_PROFILES_BY_CAR; a test keeps the
 * two lists equal). Kept here as plain data so the default game never imports
 * physics code.
 */
export const NVDE_CAR_IDS = Object.freeze(['nitro-xgt', 'apex-rs', 'viper-gtr', 'solaris-v10', 'hyperion-450']);
export function isNvdeCar(id) {
  return NVDE_CAR_IDS.includes(id);
}

/** Resolve the mode from a query string. Anything unknown → legacy. */
export function resolvePhysicsMode(search = '') {
  let value = null;
  try {
    value = new URLSearchParams(search).get('physics');
  } catch {
    value = null;
  }
  const v = String(value || '').trim().toLowerCase();
  return v === PHYSICS_MODES.NVDE ? PHYSICS_MODES.NVDE : DEFAULT_PHYSICS_MODE;
}

/** True when the URL explicitly asks for a mode (founder comparison). */
export function isExplicitModeRequest(search = '') {
  try {
    return new URLSearchParams(search).has('physics');
  } catch {
    return false;
  }
}

export function rulesetFor(mode) {
  return mode === PHYSICS_MODES.NVDE ? RULESETS.nvde : RULESETS.legacy;
}

/**
 * The single gate any global-leaderboard submission must pass. NVDE runs
 * are experimental and must never reach Omkumar's leaderboard.
 */
export function isLeaderboardEligible(mode) {
  return rulesetFor(mode).leaderboardEligible === true;
}

/** localStorage keys: NVDE never reads or writes the legacy best score. */
export function storageKeys(mode) {
  return mode === PHYSICS_MODES.NVDE
    ? { bestScore: 'nhrx_nvde_ph1_best', results: 'nhrx_nvde_ph1_results' }
    : { bestScore: 'highScore', results: null };
}

/**
 * URL for the same page in the other mode, keeping the comparison
 * settings (car, weather, quality) so both runs are like for like.
 */
export function buildModeSwitchUrl(href, targetMode, { car = null, weather = null, quality = null } = {}) {
  const url = new URL(href);
  url.searchParams.set('physics', targetMode === PHYSICS_MODES.NVDE ? PHYSICS_MODES.NVDE : PHYSICS_MODES.LEGACY);
  if (car) url.searchParams.set('car', car);
  if (weather != null && Number.isFinite(Number(weather))) url.searchParams.set('weather', String(Number(weather)));
  if (quality) url.searchParams.set('quality', String(quality));
  return url.toString();
}

/** Comparison settings carried in the URL (only honoured with an explicit ?physics=). */
export function readComparisonParams(search = '') {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    return { car: null, weather: null, quality: null };
  }
  const w = p.get('weather');
  const weather = w != null && /^\d+$/.test(w) ? Number(w) : null;
  const car = p.get('car');
  const quality = p.get('quality');
  return {
    car: car && /^[a-z0-9-]{1,40}$/i.test(car) ? car : null,
    weather,
    quality: quality && /^[A-Z_0-9]{2,12}$/i.test(quality) ? quality.toUpperCase() : null,
  };
}

// ---- PH.2 handling profiles (NVDE only; dependency-free URL handling) ------

/** NVDE handling profiles for founder A/B/C testing (see src/physics/handlingProfiles.js). */
export const HANDLING_IDS = Object.freeze(['authentic', 'sport', 'nitrox']);
export const HANDLING_LABELS = Object.freeze({ authentic: 'Authentic', sport: 'Sport', nitrox: 'NitroX' });
/** Default NVDE profile, chosen by the founder on 22 Dec 2026 (PH.2 commission §4). */
export const DEFAULT_HANDLING = 'nitrox';
export const STEERING_MODES = Object.freeze(['direct', 'assisted']);
const HANDLING_STEERING_DEFAULT = Object.freeze({ authentic: 'direct', sport: 'assisted', nitrox: 'assisted' });
export const PH2_PHYSICS_VERSION = 'nvde-0.3.0-ph2';
// PH.3: simulated engine, automatic gearbox and wheel spin change lap times, so
// PH.3 results get their own version and storage keys (PH.2 ones stay untouched).
export const PH3_PHYSICS_VERSION = 'nvde-0.4.0-ph3';
// PH.4: rev limiter that holds, stability control and all five cars. Results
// are kept per car and profile under their own keys and version.
export const PH4_PHYSICS_VERSION = 'nvde-0.5.0-ph4';
export const DRIVETRAIN_IDS = Object.freeze(['ph3', 'ph2']);
export const ENGINE_AUDIO_IDS = Object.freeze(['recorded', 'legacy']);

/**
 * Read &handling= and &steering= (NVDE only). Invalid values fall back to the
 * defaults and are listed in `invalid` so the panel can say so.
 */
export function resolveHandlingParams(search = '') {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    p = new URLSearchParams('');
  }
  const invalid = [];
  const clean = (v) => String(v ?? '').trim().toLowerCase();
  const rawH = p.get('handling');
  let id = DEFAULT_HANDLING;
  if (rawH != null) {
    if (HANDLING_IDS.includes(clean(rawH))) id = clean(rawH);
    else invalid.push({ param: 'handling', value: String(rawH).slice(0, 40) });
  }
  const rawS = p.get('steering');
  let steering = HANDLING_STEERING_DEFAULT[id];
  if (rawS != null) {
    if (STEERING_MODES.includes(clean(rawS))) steering = clean(rawS);
    else invalid.push({ param: 'steering', value: String(rawS).slice(0, 40) });
  }
  // PH.3 comparison switches (development): &drivetrain=ph2 runs the PH.2 force
  // drivetrain on the same chassis; &engineAudio=legacy|recorded overrides the
  // saved engine-sound choice for this page only.
  const rawD = p.get('drivetrain');
  let drivetrain = 'ph3';
  if (rawD != null) {
    if (DRIVETRAIN_IDS.includes(clean(rawD))) drivetrain = clean(rawD);
    else invalid.push({ param: 'drivetrain', value: String(rawD).slice(0, 40) });
  }
  const rawA = p.get('engineAudio');
  let engineAudio = null;
  if (rawA != null) {
    if (ENGINE_AUDIO_IDS.includes(clean(rawA))) engineAudio = clean(rawA);
    else invalid.push({ param: 'engineAudio', value: String(rawA).slice(0, 40) });
  }
  return { id, steering, steeringIsDefault: steering === HANDLING_STEERING_DEFAULT[id], drivetrain, engineAudio, invalid };
}

/** Same page, NVDE, another handling profile (keeps car / weather / quality). */
export function buildHandlingUrl(href, handlingId, { steering = null, car = null, weather = null, quality = null } = {}) {
  const url = new URL(buildModeSwitchUrl(href, PHYSICS_MODES.NVDE, { car, weather, quality }));
  url.searchParams.set('handling', HANDLING_IDS.includes(handlingId) ? handlingId : DEFAULT_HANDLING);
  if (steering && STEERING_MODES.includes(steering)) url.searchParams.set('steering', steering);
  else url.searchParams.delete('steering');
  return url.toString();
}

/**
 * Per-profile NVDE storage keys, so an Authentic best never competes with a
 * NitroX best. Without a profile this is the PH.1 key set.
 */
export function nvdeStorageKeys(handlingId = null, drivetrain = 'ph2', car = null) {
  if (!HANDLING_IDS.includes(handlingId)) return storageKeys(PHYSICS_MODES.NVDE);
  // PH.4: with a car, PH.3-drivetrain results are per car (an Authentic
  // Chevelle best never competes with an Authentic P1 GTR best).
  if (car && drivetrain === 'ph3' && isNvdeCar(car)) return { bestScore: `nhrx_nvde_ph4_${handlingId}_${car}_best`, results: `nhrx_nvde_ph4_${handlingId}_${car}_results` };
  const tag = drivetrain === 'ph3' ? 'ph3' : 'ph2';
  return { bestScore: `nhrx_nvde_${tag}_${handlingId}_best`, results: `nhrx_nvde_${tag}_${handlingId}_results` };
}
