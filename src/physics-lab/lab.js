/**
 * NVDE PH.0 physics lab: an isolated, playable proving ground for the
 * NitroX Vehicle Dynamics Engine. Entry point: physics-lab.html.
 *
 * Reuses the game's render pipeline (AgX, bloom, quality governor), PBR
 * texture generators and the Lamborghini Aventador model, but never touches
 * the game's state: no leaderboard, no multiplayer, no saved settings
 * (quality changes here are applied with persist: false).
 */
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { createRenderPipeline } from '../core/renderer.js';
import { createAsphaltPBR, createConcretePBR, createCarbonFiberPBR, createGlowTexture } from '../textures/pbrGenerator.js';
import { createPlayerSupercarAsset } from '../assets/playerSupercarAsset.js';
import { CAR_ROSTER } from '../config/cars.js';
import { loadRapier, getWasmMemoryBytes } from '../physics/rapierLoader.js';
import { createPhysicsWorld } from '../physics/physicsWorld.js';
import { createVehicle } from '../physics/vehicle.js';
import { buildTestTrack, zoneSpawn, TRACK_ZONES } from '../physics/testTrack.js';
import { LEGACY } from '../physics/units.js';
import { runVehicleBenchmark } from '../physics/benchmark.js';
import { createTrackMeshes } from './trackMeshes.js';
import { createDebugOverlay } from './debugOverlay.js';
import { createDebugDraw } from './debugDraw.js';
import { createLabInput } from './labInput.js';

const params = new URLSearchParams(location.search);
const VISUAL_SCALE = LEGACY.CAR_VISUAL_SCALE; // game models are drawn 1.28x real
const statusEl = document.getElementById('nvde-status');
const hintEl = document.getElementById('nvde-hint');

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

// ---- Renderer & scene (game pipeline) --------------------------------------
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9fb7cc);
scene.fog = new THREE.Fog(0x9fb7cc, 180, 900);
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 2000);
camera.position.set(0, 4, 12);

const pipeline = createRenderPipeline(scene, camera, {});
const { renderer } = pipeline;
const qualityParam = params.get('quality');
if (qualityParam) pipeline.applyQualityPreset(qualityParam.toUpperCase(), { persist: false });
window.addEventListener('resize', () => pipeline.resize());

const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x4b5563, 0.85);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
sun.position.set(60, 90, 40);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -30;
sun.shadow.camera.right = 30;
sun.shadow.camera.top = 30;
sun.shadow.camera.bottom = -30;
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 250;
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

new RGBELoader().load('./assets/hdr/sunny.hdr', (hdr) => {
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(hdr).texture;
  scene.background = hdr;
  scene.backgroundIntensity = 0.9;
  pmrem.dispose();
});

const maxAniso = renderer.capabilities.getMaxAnisotropy();
const asphaltPBR = createAsphaltPBR(maxAniso);
const concretePBR = createConcretePBR(maxAniso);
const carbonPBR = createCarbonFiberPBR(maxAniso);
const glowTexture = createGlowTexture();

// ---- Car visual (game asset, scaled to real size) ----------------------------
const aventadorCfg = CAR_ROSTER.find((c) => c.id === 'nitro-xgt') || CAR_ROSTER[3];
const carAsset = createPlayerSupercarAsset(null, carbonPBR, glowTexture, aventadorCfg, false);
const carRoot = new THREE.Group(); // = chassis frame (metres)
carRoot.name = 'nvde-chassis-visual';
carAsset.carGroup.scale.setScalar(1 / VISUAL_SCALE);
carRoot.add(carAsset.carGroup);
scene.add(carRoot);
// The game's baked ground-AO plane is a flat-road trick; on a rolling rigid body it would tilt with the car.
carAsset.carGroup.children.forEach((c) => {
  if (c.isMesh && c.geometry?.type === 'PlaneGeometry') c.visible = false;
});

const input = createLabInput(document.body);
const overlay = createDebugOverlay(document.body);

// ---- Physics ---------------------------------------------------------------
setStatus('Loading Rapier physics and the Aventador model…');
const [{ RAPIER, stats: rapierStats }] = await Promise.all([loadRapier(), carAsset.whenActiveModelSettled()]);

// Wheel pivots from the model, sorted to FL, FR, RL, RR by position (not by node name).
const pivots = carAsset.spinWheels.map((spin) => ({ spin, pivot: spin.parent, rest: spin.parent.position.clone() }));
pivots.sort((a, b) => (Math.abs(a.rest.z - b.rest.z) > 0.5 ? a.rest.z - b.rest.z : a.rest.x - b.rest.x));
const wheelOverrides = pivots.length === 4
  ? pivots.map((p) => ({ x: p.rest.x / VISUAL_SCALE, z: p.rest.z / VISUAL_SCALE }))
  : null;

console.info('[NVDE] wheel positions from model (m):', JSON.stringify(wheelOverrides));
const physics = createPhysicsWorld(RAPIER);
const track = buildTestTrack(physics);
const trackMeshes = createTrackMeshes(scene, track, { asphaltPBR, concretePBR });
let currentZone = zoneSpawn(params.get('zone') || 'straight');
const vehicle = createVehicle(physics, { position: currentZone.position, yaw: currentZone.yaw, wheelOverrides });
const debugDraw = createDebugDraw(scene, physics, vehicle);
if (params.has('colliders')) debugDraw.flags.colliders = true;
if (params.has('nooverlay')) overlay.setVisible(false);

// ---- Timing statistics -------------------------------------------------------
const RING = 3600;
const stepRing = new Float32Array(RING);
const frameRing = new Float32Array(RING);
let stepCount = 0;
let frameCount = 0;
let stepMax = 0;
let peakCollisionN = 0;
let stepStart = 0;
let stepsLastFrame = 0;
function pct(ring, count, p) {
  const n = Math.min(count, RING);
  if (!n) return 0;
  const a = Array.from(ring.subarray(0, n)).sort((x, y) => x - y);
  return a[Math.min(n - 1, Math.floor(p * (n - 1)))];
}
function mean(ring, count) {
  const n = Math.min(count, RING);
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) s += ring[i];
  return s / n;
}

// ---- Autopilot (scripted inputs for evidence capture and benchmarks) ---------
let autopilot = null; // { targetKmh, steer, brake }
function applyInput(dt) {
  if (autopilot) {
    const t = vehicle.telemetry;
    const thr = autopilot.brake ? 0 : t.speedKmh < autopilot.targetKmh ? 1 : 0;
    vehicle.setInput(thr, autopilot.brake ? 1 : 0, autopilot.steer || 0);
    return;
  }
  const s = input.update(dt);
  vehicle.setInput(s.throttle, s.brake, s.steer);
}

function preStep(dt) {
  stepStart = performance.now();
  vehicle.preStep(dt);
}
function postStep(dt) {
  vehicle.postStep(dt);
  const ms = performance.now() - stepStart; // vehicle update + Rapier step + telemetry
  stepRing[stepCount % RING] = ms;
  stepCount += 1;
  if (ms > stepMax) stepMax = ms;
  if (vehicle.telemetry.collisionIntensity > peakCollisionN) peakCollisionN = vehicle.telemetry.collisionIntensity;
}

// ---- Camera -------------------------------------------------------------------
const CAMERA_MODES = ['chase', 'side', 'front', 'top'];
let cameraMode = params.get('cam') || 'chase';
const camTarget = new THREE.Vector3();
const camDesired = new THREE.Vector3();
const yawOnly = new THREE.Quaternion();
const upAxis = new THREE.Vector3(0, 1, 0);
const euler = new THREE.Euler(0, 0, 0, 'YXZ');
let camYaw = 0;
function updateCamera(dt) {
  camTarget.copy(carRoot.position).add(new THREE.Vector3(0, 0.8, 0));
  euler.setFromQuaternion(carRoot.quaternion, 'YXZ');
  // Follow heading only (not roll/pitch) so a rolling car stays readable.
  const dy = Math.atan2(Math.sin(euler.y - camYaw), Math.cos(euler.y - camYaw));
  camYaw += dy * Math.min(1, dt * 4);
  yawOnly.setFromAxisAngle(upAxis, camYaw);
  if (cameraMode === 'chase') camDesired.set(0, 2.6, 8.5).applyQuaternion(yawOnly).add(camTarget);
  else if (cameraMode === 'side') camDesired.set(10, 2.2, 0).applyQuaternion(yawOnly).add(camTarget);
  else if (cameraMode === 'front') camDesired.set(-3, 1.6, -11).applyQuaternion(yawOnly).add(camTarget);
  else camDesired.set(0.01, 28, 6).add(camTarget);
  const k = cameraMode === 'top' ? 1 : Math.min(1, dt * 6);
  camera.position.lerp(camDesired, k);
  camera.lookAt(camTarget);
  sun.position.copy(carRoot.position).add(new THREE.Vector3(30, 60, 20));
  sun.target.position.copy(carRoot.position);
}

// ---- Render sync (interpolated chassis + per-wheel suspension) -------------------
const qPrev = new THREE.Quaternion();
const qCurr = new THREE.Quaternion();
function syncVisuals(alpha) {
  const { prev, curr } = vehicle.pose;
  carRoot.position.set(
    prev.p.x + (curr.p.x - prev.p.x) * alpha,
    prev.p.y + (curr.p.y - prev.p.y) * alpha,
    prev.p.z + (curr.p.z - prev.p.z) * alpha
  );
  qPrev.set(prev.q.x, prev.q.y, prev.q.z, prev.q.w);
  qCurr.set(curr.q.x, curr.q.y, curr.q.z, curr.q.w);
  carRoot.quaternion.slerpQuaternions(qPrev, qCurr, alpha);
  if (pivots.length === 4) {
    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheelRender[i];
      const p = pivots[i];
      p.pivot.position.y = (w.prevY + (w.y - w.prevY) * alpha) * VISUAL_SCALE;
      if (i < 2) p.pivot.rotation.y = -w.steer; // three.js +y rotation = turn left
      p.spin.rotation.x = -w.spin;
    }
  }
  trackMeshes.syncDynamic(track.dynamicBodies);
}

// ---- Controls --------------------------------------------------------------------
function teleport(zoneKey) {
  currentZone = zoneSpawn(zoneKey);
  vehicle.reset({ position: currentZone.position, yaw: currentZone.yaw });
  camYaw = currentZone.yaw;
}
TRACK_ZONES.forEach((z) => input.on(`Digit${z.key}`, () => teleport(z.key)));
input.on('KeyR', () => vehicle.recover());
input.on('KeyT', () => teleport(currentZone.zone.key));
input.on('KeyC', () => {
  cameraMode = CAMERA_MODES[(CAMERA_MODES.indexOf(cameraMode) + 1) % CAMERA_MODES.length];
});
input.on('KeyO', () => overlay.setVisible(!overlay.visible));
input.on('KeyG', () => (debugDraw.flags.colliders = !debugDraw.flags.colliders));
input.on('KeyJ', () => (debugDraw.flags.rays = !debugDraw.flags.rays));
input.on('KeyK', () => (debugDraw.flags.com = !debugDraw.flags.com));
input.on('KeyX', () => (debugDraw.flags.axes = !debugDraw.flags.axes));
let paused = false;
input.on('KeyP', () => (paused = !paused));
input.on('Period', () => {
  if (paused) physics.stepOnce(preStep, postStep);
});
input.on('touch:reset', () => vehicle.recover());
input.on('touch:cam', () => {
  cameraMode = CAMERA_MODES[(CAMERA_MODES.indexOf(cameraMode) + 1) % CAMERA_MODES.length];
});
let touchZone = TRACK_ZONES.findIndex((z) => z.id === currentZone.zone.id);
input.on('touch:zone', () => {
  touchZone = (touchZone + 1) % TRACK_ZONES.length;
  teleport(TRACK_ZONES[touchZone].key);
});

// ---- Main loop -------------------------------------------------------------------
let last = performance.now();
let fps = 0;
let upsideDownFor = 0;
const clockStats = {};
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
  last = now;
  if (dt > 0) {
    frameRing[frameCount % RING] = dt * 1000;
    frameCount += 1;
    fps = fps ? fps * 0.95 + (1 / dt) * 0.05 : 1 / dt;
    pipeline.reportFrameTime(dt);
  }
  applyInput(dt);
  stepsLastFrame = paused ? 0 : physics.advance(dt, preStep, postStep);
  syncVisuals(paused ? 1 : Math.min(1, physics.alpha));
  updateCamera(dt);
  debugDraw.update(carRoot);

  const t = vehicle.telemetry;
  upsideDownFor = Math.abs(t.roll) > 1.6 && Math.abs(t.speedMs) < 2 ? upsideDownFor + dt : 0;
  if (hintEl) hintEl.style.display = upsideDownFor > 1.5 ? 'block' : 'none';

  overlay.update(now, collectStats());
  pipeline.renderFrame();
}

function collectStats() {
  clockStats.fps = fps;
  clockStats.frameMs = mean(frameRing, frameCount);
  clockStats.frameP95 = pct(frameRing, frameCount, 0.95);
  clockStats.stepMs = mean(stepRing, stepCount);
  clockStats.stepP95 = pct(stepRing, stepCount, 0.95);
  clockStats.stepMax = stepMax;
  clockStats.stepsLastFrame = stepsLastFrame;
  clockStats.droppedSec = physics.droppedSec;
  clockStats.counts = physics.counts();
  clockStats.heapMB = performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null;
  clockStats.wasmMB = getWasmMemoryBytes() != null ? getWasmMemoryBytes() / 1048576 : null;
  clockStats.rapierLoad = rapierStats;
  clockStats.quality = pipeline.getActivePreset()?.id ?? '—';
  clockStats.telemetry = vehicle.telemetry;
  clockStats.touchdown = vehicle.touchdown;
  clockStats.zoneName = currentZone.zone.name;
  return clockStats;
}

// ---- Automation hook (lab only) ------------------------------------------------
window.__nvdeLab = {
  ready: true,
  zones: TRACK_ZONES.map((z) => ({ key: z.key, id: z.id, name: z.name })),
  teleport,
  setAutopilot(cfg) {
    autopilot = cfg ? { targetKmh: 0, steer: 0, brake: false, ...cfg } : null;
  },
  setCamera(mode) {
    if (CAMERA_MODES.includes(mode)) cameraMode = mode;
  },
  setDebug(flags) {
    Object.assign(debugDraw.flags, flags);
  },
  setOverlay(v) {
    overlay.setVisible(!!v);
  },
  recover: () => vehicle.recover(),
  telemetry() {
    const t = vehicle.telemetry;
    return JSON.parse(JSON.stringify({ ...t, wheelSlipAngle: Array.from(t.wheelSlipAngle), wheelFrictionUse: Array.from(t.wheelFrictionUse), suspensionCompression: Array.from(t.suspensionCompression), wheelLoadN: Array.from(t.wheelLoadN) }));
  },
  touchdown: () => JSON.parse(JSON.stringify(vehicle.touchdown)),
  stats() {
    const s = collectStats();
    return {
      fps: s.fps,
      frameMeanMs: s.frameMs,
      frameP50Ms: pct(frameRing, frameCount, 0.5),
      frameP95Ms: s.frameP95,
      frameP99Ms: pct(frameRing, frameCount, 0.99),
      stepMeanMs: s.stepMs,
      stepP50Ms: pct(stepRing, stepCount, 0.5),
      stepP95Ms: s.stepP95,
      stepP99Ms: pct(stepRing, stepCount, 0.99),
      stepMaxMs: s.stepMax,
      stepSamples: Math.min(stepCount, RING),
      frameSamples: Math.min(frameCount, RING),
      totalSteps: physics.totalSteps,
      droppedSec: physics.droppedSec,
      counts: s.counts,
      heapMB: s.heapMB,
      wasmMB: s.wasmMB,
      rapierLoad: rapierStats,
      quality: s.quality,
      nanRecoveries: vehicle.nanRecoveries,
      peakCollisionN,
      renderer: pipeline.getRendererStats(),
    };
  },
  /** Render-free CPU benchmark in a separate world (does not disturb the lab's car). */
  benchPhysics(opts = {}) {
    return runVehicleBenchmark(RAPIER, opts);
  },
  resetStats() {
    stepCount = 0;
    frameCount = 0;
    stepMax = 0;
    peakCollisionN = 0;
  },
};

setStatus('');
requestAnimationFrame((t) => {
  last = t;
  frame(t);
});
