/**
 * Three.js meshes for the NVDE proving ground, built from the same layout
 * data as the colliders (src/physics/testTrack.js), so what you see is what
 * the wheels touch. Development-only: used by physics-lab.html.
 */
import * as THREE from 'three';
import { terrainHeights } from '../physics/testTrack.js';

function stripeTexture(colorA, colorB, stripes = 8) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d');
  for (let i = 0; i < stripes; i++) {
    g.fillStyle = i % 2 ? colorA : colorB;
    g.beginPath();
    const w = 64 / stripes;
    g.moveTo(i * w * 2 - 64, 64);
    g.lineTo(i * w * 2 - 64 + w, 64);
    g.lineTo(i * w * 2 + w, 0);
    g.lineTo(i * w * 2, 0);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function labelTexture(text) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#0f172a';
  g.fillRect(0, 0, 512, 256);
  g.strokeStyle = '#f97316';
  g.lineWidth = 14;
  g.strokeRect(7, 7, 498, 242);
  g.fillStyle = '#f8fafc';
  let size = 110;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  do {
    g.font = `bold ${size}px system-ui, sans-serif`;
    size -= 4;
  } while (g.measureText(text).width > 460 && size > 20);
  g.fillText(text, 256, 132);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function prismGeometry(points) {
  // The six (wedge/bank) or eight (bump) hull points, triangulated as a closed convex solid.
  const v = points;
  const P = (i) => new THREE.Vector3(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]);
  const n = v.length / 3;
  const pts = [];
  for (let i = 0; i < n; i++) pts.push(P(i));
  // Convex hull via three.js ConvexGeometry would need an addon; build faces explicitly.
  const faces = n === 6
    ? [[0, 2, 1], [1, 2, 3], [2, 4, 3], [3, 4, 5], [0, 1, 4], [1, 5, 4], [0, 4, 2], [1, 3, 5]]
    : [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
  const pos = [];
  // Orient each face outward using the solid's centroid.
  const centroid = new THREE.Vector3();
  pts.forEach((p) => centroid.add(p));
  centroid.multiplyScalar(1 / n);
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const mid = new THREE.Vector3();
  for (const [a, b, c] of faces) {
    ab.subVectors(pts[b], pts[a]);
    ac.subVectors(pts[c], pts[a]);
    nrm.crossVectors(ab, ac);
    mid.copy(pts[a]).add(pts[b]).add(pts[c]).multiplyScalar(1 / 3).sub(centroid);
    const flip = nrm.dot(mid) < 0;
    const tri = flip ? [pts[a], pts[c], pts[b]] : [pts[a], pts[b], pts[c]];
    for (const p of tri) pos.push(p.x, p.y, p.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  // Planar UVs (x,z) for texture tiling.
  const uv = [];
  for (let i = 0; i < pos.length; i += 3) uv.push(pos[i] * 0.25, pos[i + 2] * 0.25 + pos[i + 1] * 0.25);
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geo;
}

export function createTrackMeshes(scene, track, { asphaltPBR, concretePBR }) {
  const owned = [];
  const group = new THREE.Group();
  group.name = 'nvde-proving-ground';
  scene.add(group);

  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltPBR?.map ?? null,
    normalMap: asphaltPBR?.normalMap ?? null,
    roughnessMap: asphaltPBR?.roughnessMap ?? null,
    color: 0x9aa3ad,
    roughness: 0.92,
    metalness: 0.02,
  });
  const concreteMat = new THREE.MeshStandardMaterial({
    map: concretePBR?.map ?? null,
    normalMap: concretePBR?.normalMap ?? null,
    color: 0xd6d3d1,
    roughness: 0.85,
  });
  const rampTex = stripeTexture('#f97316', '#1f2937');
  const rampMat = new THREE.MeshStandardMaterial({ map: rampTex, roughness: 0.7, color: 0xffffff });
  const hazardMat = new THREE.MeshStandardMaterial({ map: stripeTexture('#facc15', '#111827', 6), roughness: 0.7 });
  const barrierMat = new THREE.MeshStandardMaterial({ map: stripeTexture('#ef4444', '#f8fafc', 6), roughness: 0.6 });
  const crateMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.8 });
  owned.push(asphaltMat, concreteMat, rampMat, hazardMat, barrierMat, crateMat, rampTex);

  const materials = { asphalt: asphaltMat, concrete: concreteMat, ramp: rampMat, hazard: hazardMat, barrier: barrierMat, crate: crateMat };
  const dynamicMeshes = new Map();

  for (const p of track.pieces) {
    let geo;
    let mesh;
    if (p.kind === 'box') {
      geo = new THREE.BoxGeometry(p.half[0] * 2, p.half[1] * 2, p.half[2] * 2);
      if (p.id === 'ground') {
        const uv = geo.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 120, uv.getY(i) * 200);
      }
      mesh = new THREE.Mesh(geo, materials[p.material] ?? asphaltMat);
      mesh.position.set(p.center[0], p.center[1], p.center[2]);
    } else if (p.kind === 'prism') {
      geo = prismGeometry(p.points);
      mesh = new THREE.Mesh(geo, materials[p.material] ?? concreteMat);
    } else if (p.kind === 'heightfield') {
      const heights = terrainHeights(p);
      geo = new THREE.PlaneGeometry(p.sizeX, p.sizeZ, p.ncols, p.nrows);
      geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        const lx = pos.getX(k);
        const lz = pos.getZ(k);
        const j = Math.round(((lx + p.sizeX / 2) / p.sizeX) * p.ncols);
        const i = Math.round(((lz + p.sizeZ / 2) / p.sizeZ) * p.nrows);
        pos.setY(k, heights[j * (p.nrows + 1) + i] + 0.005);
      }
      geo.computeVertexNormals();
      const uv = geo.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * 6, uv.getY(k) * 40);
      mesh = new THREE.Mesh(geo, asphaltMat);
      mesh.position.set(p.cx, 0, p.cz);
    }
    if (!mesh) continue;
    mesh.receiveShadow = true;
    mesh.castShadow = p.id !== 'ground';
    mesh.name = `track-${p.id}`;
    owned.push(geo);
    group.add(mesh);
    if (p.dynamic) dynamicMeshes.set(p.id, mesh);
  }

  // Visual-only markers: distance boards and cones (no physics bodies).
  const coneGeo = new THREE.ConeGeometry(0.22, 0.7, 14);
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.6 });
  const postGeo = new THREE.BoxGeometry(0.12, 1.6, 0.12);
  owned.push(coneGeo, coneMat, postGeo);
  for (const m of track.markers) {
    if (m.kind === 'cone') {
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(m.x, 0.35, m.z);
      cone.castShadow = true;
      group.add(cone);
    } else if (m.kind === 'board') {
      const tex = labelTexture(m.label);
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      const geo = new THREE.PlaneGeometry(2, 1);
      owned.push(tex, mat, geo);
      const board = new THREE.Mesh(geo, mat);
      board.position.set(m.x, 2.0, m.z);
      const post = new THREE.Mesh(postGeo, concreteMat);
      post.position.set(m.x, 0.8, m.z - 0.05);
      group.add(board, post);
    }
  }

  // Zone signs.
  const zoneSigns = [
    ['STRAIGHT', 0, -8], ['FULL RAMP', -40, -8], ['RIGHT-WHEEL RAMP', -80, -8], ['LEFT-WHEEL RAMP', -120, -8],
    ['UNEVEN TERRAIN', 40, -8], ['BANKED 12.5°', 80, 10], ['BARRIER', 130, -8], ['LANDING', -170, 12], ['HANDLING', 0, 230],
  ];
  for (const [label, x, z] of zoneSigns) {
    const tex = labelTexture(label);
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const geo = new THREE.PlaneGeometry(4.5, 2.25);
    owned.push(tex, mat, geo);
    const sign = new THREE.Mesh(geo, mat);
    sign.position.set(x - 4.5, 3.2, z);
    group.add(sign);
  }

  function syncDynamic(dynamicBodies) {
    for (const d of dynamicBodies) {
      const mesh = dynamicMeshes.get(d.id);
      if (!mesh) continue;
      const t = d.body.translation();
      const r = d.body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  function dispose() {
    scene.remove(group);
    for (const o of owned) o.dispose?.();
  }

  return { group, syncDynamic, dispose };
}
