/**
 * PH.2 ramp geometry variants, shared by the ramp meshes (rampAsset.js) and
 * the NVDE ramp colliders (src/physics/highway.js) so the ramp you see is
 * exactly the ramp the car touches. Dependency-free (game and physics).
 *
 * A wedge is a loft between two cross-sections ("rings") in ramp-local
 * space: the entry at z = +length/2 (flush with the asphalt) and the lip at
 * z = -length/2 (deck height). Every variant keeps corresponding ring edges
 * parallel, so the loft is convex and equals the convex hull of its ring
 * points: the visual mesh is built from the loft faces and the collider is
 * the convex hull of the same points.
 *
 * Variants (NVDE only, &ramps=; Legacy always draws `classic`):
 *   classic  vertical sides, straight slope from the entry lip (the PH.1H ramps)
 *   smooth   classic plus a curved lead-in: the slope grows from 0 to the
 *            ramp's slope over the first 18.75 % of its length (3 m on a
 *            launch ramp), so the tyres and the nose meet a gradual change
 *            of angle instead of a 10.8° kink. The lead-in extends the ramp
 *            towards the car by half its length; lip height, slope and lip
 *            position are unchanged. Every variant below has it too.
 *   chamfer  45° bevel on both top edges, 15 % of the local deck height
 *            (0.46 m at a launch ramp's lip): a wheel over the edge rolls
 *            down the bevel instead of dropping off a corner
 *   flared   side faces sloping at 35° to the road all the way down: a car
 *            with one side on the ramp is tilted at most ~35°, well below
 *            its ~61° static roll-over angle
 *   wide     vertical sides, launch ramps 1.6× and mega ramps 1.25× wider,
 *            so a one-sided hit is less likely
 */
export const RAMP_PROFILE_IDS = Object.freeze(['classic', 'smooth', 'chamfer', 'flared', 'wide']);
export const DEFAULT_RAMP_PROFILE = 'smooth'; // NVDE default; Legacy never uses these variants

export const RAMP_PROFILES = Object.freeze({
  classic: Object.freeze({ id: 'classic', side: 'vertical', leadInRatio: 0, widthScale: { launch: 1, mega: 1 } }),
  smooth: Object.freeze({ id: 'smooth', side: 'vertical', leadInRatio: 0.1875, widthScale: { launch: 1, mega: 1 } }),
  chamfer: Object.freeze({ id: 'chamfer', side: 'chamfer', chamferRatio: 0.15, leadInRatio: 0.1875, widthScale: { launch: 1, mega: 1 } }),
  flared: Object.freeze({ id: 'flared', side: 'flared', flareDeg: 35, leadInRatio: 0.1875, widthScale: { launch: 1, mega: 1 } }),
  wide: Object.freeze({ id: 'wide', side: 'vertical', leadInRatio: 0.1875, widthScale: { launch: 1.6, mega: 1.25 } }),
});

export const RAMP_DECK_OFFSET = 0.04; // the textured deck sits 4 cm above the steel wedge
export const RAMP_BOTTOM = -0.05; // a few cm below the asphalt so the leading edge has no gap
export const RAMP_ENTRY_HEIGHT = 0.035; // entry lip, flush with the asphalt (0.032)

export function resolveRampProfile(search = '') {
  let v = null;
  try {
    v = new URLSearchParams(search).get('ramps');
  } catch {
    v = null;
  }
  const id = String(v ?? '').trim().toLowerCase();
  return RAMP_PROFILE_IDS.includes(id) ? id : DEFAULT_RAMP_PROFILE;
}

export function rampProfile(id) {
  return RAMP_PROFILES[id] ?? RAMP_PROFILES[DEFAULT_RAMP_PROFILE];
}

/** Width a ramp of `kind` is built with under a profile. */
export function rampWidth(id, kind, baseWidth) {
  const p = rampProfile(id);
  return baseWidth * (p.widthScale[kind] ?? 1);
}

/** One cross-section polygon (counter-clockwise seen from -z, x right, y up) at deck height h. */
function ring(p, hw, h) {
  const b = RAMP_BOTTOM;
  if (p.side === 'chamfer') {
    const c = Math.min(hw * 0.45, p.chamferRatio * (h - b));
    return [[-hw, b], [hw, b], [hw, h - c], [hw - c, h], [-hw + c, h], [-hw, h - c]];
  }
  if (p.side === 'flared') {
    const f = (h - b) / Math.tan((p.flareDeg * Math.PI) / 180);
    return [[-hw - f, b], [hw + f, b], [hw, h], [-hw, h]];
  }
  return [[-hw, b], [hw, b], [hw, h], [-hw, h]];
}

export const LEAD_IN_SEGMENTS = 4;

/** Deck stations from the entry (z max) to the lip (z = -length/2): [{ z, h }]. */
export function rampStations(id, length, height) {
  const p = rampProfile(id);
  const hl = length / 2;
  const deck = height + RAMP_DECK_OFFSET;
  const slope = (deck - RAMP_ENTRY_HEIGHT) / length; // main slope (unchanged by the lead-in)
  if (!(p.leadInRatio > 0)) return [{ z: hl, h: RAMP_ENTRY_HEIGHT }, { z: -hl, h: deck }];
  const T = p.leadInRatio * length;
  const zEntry = hl + T / 2;
  const out = [];
  for (let k = 0; k <= LEAD_IN_SEGMENTS; k++) {
    const d = (T * k) / LEAD_IN_SEGMENTS;
    out.push({ z: zEntry - d, h: RAMP_ENTRY_HEIGHT + (slope * d * d) / (2 * T) });
  }
  out.push({ z: -hl, h: deck });
  return out;
}

/**
 * The loft of a wedge: rings from the entry to the lip. `deckEdge` is the
 * index i of the ring edge (i → i+1) that is the deck (textured, the face
 * the car drives on). Consecutive rings bound one convex slab.
 */
export function rampLoft(id, width, length, height) {
  const p = rampProfile(id);
  const hw = width / 2;
  const rings = rampStations(id, length, height).map((st) => ({ z: st.z, h: st.h, pts: ring(p, hw, st.h) }));
  const deckEdge = p.side === 'chamfer' ? 3 : 2;
  const lip = rings[rings.length - 1].pts;
  return {
    profile: p.id,
    rings,
    entry: rings[0].pts,
    lip,
    entryZ: rings[0].z,
    lipZ: rings[rings.length - 1].z,
    deckEdge,
    halfWidthFootprint: Math.max(...lip.map((v) => Math.abs(v[0]))),
  };
}

/** Convex-hull point sets (x, y, z triples), one per slab between consecutive rings. */
export function rampHullSlabs(id, width, length, height) {
  const l = rampLoft(id, width, length, height);
  const slabs = [];
  for (let r = 0; r + 1 < l.rings.length; r++) {
    const A = l.rings[r];
    const B = l.rings[r + 1];
    const out = new Float32Array((A.pts.length + B.pts.length) * 3);
    let k = 0;
    for (const [x, y] of A.pts) { out[k++] = x; out[k++] = y; out[k++] = A.z; }
    for (const [x, y] of B.pts) { out[k++] = x; out[k++] = y; out[k++] = B.z; }
    slabs.push(out);
  }
  return slabs;
}

/** Convex-hull points of the whole wedge (only convex when there is no lead-in). */
export function rampHullPoints(id, width, length, height) {
  const slabs = rampHullSlabs(id, width, length, height);
  if (slabs.length === 1) return slabs[0];
  const l = rampLoft(id, width, length, height);
  const out = new Float32Array(l.rings.length * l.entry.length * 3);
  let k = 0;
  for (const R of l.rings) for (const [x, y] of R.pts) { out[k++] = x; out[k++] = y; out[k++] = R.z; }
  return out;
}

/**
 * Triangles of the wedge surface (for the mesh): positions, uvs and two
 * index groups (deck, steel). Pure arrays; rampAsset wraps them in a
 * BufferGeometry.
 */
export function rampMeshData(id, width, length, height) {
  const l = rampLoft(id, width, length, height);
  const n = l.entry.length;
  const pos = [];
  const uv = [];
  const deck = [];
  const steel = [];
  const push = (x, y, z, u, v) => { pos.push(x, y, z); uv.push(u, v); return pos.length / 3 - 1; };
  const span = l.entryZ - l.lipZ;
  for (let r = 0; r + 1 < l.rings.length; r++) {
    const A = l.rings[r];
    const B = l.rings[r + 1];
    const vA = (l.entryZ - A.z) / span;
    const vB = (l.entryZ - B.z) / span;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const isDeck = i === l.deckEdge;
      // deck UV: u across (0..1 from left to right), v along (0 entry → 1 lip)
      const a = push(A.pts[i][0], A.pts[i][1], A.z, isDeck ? 1 : 0, vA);
      const b = push(A.pts[j][0], A.pts[j][1], A.z, isDeck ? 0 : 1, vA);
      const c = push(B.pts[j][0], B.pts[j][1], B.z, isDeck ? 0 : 1, vB);
      const d = push(B.pts[i][0], B.pts[i][1], B.z, isDeck ? 1 : 0, vB);
      (isDeck ? deck : steel).push(a, c, b, a, d, c);
    }
  }
  // Caps: entry (faces +z) and lip/back (faces -z), fan triangulation (convex rings).
  const e0 = pos.length / 3;
  for (const [x, y] of l.entry) push(x, y, l.entryZ, 0, 0);
  for (let i = 1; i < n - 1; i++) steel.push(e0, e0 + i, e0 + i + 1);
  const l0 = pos.length / 3;
  for (const [x, y] of l.lip) push(x, y, l.lipZ, 0, 0);
  for (let i = 1; i < n - 1; i++) steel.push(l0, l0 + i + 1, l0 + i);
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), deck, steel, loft: l };
}
