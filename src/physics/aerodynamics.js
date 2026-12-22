/**
 * Aerodynamic drag, downforce and rolling resistance as chassis forces.
 * Drag and downforce scale with v²; rolling resistance with the measured
 * wheel loads. Coefficients come from the vehicle spec (estimates).
 */
import { AIR_DENSITY_KGM3 } from './units.js';

export function aeroForces(spec, forwardSpeedMs, speedMs) {
  const q = 0.5 * AIR_DENSITY_KGM3 * speedMs * speedMs;
  return {
    dragN: spec.aero.cdA * q,
    downforceN: spec.aero.clA * q,
  };
}

export function rollingResistanceN(spec, totalWheelLoadN, rollingMult = 1) {
  return spec.aero.rollingResistance * rollingMult * Math.max(0, totalWheelLoadN);
}
