/**
 * NitroX Vehicle Dynamics Engine (NVDE): unit convention and legacy-scale audit.
 *
 * Every NVDE quantity is SI:
 *   distance m · mass kg · time s · velocity m/s · force N · torque N·m ·
 *   angles rad (orientations as unit quaternions) · gravity m/s².
 * Display speed is km/h and is converted only at the presentation edge.
 *
 * The legacy game (main.js) does NOT use one consistent unit. This module
 * records the measured relationships so later phases can migrate on purpose
 * instead of by accident. See docs/physics/UNITS.md for the full audit.
 */

export const GRAVITY_MS2 = 9.81;
export const MS_TO_KMH = 3.6;
export const KMH_TO_MS = 1 / 3.6;
export const AIR_DENSITY_KGM3 = 1.225; // sea level, 15 °C

export function msToKmh(ms) {
  return ms * MS_TO_KMH;
}

export function kmhToMs(kmh) {
  return kmh * KMH_TO_MS;
}

// ---- Legacy game constants (copied from main.js / cars.js for the audit) ----
export const LEGACY = Object.freeze({
  GRAVITY: 26.0, // main.js GRAVITY ("units"/s², not m/s²)
  FALL_GRAVITY_MULT: 1.45, // src/game/rampFeel.js
  BASE_SPEED_KMH_UNIT: 345, // src/config/cars.js: HUD km/h = speed * 345
  WORLD_SPEED_MULT: 4.2, // main.js: world advance per 1/60 s step = speed * 4.2
  STEP_HZ: 60, // src/core/fixedStep.js
  DIST_PER_SPEED_STEP: 0.0042, // main.js: odometer km per step = speed * 0.0042
  CAR_VISUAL_SCALE: 1.28, // playerSupercarAsset.js: cars are drawn 1.28x real length
});

/** World units the legacy road scrolls per second, per unit of normalised speed. */
export function legacyWorldUnitsPerSecond(speed = 1) {
  return speed * LEGACY.WORLD_SPEED_MULT * LEGACY.STEP_HZ;
}

/** Speed the legacy HUD displays for a normalised speed, in m/s. */
export function legacyHudMetresPerSecond(speed = 1) {
  return kmhToMs(speed * LEGACY.BASE_SPEED_KMH_UNIT);
}

/**
 * How many legacy world units the road scrolls for every metre the HUD
 * claims the car travelled. 1.0 would be coherent. Measured: ~2.63.
 */
export function legacyScrollToHudRatio() {
  return legacyWorldUnitsPerSecond(1) / legacyHudMetresPerSecond(1);
}

/** Legacy odometer (km) accumulated per second at normalised speed. */
export function legacyOdometerKmPerSecond(speed = 1) {
  return speed * LEGACY.DIST_PER_SPEED_STEP * LEGACY.STEP_HZ;
}

/**
 * Legacy gravity expressed in m/s² if one world unit is taken as one metre,
 * and if one world unit is taken as 1/1.28 m (the car-model scale).
 */
export function legacyGravityInterpretations() {
  return {
    ifUnitIsMetre: LEGACY.GRAVITY,
    ifUnitIsCarScaleMetre: LEGACY.GRAVITY / LEGACY.CAR_VISUAL_SCALE,
    fallingIfUnitIsMetre: LEGACY.GRAVITY * LEGACY.FALL_GRAVITY_MULT,
  };
}
