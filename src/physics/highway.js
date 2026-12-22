/**
 * NVDE PH.1: streamed physical geometry for the endless highway.
 *
 * Frames
 * ------
 * The legacy renderer places the road at distance s (metres along the
 * spline) at render position (X(s) + u, Y(s), -(s - roadDistance)), i.e.
 * the scene is a floating origin that moves with the player along z.
 * NVDE uses the same layout with its own, slower-moving origin:
 *
 *     physics z = -(s - sOrigin)
 *
 * so road geometry, ramps and traffic are static in physics space while
 * the car moves. sOrigin is rebased (physicsWorld.shiftOrigin) whenever
 * the car is more than `rebaseDistance` from it, which keeps every f32
 * coordinate within a few hundred metres of the origin however far the
 * run goes. Render z of anything = physics z + (roadDistance - sOrigin).
 *
 * Geometry (simplified, never the rendered meshes)
 * -------------------------------------------------
 * Each segment (default 48 m) is:
 *   - asphalt: a trimesh strip |u| <= 19 m at the rendered asphalt height
 *   - kerbs:   trimesh strips 19..19.55 m, 8 cm high (as rendered)
 *   - apron:   flat trimesh shoulders out to |u| = 40 m (see limits)
 *   - guardrails: one static cuboid per side at |u| = 19.62 m
 * Vertices are computed from the same road function the renderer uses and
 * are shared exactly by neighbouring segments (identical s samples), so
 * there are no gaps at seams. The rendered road has no cross-slope (the
 * legacy `bank` value only rolls the car model cosmetically), so the
 * colliders have none either.
 *
 * Ramps (launch, mega) are convex-hull wedges and roadwork barricades are
 * cuboids, built from the rampAsset challenge list at the challenge's road
 * frame with the same Euler (pitch, yaw, 0) the meshes use.
 *
 * DOM-free and THREE-free: runs in Node (tests) and browsers.
 */
import { GROUP_WORLD, interactionGroups } from './vehicle.js';
import { rampHullPoints, rampMeshData, rampProfile as rampProfileOf } from '../config/rampGeometry.js';

export const ROAD = Object.freeze({
  asphaltHalfWidth: 19.0, // roadAsset HALF_WIDTH
  asphaltY: 0.032, // roadAsset asphalt ribbon yOffset
  kerbOuter: 19.55, // roadAsset kerb ribbon
  kerbY: 0.08,
  apronHalfWidth: 40.0, // physics-only safety shoulder (terrain collision is PH.5)
  apronY: -0.18, // terrainAsset height at the road edge
  railU: 19.62, // guardrailAsset RAIL_X
  railHalfThickness: 0.12,
  railHeight: 1.0, // rail top ~0.94 m + cap
});

const ALL = 0xffff;
const WORLD_GROUPS = interactionGroups(GROUP_WORLD, ALL);

/** Quaternion for three.js Euler(x, y, z, 'XYZ'): q = qx * qy * qz. */
export function quatFromEulerXYZ(x, y, z, out = { x: 0, y: 0, z: 0, w: 1 }) {
  const c1 = Math.cos(x / 2);
  const c2 = Math.cos(y / 2);
  const c3 = Math.cos(z / 2);
  const s1 = Math.sin(x / 2);
  const s2 = Math.sin(y / 2);
  const s3 = Math.sin(z / 2);
  out.x = s1 * c2 * c3 + c1 * s2 * s3;
  out.y = c1 * s2 * c3 - s1 * c2 * s3;
  out.z = c1 * c2 * s3 + s1 * s2 * c3;
  out.w = c1 * c2 * c3 - s1 * s2 * s3;
  return out;
}

/** Wedge hull points in ramp-local space (matches rampAsset.buildWedgeRamp: high edge at -z). */
export function wedgePoints(width, length, height) {
  const hw = width / 2;
  const hl = length / 2;
  const deck = 0.04; // the textured deck sits 4 cm above the steel wedge
  const bottom = -0.05; // a few cm below the asphalt so the leading edge has no gap
  return new Float32Array([
    -hw, bottom, hl, hw, bottom, hl, // entry, bottom
    -hw, 0.035, hl, hw, 0.035, hl, // entry lip (flush with asphalt)
    -hw, bottom, -hl, hw, bottom, -hl, // lip end, bottom
    -hw, height + deck, -hl, hw, height + deck, -hl, // lip end, top
  ]);
}

export const OBSTACLE_KINDS = Object.freeze(['launch', 'mega', 'hazard']);

export function createHighwayColliders(physics, {
  evalRoadInto,
  segmentLength = 48,
  rowStep = 6,
  aheadMin = 260,
  aheadSeconds = 3.0,
  behind = 72,
  rebaseDistance = 256,
  obstacleAhead = 420,
  obstacleBehind = 40,
  rampProfile = null, // PH.2: 'classic' | 'chamfer' | 'flared' | 'wide' (null = PH.1 wedge)
} = {}) {
  if (typeof evalRoadInto !== 'function') throw new Error('createHighwayColliders: evalRoadInto(out, s) is required');
  if (!(segmentLength > 0) || !(rowStep > 0) || segmentLength % rowStep !== 0) {
    throw new Error('createHighwayColliders: segmentLength must be a positive multiple of rowStep');
  }
  const { RAPIER, world } = physics;
  const rows = segmentLength / rowStep + 1;
  const frame = { x: 0, y: 0, yaw: 0, pitch: 0, bank: 0, dxds: 0, dyds: 0 };
  const q = { x: 0, y: 0, z: 0, w: 1 };

  let sOrigin = 0;
  let roadSurface = 'asphalt'; // weather: 'asphalt' | 'wetAsphalt' | 'snowAsphalt'
  const segments = new Map(); // index -> { colliders: [], s0 }
  const obstacles = new Map(); // key -> { colliders, s, kind }
  const handleKind = new Map(); // collider handle -> 'road'|'kerb'|'apron'|'rail'|'launch'|'mega'|'hazard'
  const stats = {
    segmentsCreated: 0,
    segmentsRemoved: 0,
    obstaclesCreated: 0,
    obstaclesRemoved: 0,
    rebases: 0,
    maxSegments: 0,
    maxColliders: 0,
    lastBuildMs: 0,
    maxBuildMs: 0,
  };
  let disposed = false;

  function physZ(s) {
    return -(s - sOrigin);
  }
  function sFromPhysZ(z) {
    return sOrigin - z;
  }

  function addCollider(desc, kind, surface) {
    desc.setCollisionGroups(WORLD_GROUPS).setFriction(kind === 'rail' ? 0.3 : 0.9).setRestitution(kind === 'rail' ? 0.15 : 0.0);
    const c = world.createCollider(desc);
    handleKind.set(c.handle, kind);
    if (surface) physics.tagSurface(c, surface);
    return c;
  }

  /** Trimesh strip between lateral offsets uA..uB (one quad per row), local to the segment start. */
  function stripCollider(s0, uA, yA, uB, yB, kind, surface, origin) {
    const verts = new Float32Array(rows * 2 * 3);
    for (let r = 0; r < rows; r++) {
      const s = s0 + r * rowStep;
      evalRoadInto(frame, s);
      const o = r * 6;
      verts[o] = frame.x + uA - origin.x;
      verts[o + 1] = frame.y + yA - origin.y;
      verts[o + 2] = physZ(s) - origin.z;
      verts[o + 3] = frame.x + uB - origin.x;
      verts[o + 4] = frame.y + yB - origin.y;
      verts[o + 5] = physZ(s) - origin.z;
    }
    const idx = new Uint32Array((rows - 1) * 6);
    for (let r = 0; r < rows - 1; r++) {
      const a = r * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      // Counter-clockwise seen from above (+y): (b-a) x (c-a) points up.
      idx.set([a, b, c, b, d, c], r * 6);
    }
    const desc = RAPIER.ColliderDesc.trimesh(verts, idx, RAPIER.TriMeshFlags?.FIX_INTERNAL_EDGES ?? undefined)
      .setTranslation(origin.x, origin.y, origin.z);
    return addCollider(desc, kind, surface);
  }

  function railCollider(s0, side) {
    const sMid = s0 + segmentLength / 2;
    evalRoadInto(frame, sMid);
    quatFromEulerXYZ(frame.pitch, frame.yaw, 0, q);
    // Half length along the road chord, slightly overlapping the neighbours.
    const halfLen = (segmentLength / 2) * Math.hypot(1, frame.dxds, frame.dyds) + 0.25;
    const desc = RAPIER.ColliderDesc.cuboid(ROAD.railHalfThickness, ROAD.railHeight / 2, halfLen)
      .setTranslation(frame.x + side * ROAD.railU, frame.y + ROAD.railHeight / 2, physZ(sMid))
      .setRotation(q);
    return addCollider(desc, 'rail', 'concrete');
  }

  function buildSegment(index) {
    const t0 = performance.now();
    const s0 = index * segmentLength;
    evalRoadInto(frame, s0);
    const origin = { x: frame.x, y: frame.y, z: physZ(s0) };
    const A = ROAD.asphaltHalfWidth;
    const K = ROAD.kerbOuter;
    const W = ROAD.apronHalfWidth;
    const colliders = [
      stripCollider(s0, -A, ROAD.asphaltY, A, ROAD.asphaltY, 'road', roadSurface, origin),
      stripCollider(s0, -K, ROAD.kerbY, -A, ROAD.kerbY, 'kerb', 'curb', origin),
      stripCollider(s0, A, ROAD.kerbY, K, ROAD.kerbY, 'kerb', 'curb', origin),
      stripCollider(s0, -W, ROAD.apronY, -K, ROAD.apronY, 'apron', 'grass', origin),
      stripCollider(s0, K, ROAD.apronY, W, ROAD.apronY, 'apron', 'grass', origin),
      railCollider(s0, -1),
      railCollider(s0, 1),
    ];
    segments.set(index, { colliders, s0 });
    stats.segmentsCreated += 1;
    const ms = performance.now() - t0;
    stats.lastBuildMs = ms;
    if (ms > stats.maxBuildMs) stats.maxBuildMs = ms;
  }

  function removeColliders(list) {
    for (const c of list) {
      handleKind.delete(c.handle);
      physics.untagSurface(c);
      if (!physics.disposed) world.removeCollider(c, false);
    }
  }

  function removeSegment(index) {
    const seg = segments.get(index);
    if (!seg) return;
    removeColliders(seg.colliders);
    segments.delete(index);
    stats.segmentsRemoved += 1;
  }

  /**
   * Stream road segments around the car. `sCar` is the car's road distance,
   * `speedMs` its forward speed (the look-ahead grows with speed so the road
   * always exists at least `aheadSeconds` in front of the car).
   */
  function update(sCar, speedMs = 0) {
    if (disposed) return;
    const ahead = Math.max(aheadMin, Math.abs(speedMs) * aheadSeconds);
    const first = Math.floor((sCar - behind) / segmentLength);
    const last = Math.floor((sCar + ahead) / segmentLength);
    for (const idx of segments.keys()) {
      if (idx < first || idx > last) removeSegment(idx);
    }
    for (let i = first; i <= last; i++) {
      if (!segments.has(i)) buildSegment(i);
    }
    if (segments.size > stats.maxSegments) stats.maxSegments = segments.size;
    const n = colliderCount();
    if (n > stats.maxColliders) stats.maxColliders = n;
  }

  function obstacleCollider(o) {
    evalRoadInto(frame, o.s);
    quatFromEulerXYZ(frame.pitch, frame.yaw, 0, q);
    if (o.kind === 'hazard') {
      // rampAsset buildRoadworkHazard: 4.4 x 1.15 x 0.95 jersey barrier, centre 0.58 m up local y.
      const up = rotateY(q, 0.58);
      const desc = RAPIER.ColliderDesc.cuboid(2.2, 0.575, 0.475)
        .setTranslation(frame.x + o.laneX + up.x, frame.y + up.y, physZ(o.s) + up.z)
        .setRotation(q);
      return [addCollider(desc, 'hazard', 'concrete')];
    }
    // PH.2: ramp variants share their geometry with the meshes (rampGeometry.js).
    // A straight wedge is a convex hull; a wedge with a curved lead-in is not
    // convex, so it is the mesh's own closed, outward-wound triangle surface
    // with Rapier's internal-edge fix (no seams for wheels or the chassis to
    // catch, as a compound of convex slabs would have).
    let desc;
    const w = o.halfWidth * 2;
    const len = o.halfLen * 2;
    if (rampProfile && rampProfileOf(rampProfile).leadInRatio > 0) {
      const m = rampMeshData(rampProfile, w, len, o.height);
      desc = RAPIER.ColliderDesc.trimesh(m.positions, new Uint32Array([...m.deck, ...m.steel]), RAPIER.TriMeshFlags?.FIX_INTERNAL_EDGES ?? undefined);
    } else {
      desc = RAPIER.ColliderDesc.convexHull(rampProfile ? rampHullPoints(rampProfile, w, len, o.height) : wedgePoints(w, len, o.height));
    }
    if (!desc) throw new Error('NVDE highway: ramp collider failed');
    desc.setTranslation(frame.x + o.laneX, frame.y, physZ(o.s)).setRotation(q);
    return [addCollider(desc, o.kind, 'rampSteel')];
  }

  function rotateY(qq, len) {
    // q * (0, len, 0)
    const { x, y, z, w } = qq;
    return {
      x: 2 * (x * y - w * z) * len,
      y: (1 - 2 * (x * x + z * z)) * len,
      z: 2 * (y * z + w * x) * len,
    };
  }

  /**
   * Keep physical colliders for the ramps / barricades near the car.
   * `list` items: { key, kind, s, laneX, halfWidth, halfLen, height }.
   * Items are matched by `key`; a key whose s or lane changed (rampAsset
   * recycles challenges ahead) is rebuilt.
   */
  const seenKeys = new Set();
  function syncObstacles(list, sCar) {
    if (disposed) return;
    seenKeys.clear();
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (!OBSTACLE_KINDS.includes(o.kind)) continue;
      const rel = o.s - sCar;
      if (rel > obstacleAhead || rel < -obstacleBehind) continue;
      seenKeys.add(o.key);
      const cur = obstacles.get(o.key);
      if (cur && Math.abs(cur.s - o.s) < 0.5 && Math.abs(cur.laneX - o.laneX) < 0.01) continue;
      if (cur) {
        removeColliders(cur.colliders);
        stats.obstaclesRemoved += 1;
      }
      obstacles.set(o.key, { colliders: obstacleCollider(o), s: o.s, laneX: o.laneX, kind: o.kind });
      stats.obstaclesCreated += 1;
    }
    for (const [key, cur] of obstacles) {
      if (!seenKeys.has(key)) {
        removeColliders(cur.colliders);
        obstacles.delete(key);
        stats.obstaclesRemoved += 1;
      }
    }
  }

  /**
   * Floating origin. If the car is further than `rebaseDistance` from the
   * origin, move the origin to the car (snapped to a segment boundary) and
   * shift the whole physics world. Returns the physics-space shift (dz) that
   * was applied (0 when nothing moved); callers move their own cached
   * physics-space state by -dz (vehicle.shiftFrame does this for the car).
   */
  function maybeRebase(sCar) {
    if (disposed || Math.abs(sCar - sOrigin) < rebaseDistance) return 0;
    const newOrigin = Math.floor(sCar / segmentLength) * segmentLength;
    const delta = newOrigin - sOrigin; // physics z' = z + delta
    physics.shiftOrigin(0, 0, -delta);
    sOrigin = newOrigin;
    stats.rebases += 1;
    return -delta;
  }

  /** Weather: retag the live asphalt and use the surface for new segments. */
  function setRoadSurface(surfaceId) {
    roadSurface = surfaceId;
    for (const seg of segments.values()) physics.tagSurface(seg.colliders[0], surfaceId);
  }

  function colliderCount() {
    let n = 0;
    for (const seg of segments.values()) n += seg.colliders.length;
    for (const cur of obstacles.values()) n += cur.colliders.length;
    return n;
  }

  function kindOf(handle) {
    return handleKind.get(handle) ?? null;
  }

  function reset(sStart = 0) {
    for (const idx of [...segments.keys()]) removeSegment(idx);
    for (const cur of obstacles.values()) removeColliders(cur.colliders);
    obstacles.clear();
    sOrigin = Math.floor(sStart / segmentLength) * segmentLength;
  }

  function dispose() {
    if (disposed) return;
    reset(0);
    disposed = true;
  }

  return {
    update,
    syncObstacles,
    maybeRebase,
    physZ,
    sFromPhysZ,
    kindOf,
    setRoadSurface,
    reset,
    dispose,
    colliderCount,
    segmentLength,
    rowStep,
    stats,
    get roadSurface() {
      return roadSurface;
    },
    get sOrigin() {
      return sOrigin;
    },
    get segmentCount() {
      return segments.size;
    },
    get obstacleCount() {
      return obstacles.size;
    },
    /** Indices of live segments (tests / diagnostics). */
    segmentIndices() {
      return [...segments.keys()].sort((a, b) => a - b);
    },
  };
}
