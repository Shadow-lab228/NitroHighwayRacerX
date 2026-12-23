/**
 * A.1 audio audition lab (audio-lab.html). A standalone page for the
 * founder to audition engine recordings and the recorded-engine mixer.
 *
 *   - Recordings come from the founder's own files (decoded in the browser,
 *     never uploaded) or from the bank installed in the game.
 *   - Two telemetry sources, always labelled:
 *       manual  sliders and buttons (lab telemetry, not gameplay)
 *       model   the game's PH.3 engine / clutch / gearbox code running on a
 *               1-D straight-road car with no tyre slip (simulated values,
 *               but a lab model, not gameplay)
 *   - The same recorded-engine player and mixer the game uses; the legacy
 *     engine sound (the game's SoundEngine) for comparison; the soundtrack.
 */
import * as THREE from 'three';
import { SoundEngine } from '../core/audio.js';
import { createAudioMixer } from '../audio/mixer.js';
import { createRecordedEngine } from '../audio/recordedEngine.js';
import { checkBank } from '../audio/engineBank.js';
import { engineBankFor } from '../audio/engineBanks.js';
import { createAudioLoader } from '../audio/audioLoader.js';
import { createMusicPlayer } from '../audio/musicPlayer.js';
import { createPowertrain } from '../physics/powertrain.js';
import { specForHandling } from '../physics/handlingProfiles.js';

const $ = (id) => document.getElementById(id);
const camera = new THREE.PerspectiveCamera();
const sound = new SoundEngine(camera);
const ctx = sound.ctx;
const mixer = createAudioMixer(ctx, { levels: { master: 0.9, engine: 0.9, music: 1, environment: 0, collision: 0.9 } });
try {
  sound.listener.gain.disconnect();
  sound.listener.gain.connect(mixer.input);
} catch { /* default routing */ }
mixer.attach('engine', sound.engineBus);
mixer.attach('environment', sound.envBus);
mixer.attach('collision', sound.collisionBus);
const loader = createAudioLoader({ getContext: () => ctx, maxBuffers: 12 });
const music = createMusicPlayer({ getContext: () => ctx, loader, trackId: 'music.nitrox-racing', destination: mixer.buses.music, enabled: false, volume: 0.5 });

const files = []; // { name, buffer, use, role, nominalRpm, gainDb }
let bank = null;
let engine = null;
let engineSource = 'recorded';
let mode = 'manual';
const manual = { rpm: 1000, throttle: 0, load: 0, shift: null, shiftT: 0, limiter: false, sweep: false, sweepDir: 1 };

// ---- recordings ------------------------------------------------------------------
$('fileInput').addEventListener('change', async (e) => {
  for (const f of e.target.files) {
    try {
      const data = await f.arrayBuffer();
      const buffer = await ctx.decodeAudioData(data);
      files.push({ name: f.name, buffer, use: files.length < 6, role: 'on', nominalRpm: guessRpm(f.name, files.length), gainDb: 0 });
    } catch (err) {
      files.push({ name: `${f.name} (could not decode: ${err.message || err})`, buffer: null, use: false, role: 'on', nominalRpm: 3000, gainDb: 0 });
    }
  }
  renderFiles();
});

function guessRpm(name, i) {
  // No guessing from audio here: a spread placeholder the founder edits.
  return [1000, 2600, 4200, 5800, 7400, 8200][i % 6];
}

function renderFiles() {
  const tb = $('fileTable').querySelector('tbody');
  tb.innerHTML = '';
  files.forEach((f, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td><input type="checkbox" ${f.use ? 'checked' : ''} ${f.buffer ? '' : 'disabled'}></td>
      <td title="${escapeHtml(f.name)}">${escapeHtml(f.name.length > 28 ? f.name.slice(0, 26) + '…' : f.name)}</td>
      <td>${f.buffer ? f.buffer.duration.toFixed(1) + ' s' : '-'}</td>
      <td><select><option value="idle">idle</option><option value="on">on-load</option><option value="off">off-load</option></select></td>
      <td><input type="number" min="500" max="10000" step="50" value="${f.nominalRpm}"></td>
      <td><input type="number" min="-24" max="12" step="0.5" value="${f.gainDb}"></td>
      <td><button ${f.buffer ? '' : 'disabled'}>▶</button></td>`;
    const [use, roleSel, rpm, gain, play] = [tr.querySelector('input[type=checkbox]'), tr.querySelector('select'), tr.querySelectorAll('input[type=number]')[0], tr.querySelectorAll('input[type=number]')[1], tr.querySelector('button')];
    roleSel.value = f.role;
    use.onchange = () => { f.use = use.checked; };
    roleSel.onchange = () => { f.role = roleSel.value; };
    rpm.onchange = () => { f.nominalRpm = Number(rpm.value) || 3000; };
    gain.onchange = () => { f.gainDb = Number(gain.value) || 0; };
    play.onclick = () => auditionOriginal(f);
    tb.appendChild(tr);
  });
  $('buildBank').disabled = !files.some((f) => f.buffer);
}

let audition = null;
function auditionOriginal(f) {
  ctx.resume();
  if (audition) { try { audition.stop(); } catch { /* */ } audition = null; }
  const src = ctx.createBufferSource();
  src.buffer = f.buffer;
  src.connect(sound.engineBus);
  src.start();
  audition = src;
  $('playStatus').textContent = `Playing the original recording "${f.name}" unprocessed.`;
}

$('buildBank').addEventListener('click', () => {
  const chosen = files.filter((f) => f.use && f.buffer);
  const layers = chosen.map((f, i) => ({ id: `L${i + 1}`, assetId: `local:${f.name}`, role: f.role, nominalRpm: f.nominalRpm, nominalRpmSource: 'assigned', gainDb: f.gainDb, sourceFile: f.name }));
  const next = { id: 'lab-local', label: 'Lab bank (local files)', idleRpm: 950, idleBlendRpm: 700, minRate: 0.8, maxRate: 1.25, crossfadeRpm: 1400, offLoadGainDb: -7, levelOffDb: -4, limiterDipDb: -5, masterGainDb: 0, layers };
  const problems = checkBank(next);
  if (problems.length) {
    $('bankStatus').innerHTML = `<span class="bad">${problems.join('; ')}</span>`;
    return;
  }
  const buffers = {};
  chosen.forEach((f, i) => { buffers[`L${i + 1}`] = f.buffer; });
  setBank(next, buffers);
  $('bankStatus').innerHTML = `<span class="ok">Bank built: ${layers.length} layers.</span>`;
});

$('useInstalled').addEventListener('click', async () => {
  const info = engineBankFor('nitro-xgt');
  if (!info.bank || !info.playable) {
    $('installedStatus').innerHTML = `<span class="warn">No installed bank yet: ${info.reason}.</span>`;
    return;
  }
  setBank(info.bank, null);
  $('installedStatus').textContent = 'Loading the installed bank…';
  const ok = await engine.load();
  $('installedStatus').innerHTML = ok ? '<span class="ok">Installed bank loaded.</span>' : '<span class="bad">The installed bank failed to load.</span>';
});

function setBank(next, buffers) {
  if (engine) engine.dispose();
  bank = next;
  engine = createRecordedEngine({ getContext: () => ctx, loader, bank, destination: sound.engineBus, buffers });
  if (buffers) engine.load();
  $('bankJson').value = JSON.stringify(bank, null, 2);
  applySource();
}

// ---- playback ------------------------------------------------------------------------
$('start').addEventListener('click', () => {
  ctx.resume();
  sound.unlock();
  music.unlock();
  applySource();
  $('ctxState').textContent = `audio: ${ctx.state}, ${ctx.sampleRate} Hz`;
});
$('engineSource').addEventListener('change', (e) => { engineSource = e.target.value; applySource(); });
function applySource() {
  if (!sound.started) return;
  const recorded = engineSource === 'recorded' && engine && engine.available;
  if (recorded && engine.state !== 'playing') engine.start();
  if (!recorded && engine && engine.state === 'playing') engine.stop();
  sound.setRecordedEngineActive(engineSource !== 'legacy');
  $('playStatus').textContent = engineSource === 'recorded'
    ? (recorded ? 'Recorded engine playing.' : 'Recorded engine selected, but no bank is loaded yet (load files or the installed bank).')
    : engineSource === 'legacy' ? 'Legacy engine (the game\'s current loops and oscillators) playing.' : 'Engine off.';
}
let musicOn = false;
$('musicBtn').addEventListener('click', () => {
  musicOn = !musicOn;
  music.unlock();
  music.setEnabled(musicOn);
  music.setScene('race');
  $('musicBtn').textContent = `Soundtrack: ${musicOn ? 'on' : 'off'}`;
});
$('masterVol').addEventListener('input', (e) => mixer.setLevels({ master: Number(e.target.value) }));
$('engineVol').addEventListener('input', (e) => mixer.setLevels({ engine: Number(e.target.value) }));
$('musicVol').addEventListener('input', (e) => music.setVolume(Number(e.target.value)));

// ---- manual telemetry --------------------------------------------------------------
for (const [id, key, fmt] of [['rpm', 'rpm', (v) => v.toFixed(0)], ['throttle', 'throttle', (v) => v.toFixed(2)], ['load', 'load', (v) => v.toFixed(2)]]) {
  $(id).addEventListener('input', (e) => { manual[key] = Number(e.target.value); $(`${id}Val`).textContent = fmt(manual[key]); manual.sweep = false; });
}
$('shiftUp').addEventListener('click', () => { manual.shift = 'up'; manual.shiftT = 0; });
$('shiftDown').addEventListener('click', () => { manual.shift = 'down'; manual.shiftT = 0; });
const lim = $('limiter');
lim.addEventListener('pointerdown', () => { manual.limiter = true; });
for (const ev of ['pointerup', 'pointerleave']) lim.addEventListener(ev, () => { manual.limiter = false; });
$('sweep').addEventListener('click', () => { manual.sweep = !manual.sweep; manual.throttle = 1; manual.load = 1; });

$('telemetryMode').addEventListener('change', (e) => {
  mode = e.target.value;
  $('manualControls').hidden = mode !== 'manual';
  $('modelControls').hidden = mode !== 'model';
  const b = $('modeBadge');
  b.className = `badge ${mode === 'manual' ? 'manual' : 'model'}`;
  b.textContent = mode === 'manual' ? 'MANUAL LAB TELEMETRY · not gameplay' : 'LAB DRIVE MODEL · simulated, not gameplay';
  if (mode === 'model') resetModel();
});

function manualFrame(dt) {
  if (manual.sweep) {
    manual.rpm += manual.sweepDir * 2600 * dt;
    if (manual.rpm > 8400) manual.sweepDir = -1;
    if (manual.rpm < 1000) manual.sweepDir = 1;
    manual.throttle = manual.load = manual.sweepDir > 0 ? 1 : 0;
  }
  // A simulated shift: 50 ms cut + 100 ms engage, rpm falls (up) or rises (down) by one ratio step.
  let shiftPhase = 'none';
  let clutch = 1;
  if (manual.shift) {
    manual.shiftT += dt;
    if (manual.shiftT < 0.05) { shiftPhase = 'cut'; clutch = 1 - manual.shiftT / 0.05; }
    else if (manual.shiftT < 0.15) {
      shiftPhase = 'engage';
      clutch = (manual.shiftT - 0.05) / 0.1;
      const target = manual.shift === 'up' ? manual.rpmAtShift * 0.78 : Math.min(8400, manual.rpmAtShift * 1.25);
      manual.rpm += (target - manual.rpm) * Math.min(1, dt / 0.03);
    } else { manual.shift = null; }
    if (manual.shiftT <= dt) manual.rpmAtShift = manual.rpm;
  }
  return {
    engineRpm: manual.rpm,
    idleRpm: 950,
    redlineRpm: 8500,
    engineLoad: shiftPhase === 'cut' && manual.shift === 'up' ? 0 : manual.load,
    throttle: manual.throttle,
    gear: null,
    shiftPhase,
    clutchEngagement: clutch,
    revLimiter: manual.limiter && Math.floor(performance.now() / 40) % 2 === 0,
  };
}

// ---- lab drive model: the PH.3 powertrain on a 1-D car --------------------------------
let model = null;
const keysHeld = { gas: false, brake: false };
for (const [id, key] of [['gas', 'gas'], ['brakeBtn', 'brake']]) {
  const b = $(id);
  b.addEventListener('pointerdown', () => { keysHeld[key] = true; });
  for (const ev of ['pointerup', 'pointerleave']) b.addEventListener(ev, () => { keysHeld[key] = false; });
}
$('kick').addEventListener('click', () => { if (model) model.kickUntil = performance.now() + 600; });
$('resetCar').addEventListener('click', resetModel);
$('profile').addEventListener('change', resetModel);

function resetModel() {
  const spec = specForHandling($('profile').value);
  const pt = createPowertrain(spec);
  const radii = [spec.wheels.radiusFront, spec.wheels.radiusFront, spec.wheels.radiusRear, spec.wheels.radiusRear];
  const wheels = radii.map((r) => ({ omega: 0, radius: r, slipRatio: 0, inContact: true, fMaxLongN: 0, torqueMode: true, driveTorqueNm: 0, brakeTorqueNm: 0, inertiaEff: 1 }));
  const wheelIn = radii.map((r, i) => ({ front: i < 2, load: (spec.massKg * 9.81) / 4, gripMu: spec.tyre.mu * 1.5, inContact: true }));
  model = { spec, pt, wheels, wheelIn, v: 0, kickUntil: 0, acc: 0 };
}

function stepModel(dt) {
  const m = model;
  const kick = performance.now() < m.kickUntil;
  const input = { throttle: keysHeld.gas || kick ? 1 : 0, brake: keysHeld.brake ? 1 : 0, handbrake: 0, powerScale: 1 };
  m.pt.preSolve(input, m.v, m.wheelIn, m.wheels, dt);
  // No tyre slip: the wheels roll with the car; drive / brake torques and the
  // rotating inertias act on the 1-D car (drag and rolling resistance included).
  let force = 0;
  let inertiaMass = 0;
  for (const w of m.wheels) {
    const brake = m.v > 0.05 ? w.brakeTorqueNm / w.radius : 0;
    force += w.driveTorqueNm / w.radius - brake;
    inertiaMass += w.inertiaEff / (w.radius * w.radius);
  }
  const a = m.spec.aero;
  force -= 0.5 * 1.225 * a.cdA * m.v * Math.abs(m.v) + a.rollingResistance * m.spec.massKg * 9.81 * Math.sign(m.v);
  const acc = force / (m.spec.massKg + inertiaMass);
  m.v = Math.max(0, m.v + acc * dt);
  m.acc = acc;
  for (const w of m.wheels) w.omega = m.v / w.radius;
  m.pt.postSolve(m.wheels, dt);
  const s = m.pt.state;
  $('modelReadout').textContent = `${(m.v * 3.6).toFixed(0)} km/h · ${(acc / 9.81).toFixed(2)} g · clutch ${s.clutchLocked ? 'locked' : 'slipping ' + s.clutchEngagement.toFixed(2)} · ${s.shiftPhase !== 'none' ? 'shifting ' + (s.shiftDirection > 0 ? 'up' : 'down') : ''}`;
  return {
    engineRpm: s.rpm, idleRpm: s.idleRpm, redlineRpm: s.redlineRpm, engineLoad: s.engineLoad, throttle: s.throttle,
    gear: s.gear, shiftPhase: s.shiftPhase, clutchEngagement: s.clutchEngagement, revLimiter: s.revLimiter,
  };
}

// ---- loop ------------------------------------------------------------------------------
let last = performance.now();
let acc60 = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  let f = null;
  if (mode === 'model' && model) {
    acc60 += dt;
    while (acc60 >= 1 / 60) { f = stepModel(1 / 60); acc60 -= 1 / 60; }
    f = f || model.lastFrame;
    model.lastFrame = f;
  } else {
    f = manualFrame(dt);
  }
  if (f) {
    $('tach').textContent = Math.round(f.engineRpm);
    $('tachBar').style.width = `${Math.min(100, (f.engineRpm / f.redlineRpm) * 100).toFixed(1)}%`;
    $('tachBar').style.background = f.engineRpm > f.redlineRpm * 0.94 ? 'var(--bad)' : 'var(--accent)';
    $('gearOut').textContent = f.gear == null ? '-' : f.gear < 0 ? 'R' : f.gear === 0 ? 'N' : String(f.gear);
    if (engine && engine.state === 'playing') engine.update(f, dt);
    if (sound.started && engineSource === 'legacy') {
      // Legacy engine follows road speed in the game; here the rpm stands in for it.
      sound.update({ speed: (f.engineRpm / 8500) * 1.03, maxSpeed: 1.03, nitro: false, braking: false, steering: false, onGrass: false, isRain: false, airborne: false, driftIntensity: 0, paused: false, gameOver: false });
    }
  }
  renderLayers();
  $('peakBar').style.width = `${Math.min(100, mixer.peak() * 100).toFixed(0)}%`;
  requestAnimationFrame(frame);
}

function renderLayers() {
  const tb = $('layerTable').querySelector('tbody');
  if (!engine) { tb.innerHTML = '<tr><td colspan="5" class="note">No bank loaded.</td></tr>'; return; }
  const info = engine.inspect();
  tb.innerHTML = info.layers.map((l) => `<tr><td>${escapeHtml(l.id)}</td><td>${l.role}</td><td>${l.nominalRpm}</td><td><div class="bar"><i style="width:${Math.min(100, l.gain * 100).toFixed(0)}%"></i></div></td><td>${l.rate.toFixed(3)}×</td></tr>`).join('');
  $('mixInfo').textContent = `State ${info.state} · smoothed rpm ${info.smoothedRpm.toFixed(0)} · load ${info.smoothedLoad.toFixed(2)} · shift dip ${(20 * Math.log10(Math.max(1e-3, info.shiftDip))).toFixed(1)} dB · live sources ${engine.stats.liveSources}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

const info = engineBankFor('nitro-xgt');
$('installedStatus').textContent = info.playable ? 'An installed bank is available.' : `Installed bank: ${info.reason}.`;
renderFiles();
requestAnimationFrame(frame);
