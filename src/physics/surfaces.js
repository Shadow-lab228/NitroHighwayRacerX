/**
 * Surface properties. Each static collider is tagged with a surface id
 * (physicsWorld.tagSurface); a wheel's effective friction is the tyre's
 * mu multiplied by the surface grip of whatever its ray is touching.
 * The values are relative grip estimates, not measured data.
 */
export const SURFACES = Object.freeze({
  default: { id: 'default', grip: 1.0, rollingMult: 1.0, label: 'Asphalt' },
  asphalt: { id: 'asphalt', grip: 1.0, rollingMult: 1.0, label: 'Asphalt' },
  concrete: { id: 'concrete', grip: 0.95, rollingMult: 1.0, label: 'Concrete' },
  wetAsphalt: { id: 'wetAsphalt', grip: 0.7, rollingMult: 1.05, label: 'Wet asphalt' },
  grass: { id: 'grass', grip: 0.55, rollingMult: 4.0, label: 'Grass' },
  gravel: { id: 'gravel', grip: 0.6, rollingMult: 3.0, label: 'Gravel' },
  snow: { id: 'snow', grip: 0.3, rollingMult: 3.5, label: 'Snow' },
  ice: { id: 'ice', grip: 0.12, rollingMult: 1.0, label: 'Ice' },
  // PH.1 highway surfaces (relative estimates, same caveat as above).
  curb: { id: 'curb', grip: 0.9, rollingMult: 1.2, label: 'Kerb' },
  rampSteel: { id: 'rampSteel', grip: 0.9, rollingMult: 1.0, label: 'Ramp deck' },
  snowAsphalt: { id: 'snowAsphalt', grip: 0.45, rollingMult: 1.6, label: 'Snow-covered asphalt' },
});

export function surfaceProps(id) {
  return SURFACES[id] ?? SURFACES.default;
}
