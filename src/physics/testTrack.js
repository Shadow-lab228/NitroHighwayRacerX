/**
 * NVDE physics proving ground: the PH.0 test environment, defined as data
 * so the same geometry drives the Rapier colliders (headless tests and the
 * browser lab) and the Three.js meshes (lab only).
 *
 * Coordinates: metres, +y up, cars spawn facing -z. Ground top is y = 0.
 * Ten zones, one lane each, laid out side by side on one large pad.
 */

const GROUND_HALF = { x: 300, z: 520 };

/** Triangular-prism wedge: low edge at zStart, lip of height h at zEnd (< zStart). */
function wedgePoints(cx, width, zStart, zEnd, h) {
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  return [
    x0, 0, zStart, x1, 0, zStart,
    x0, 0, zEnd, x1, 0, zEnd,
    x0, h, zEnd, x1, h, zEnd,
  ];
}

/** Banked prism: ground-level edge at xLow, raised edge (height h) at xHigh. */
function bankPoints(xLow, xHigh, zA, zB, h) {
  return [
    xLow, 0, zA, xLow, 0, zB,
    xHigh, 0, zA, xHigh, 0, zB,
    xHigh, h, zA, xHigh, h, zB,
  ];
}

/** Trapezoid speed bump across a lane, centred at z. */
function bumpPoints(cx, width, z, length, h) {
  const x0 = cx - width / 2;
  const x1 = cx + width / 2;
  const a = length / 2;
  const b = length / 6;
  return [
    x0, 0, z - a, x1, 0, z - a, x0, 0, z + a, x1, 0, z + a,
    x0, h, z - b, x1, h, z - b, x0, h, z + b, x1, h, z + b,
  ];
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Deterministic uneven-terrain height (metres) in the heightfield's local frame. */
export function terrainHeight(lx, lz, sizeX, sizeZ) {
  const edge =
    smoothstep(0, 3, sizeX / 2 - Math.abs(lx)) *
    smoothstep(0, 8, sizeZ / 2 - Math.abs(lz));
  const n =
    0.08 * Math.sin(0.9 * lx + 0.31 * lz) +
    0.06 * Math.sin(0.37 * lz + 1.3) * Math.cos(0.52 * lx) +
    0.035 * Math.sin(1.7 * lz + 0.6 * lx);
  return edge * (0.18 + n);
}

export const TRACK_ZONES = Object.freeze([
  { key: '1', id: 'flat', name: 'Flat driving surface', spawn: { x: -60, z: 140, yaw: 0 } },
  { key: '2', id: 'straight', name: 'Acceleration & braking straight', spawn: { x: 0, z: 0, yaw: 0 } },
  { key: '3', id: 'rampFull', name: 'Full-width ramp', spawn: { x: -40, z: 0, yaw: 0 } },
  { key: '4', id: 'rampRight', name: 'Right-wheel ramp', spawn: { x: -80, z: 0, yaw: 0 } },
  { key: '5', id: 'rampLeft', name: 'Left-wheel ramp', spawn: { x: -120, z: 0, yaw: 0 } },
  { key: '6', id: 'terrain', name: 'Uneven terrain', spawn: { x: 40, z: 10, yaw: 0 } },
  { key: '7', id: 'banked', name: 'Banked surface', spawn: { x: 80, z: 0, yaw: 0, onBank: true } },
  { key: '8', id: 'barrier', name: 'Physical barrier', spawn: { x: 130, z: 0, yaw: 0 } },
  { key: '9', id: 'landing', name: 'Landing & suspension', spawn: { x: -170, z: 20, yaw: 0 } },
  { key: '0', id: 'handling', name: 'Steering & handling', spawn: { x: 0, z: 240, yaw: 0 } },
]);

/** Geometry of the proving ground (shared by colliders and meshes). */
export function trackLayout() {
  const pieces = [];
  const markers = [];

  // 1. Ground pad (the flat driving surface for every zone).
  pieces.push({ id: 'ground', kind: 'box', half: [GROUND_HALF.x, 0.5, GROUND_HALF.z], center: [0, -0.5, 0], surface: 'asphalt', material: 'asphalt' });

  // 2. Straight: distance boards every 50 m (visual only).
  for (let d = 50; d <= 450; d += 50) markers.push({ kind: 'board', x: 7, z: -d, label: `${d} m` });

  // 3. Full-width ramp: 9 m long, 1.4 m lip (8.8°), 5 m wide.
  const rampFull = { cx: -40, width: 5, zStart: -60, zEnd: -69, h: 1.4 };
  pieces.push({ id: 'rampFull', kind: 'prism', points: wedgePoints(rampFull.cx, rampFull.width, rampFull.zStart, rampFull.zEnd, rampFull.h), surface: 'concrete', material: 'ramp', info: rampFull });

  // 4/5. Single-wheel-track ramps: 0.9 m wide strip under one track, 7 m long, 0.75 m lip (6.1°).
  const track = 1.7;
  const rampRight = { cx: -80 + track / 2, width: 0.9, zStart: -60, zEnd: -67, h: 0.75 };
  const rampLeft = { cx: -120 - track / 2, width: 0.9, zStart: -60, zEnd: -67, h: 0.75 };
  pieces.push({ id: 'rampRight', kind: 'prism', points: wedgePoints(rampRight.cx, rampRight.width, rampRight.zStart, rampRight.zEnd, rampRight.h), surface: 'concrete', material: 'ramp', info: rampRight });
  pieces.push({ id: 'rampLeft', kind: 'prism', points: wedgePoints(rampLeft.cx, rampLeft.width, rampLeft.zStart, rampLeft.zEnd, rampLeft.h), surface: 'concrete', material: 'ramp', info: rampLeft });

  // 6. Uneven terrain: 24 m × 160 m heightfield.
  const terrain = { cx: 40, cz: -110, sizeX: 24, sizeZ: 160, nrows: 160, ncols: 48 };
  pieces.push({ id: 'terrain', kind: 'heightfield', ...terrain, surface: 'asphalt', material: 'asphalt' });

  // 7. Banked surface: 18 m wide, 4 m rise (12.5°), 160 m long.
  const bank = { xLow: 71, xHigh: 89, zA: 20, zB: -180, h: 4 };
  pieces.push({ id: 'banked', kind: 'prism', points: bankPoints(bank.xLow, bank.xHigh, bank.zA, bank.zB, bank.h), surface: 'asphalt', material: 'asphalt', info: bank });

  // 8. Barrier: concrete wall + six light crates in front of it.
  pieces.push({ id: 'barrierWall', kind: 'box', half: [10, 0.55, 0.3], center: [130, 0.55, -120], surface: 'concrete', material: 'barrier' });
  for (let i = 0; i < 6; i++) {
    pieces.push({ id: `crate${i}`, kind: 'box', half: [0.4, 0.4, 0.4], center: [127 + i * 1.2, 0.4, -80], surface: 'default', material: 'crate', dynamic: true, massKg: 40 });
  }

  // 9. Landing & suspension: climb wedge, 1 m platform, drop, then speed bumps.
  pieces.push({ id: 'landingClimb', kind: 'prism', points: wedgePoints(-170, 5, 0, -10, 1.0), surface: 'concrete', material: 'ramp' });
  pieces.push({ id: 'landingDeck', kind: 'box', half: [2.5, 0.5, 10], center: [-170, 0.5, -20], surface: 'concrete', material: 'ramp' });
  for (let i = 0; i < 6; i++) {
    pieces.push({ id: `bump${i}`, kind: 'prism', points: bumpPoints(-170, 6, -60 - i * 9, 0.7, 0.1), surface: 'asphalt', material: 'hazard' });
  }

  // 10. Handling: slalom + 22 m radius circle (cones are visual only).
  for (let i = 0; i < 8; i++) markers.push({ kind: 'cone', x: (i % 2 ? 2.2 : -2.2), z: 210 - i * 14 });
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    markers.push({ kind: 'cone', x: 40 + Math.cos(a) * 22, z: 120 + Math.sin(a) * 22 });
  }

  return { pieces, markers, ground: GROUND_HALF };
}

/** Heights array in Rapier's column-major layout ((nrows+1) × (ncols+1)). */
export function terrainHeights(piece) {
  const { nrows, ncols, sizeX, sizeZ } = piece;
  const heights = new Float32Array((nrows + 1) * (ncols + 1));
  for (let j = 0; j <= ncols; j++) {
    const lx = -sizeX / 2 + (j * sizeX) / ncols;
    for (let i = 0; i <= nrows; i++) {
      const lz = -sizeZ / 2 + (i * sizeZ) / nrows;
      heights[j * (nrows + 1) + i] = terrainHeight(lx, lz, sizeX, sizeZ);
    }
  }
  return heights;
}

/**
 * Build the proving ground's colliders in an NVDE physics world.
 * Returns { pieces, markers, dynamicBodies, colliderById }.
 */
export function buildTestTrack(physics) {
  const { RAPIER, world } = physics;
  const layout = trackLayout();
  const colliderById = new Map();
  const dynamicBodies = [];
  for (const p of layout.pieces) {
    let desc;
    if (p.kind === 'box') {
      desc = RAPIER.ColliderDesc.cuboid(p.half[0], p.half[1], p.half[2]);
    } else if (p.kind === 'prism') {
      desc = RAPIER.ColliderDesc.convexHull(new Float32Array(p.points));
    } else if (p.kind === 'heightfield') {
      desc = RAPIER.ColliderDesc.heightfield(p.nrows, p.ncols, terrainHeights(p), { x: p.sizeX, y: 1, z: p.sizeZ });
    }
    if (!desc) throw new Error(`testTrack: could not build collider ${p.id}`);
    desc.setFriction(p.surface === 'concrete' ? 0.8 : 0.9);
    let parent = null;
    if (p.dynamic) {
      parent = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(p.center[0], p.center[1], p.center[2])
      );
      desc.setMass(p.massKg);
      dynamicBodies.push({ id: p.id, body: parent, piece: p });
    } else if (p.kind === 'box') {
      desc.setTranslation(p.center[0], p.center[1], p.center[2]);
    } else if (p.kind === 'heightfield') {
      desc.setTranslation(p.cx, 0, p.cz);
    }
    const collider = parent ? world.createCollider(desc, parent) : world.createCollider(desc);
    physics.tagSurface(collider, p.surface);
    colliderById.set(p.id, collider);
  }
  return { ...layout, dynamicBodies, colliderById };
}

/** Spawn pose for a zone, with the body origin just above the surface. */
export function zoneSpawn(zoneIdOrKey) {
  const zone = TRACK_ZONES.find((z) => z.id === zoneIdOrKey || z.key === zoneIdOrKey) || TRACK_ZONES[1];
  const s = zone.spawn;
  let y = 0.05;
  if (s.onBank) {
    const bank = trackLayout().pieces.find((p) => p.id === 'banked').info;
    y = ((s.x - bank.xLow) / (bank.xHigh - bank.xLow)) * bank.h + 0.35;
  }
  return { zone, position: { x: s.x, y, z: s.z }, yaw: s.yaw };
}
