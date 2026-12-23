// PH.2: handling-profile URLs, result isolation, ramp geometry sharing,
// recorded-audio infrastructure (manifest, loader, soundtrack, engine start,
// preferences) and Legacy regression guards. Fake Web Audio objects stand in
// for the browser; assertions are about lifecycle and resource behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  resolveHandlingParams, buildHandlingUrl, nvdeStorageKeys, isLeaderboardEligible, resolvePhysicsMode,
  HANDLING_IDS, DEFAULT_HANDLING, storageKeys,
} from '../src/game/physicsMode.js';
import { saveNvdeResult, readNvdeBest, readNvdeResults } from '../src/nvde/nvdeRules.js';
import { rampLoft, rampHullPoints, rampMeshData, rampStations, resolveRampProfile, rampWidth, RAMP_PROFILE_IDS, RAMP_ENTRY_HEIGHT, RAMP_DECK_OFFSET } from '../src/config/rampGeometry.js';
import { AUDIO_ASSETS, playableAsset, chooseDerivative, manifestSummary } from '../src/audio/audioManifest.js';
import { createAudioLoader } from '../src/audio/audioLoader.js';
import { createMusicPlayer, MUSIC_SCENE_LEVELS } from '../src/audio/musicPlayer.js';
import { createStartupAudio } from '../src/audio/startupAudio.js';
import { readAudioPrefs, writeAudioPrefs, AUDIO_PREFS_KEY, AUDIO_PREF_DEFAULTS } from '../src/audio/audioPrefs.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// ---- handling profile URLs and isolation ---------------------------------------
test('handling URL: valid values select a profile, invalid ones fall back and are reported', () => {
  assert.equal(DEFAULT_HANDLING, 'nitrox', 'founder chose NitroX as the NVDE default (22 Dec 2026)');
  assert.deepEqual(resolveHandlingParams('?physics=nvde'), { id: 'nitrox', steering: 'assisted', steeringIsDefault: true, drivetrain: 'ph3', engineAudio: null, invalid: [] }); // PH.3 adds drivetrain / engineAudio
  assert.equal(resolveHandlingParams('?physics=nvde&handling=sport').id, 'sport');
  assert.equal(resolveHandlingParams('?handling=NITROX').id, 'nitrox');
  assert.equal(resolveHandlingParams('?handling=nitrox').steering, 'assisted');
  assert.equal(resolveHandlingParams('?handling=nitrox&steering=direct').steering, 'direct');
  const bad = resolveHandlingParams('?handling=<script>&steering=telepathy');
  assert.equal(bad.id, DEFAULT_HANDLING);
  assert.equal(bad.steering, 'assisted', 'an invalid steering value falls back to the default profile’s mode');
  assert.deepEqual(bad.invalid.map((x) => x.param), ['handling', 'steering']);
  assert.equal(resolveHandlingParams('%%%').id, DEFAULT_HANDLING);
  for (const id of HANDLING_IDS) {
    const url = new URL(buildHandlingUrl('https://x.test/?physics=legacy&weather=2&diag=1', id, { car: 'nitro-xgt', quality: 'LOW' }));
    assert.equal(url.searchParams.get('physics'), 'nvde');
    assert.equal(url.searchParams.get('handling'), id);
    assert.equal(url.searchParams.get('diag'), '1', 'other development parameters survive');
    assert.equal(url.searchParams.get('quality'), 'LOW');
  }
  assert.equal(new URL(buildHandlingUrl('https://x.test/', 'evil')).searchParams.get('handling'), DEFAULT_HANDLING);
});

test('experimental leaderboard isolation: every NVDE profile is ineligible and keeps its own results', () => {
  assert.equal(isLeaderboardEligible('nvde'), false);
  assert.equal(isLeaderboardEligible(resolvePhysicsMode('?physics=nvde&handling=nitrox')), false);
  const keys = HANDLING_IDS.map((id) => nvdeStorageKeys(id));
  const all = keys.flatMap((k) => [k.bestScore, k.results]);
  assert.equal(new Set(all).size, all.length, 'distinct keys per profile');
  assert.ok(!all.includes('highScore') && !all.includes(storageKeys('nvde').bestScore));
  const store = new Map([['highScore', '999']]);
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  saveNvdeResult({ score: 5000 }, storage, 'nitrox');
  saveNvdeResult({ score: 100 }, storage, 'authentic');
  assert.equal(readNvdeBest(storage, 'nitrox'), 5000);
  assert.equal(readNvdeBest(storage, 'authentic'), 100);
  assert.equal(readNvdeBest(storage), 0, 'PH.1 key untouched');
  assert.equal(store.get('highScore'), '999', 'Legacy best untouched');
  const rec = readNvdeResults(storage, 'nitrox')[0];
  assert.equal(rec.handling, 'nitrox');
  assert.equal(rec.physicsVersion, 'nvde-0.3.0-ph2');
});

test('Legacy regression: the default page resolves Legacy, ignores NVDE parameters and loads no physics or recorded audio at start-up', () => {
  assert.equal(resolvePhysicsMode('?handling=nitrox&ramps=wide'), 'legacy');
  const main = read('main.js');
  // Handling, ramps and the soundtrack are read only for NVDE / after interaction.
  assert.match(main, /const NVDE_HANDLING = IS_NVDE \? resolveHandlingParams/);
  assert.match(main, /const NVDE_RAMPS = IS_NVDE \? resolveRampProfile/);
  assert.match(main, /createRampAsset\(scene, \{ rampProfile: NVDE_RAMPS \}\)/);
  // The recorded-audio modules never import physics or NVDE code.
  for (const f of ['audioManifest.js', 'audioLoader.js', 'musicPlayer.js', 'startupAudio.js', 'audioPrefs.js']) {
    const src = read(path.join('src', 'audio', f));
    assert.doesNotMatch(src, /from\s+['"][^'"]*(physics|nvde|rapier)/i, `${f} imports physics`);
  }
  // rampAsset keeps the original Legacy wedge when no profile is given.
  const ramp = read('src/assets/rampAsset.js');
  assert.match(ramp, /if \(rampProfile\) return buildLoftRamp/);
});

// ---- ramp geometry shared by mesh and collider ----------------------------------
test('ramp geometry: collider points and mesh vertices come from the same loft for every variant', () => {
  for (const id of RAMP_PROFILE_IDS) {
    const loft = rampLoft(id, 5.4, 16, 3.0);
    const mesh = rampMeshData(id, 5.4, 16, 3.0);
    const hull = rampHullPoints(id, 5.4, 16, 3.0);
    const key = (x, y, z) => `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
    const meshSet = new Set();
    for (let i = 0; i < mesh.positions.length; i += 3) meshSet.add(key(mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]));
    for (let i = 0; i < hull.length; i += 3) assert.ok(meshSet.has(key(hull[i], hull[i + 1], hull[i + 2])), `${id}: hull point in mesh`);
    assert.ok(Math.abs(loft.lip.reduce((m, p) => Math.max(m, p[1]), 0) - (3.0 + RAMP_DECK_OFFSET)) < 1e-9, `${id}: lip height`);
    assert.ok(Math.abs(loft.entry.reduce((m, p) => Math.max(m, p[1]), -1) - RAMP_ENTRY_HEIGHT) < 1e-9, `${id}: flush entry`);
  }
  // Classic: no lead-in, same wedge as PH.1H; smooth lead-in is tangent-continuous and keeps the main slope.
  assert.equal(rampStations('classic', 16, 3).length, 2);
  const st = rampStations('smooth', 16, 3);
  const slope = (st[st.length - 1].h - st[st.length - 2].h) / (st[st.length - 2].z - st[st.length - 1].z);
  assert.ok(Math.abs(slope - (3 + RAMP_DECK_OFFSET - RAMP_ENTRY_HEIGHT) / 16) < 1e-9, 'main slope unchanged');
  for (let i = 1; i < st.length; i++) assert.ok(st[i].h > st[i - 1].h && st[i].z < st[i - 1].z, 'monotonic rise towards the lip');
  const s1 = (st[1].h - st[0].h) / (st[0].z - st[1].z);
  const s4 = (st[4].h - st[3].h) / (st[3].z - st[4].z);
  assert.ok(s1 < s4 && s4 <= slope + 1e-9, 'the slope grows through the lead-in');
  assert.equal(rampWidth('wide', 'launch', 5.4), 5.4 * 1.6);
  assert.equal(rampWidth('classic', 'launch', 5.4), 5.4);
  assert.equal(resolveRampProfile('?ramps=flared'), 'flared');
  assert.equal(resolveRampProfile('?ramps=../x'), 'smooth');
});

test('ramp mesh: every classic face points outward (closed, outward-wound surface)', () => {
  const d = rampMeshData('classic', 5.4, 16, 3);
  const P = d.positions;
  let cx = 0, cy = 0, cz = 0;
  const n = P.length / 3;
  for (let i = 0; i < n; i++) { cx += P[3 * i]; cy += P[3 * i + 1]; cz += P[3 * i + 2]; }
  cx /= n; cy /= n; cz /= n;
  for (const idx of [d.deck, d.steel]) {
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((k) => [P[3 * k], P[3 * k + 1], P[3 * k + 2]]);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      if (Math.hypot(...nn) < 1e-9) continue;
      const m = [(a[0] + b[0] + c[0]) / 3 - cx, (a[1] + b[1] + c[1]) / 3 - cy, (a[2] + b[2] + c[2]) / 3 - cz];
      assert.ok(nn[0] * m[0] + nn[1] * m[1] + nn[2] * m[2] > 0);
    }
  }
});

// ---- recorded audio: manifest and assets -------------------------------------------
test('audio manifest: integrated assets exist at their URLs with the recorded size and hash; masters and unlicensed audio are not in the repository', () => {
  const music = playableAsset('music.nitrox-racing');
  assert.ok(music, 'soundtrack integrated');
  for (const d of music.derivatives) {
    const file = path.join(root, d.url);
    assert.ok(fs.existsSync(file), d.url);
    const buf = fs.readFileSync(file);
    assert.equal(buf.length, d.bytes);
    assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), d.sha256);
    assert.ok(d.bytes > 0.5e6 && d.bytes < 2e6, `${d.url}: ${d.bytes} bytes within the 0.5-2 MB track target`);
    assert.doesNotMatch(d.url, /\.wav$/i);
  }
  assert.equal(playableAsset('startup.lamborghini'), null, 'licence pending: never requested');
  for (const d of AUDIO_ASSETS['startup.lamborghini'].derivatives) assert.ok(!fs.existsSync(path.join(root, d.url)), 'unlicensed derivative not committed');
  assert.ok(AUDIO_ASSETS['startup.lamborghini'].derivatives.every((d) => d.bytes < 600 * 1024), 'start-up derivative under the 600 KB target');
  assert.equal(playableAsset('library.muted-io-performance-cars'), null);
  // No WAV anywhere under assets/ (masters stay outside the runtime bundle).
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  assert.equal(walk(path.join(root, 'assets', 'audio')).filter((f) => /\.wav$/i.test(f)).length, 0);
  const summary = manifestSummary();
  assert.ok(summary.every((s) => typeof s.licence === 'string' && s.licence.length > 10), 'every asset documents its licence status');
});

test('audio format choice: smallest supported derivative, AAC for Safari, nothing when no codec is supported', () => {
  const music = playableAsset('music.nitrox-racing');
  assert.match(chooseDerivative(music, () => 'probably').type, /opus/);
  assert.match(chooseDerivative(music, (t) => (t.includes('mp4') ? 'maybe' : '')).type, /mp4/);
  assert.equal(chooseDerivative(music, () => ''), null);
  assert.equal(chooseDerivative(music, () => { throw new Error('x'); }), null);
});

// ---- fake Web Audio -------------------------------------------------------------------
function fakeAudio() {
  const nodes = [];
  const param = (v = 0) => ({
    value: v,
    events: [],
    setValueAtTime(x, t) { this.events.push(['set', x, t]); this.value = x; },
    linearRampToValueAtTime(x, t) { this.events.push(['ramp', x, t]); this.value = x; },
    setTargetAtTime(x, t, k) { this.events.push(['target', x, t, k]); this.value = x; },
    cancelScheduledValues(t) { this.events.push(['cancel', t]); },
  });
  const ctx = {
    currentTime: 0,
    destination: { name: 'dest' },
    decodes: 0,
    createGain() {
      const n = { kind: 'gain', gain: param(1), connected: [], disconnected: false, connect(d) { this.connected.push(d); }, disconnect() { this.disconnected = true; } };
      nodes.push(n);
      return n;
    },
    createBufferSource() {
      const n = {
        kind: 'src', buffer: null, started: null, stopped: null, connected: [], disconnected: false, onended: null,
        connect(d) { this.connected.push(d); }, disconnect() { this.disconnected = true; },
        start(when = 0, offset = 0) { this.started = { when, offset }; },
        stop(when = 0) { this.stopped = when; },
      };
      nodes.push(n);
      return n;
    },
    decodeAudioData(data, ok) { ctx.decodes += 1; const b = { duration: 60, length: data.byteLength }; ok?.(b); return Promise.resolve(b); },
  };
  return { ctx, nodes };
}
function fakeFetch(map) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    if (!(url in map)) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(map[url]) };
  };
  fn.calls = calls;
  return fn;
}
function fakeTimers() {
  const q = [];
  return {
    set: (fn, ms) => { const h = { fn, ms }; q.push(h); return h; },
    clear: (h) => { const i = q.indexOf(h); if (i >= 0) q.splice(i, 1); },
    runAll() { while (q.length) q.shift().fn(); },
    runNext() { const h = q.shift(); h?.fn(); return h; },
    get size() { return q.length; },
  };
}
const MUSIC_URL = './assets/audio/music/nitrox_racing.opus';

test('audio loader: lazy, one fetch and one decode for concurrent requests, cached, failures reported once', async () => {
  const { ctx } = fakeAudio();
  const fetchImpl = fakeFetch({ [MUSIC_URL]: 1000 });
  const logs = [];
  const loader = createAudioLoader({ getContext: () => ctx, fetchImpl, canPlayType: () => 'probably', log: (m) => logs.push(m) });
  assert.equal(fetchImpl.calls.length, 0, 'nothing fetched before a request');
  const [a, b] = await Promise.all([loader.load('music.nitrox-racing'), loader.load('music.nitrox-racing')]);
  assert.ok(a && b && a.buffer === b.buffer, 'shared decoded buffer');
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(ctx.decodes, 1);
  await loader.load('music.nitrox-racing');
  assert.equal(loader.stats.cacheHits, 1);
  // Missing / unlicensed / unsupported: null, no throw, reported, not retried.
  assert.equal(await loader.load('startup.lamborghini'), null);
  assert.equal(await loader.load('startup.lamborghini'), null);
  assert.match(loader.failureOf('startup.lamborghini'), /not integrated/);
  assert.equal(logs.filter((m) => m.includes('startup')).length, 1);
  const broken = createAudioLoader({ getContext: () => ctx, fetchImpl: fakeFetch({}), canPlayType: () => 'probably', log: () => {} });
  assert.equal(await broken.load('music.nitrox-racing'), null);
  assert.match(broken.failureOf('music.nitrox-racing'), /HTTP 404/);
  const noCodec = createAudioLoader({ getContext: () => ctx, fetchImpl, canPlayType: () => '', log: () => {} });
  assert.equal(await noCodec.load('music.nitrox-racing'), null);
  loader.dispose();
  assert.equal(loader.bufferCount, 0, 'dispose releases decoded buffers');
});

test('soundtrack: nothing before the first interaction, plays after unlock, loops by crossfade with at most two voices', async () => {
  const { ctx, nodes } = fakeAudio();
  const fetchImpl = fakeFetch({ [MUSIC_URL]: 1000 });
  const loader = createAudioLoader({ getContext: () => ctx, fetchImpl, canPlayType: () => 'probably', log: () => {} });
  const timers = fakeTimers();
  const music = createMusicPlayer({ getContext: () => ctx, loader, trackId: 'music.nitrox-racing', setTimer: timers.set, clearTimer: timers.clear, volume: 0.5 });
  music.setScene('race');
  await Promise.resolve();
  assert.equal(fetchImpl.calls.length, 0, 'autoplay compliance: no request before unlock');
  assert.equal(nodes.length, 0);
  music.unlock();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(music.state, 'playing');
  assert.equal(music.voices, 1);
  assert.ok(Math.abs(music.targetGain - 0.5 * MUSIC_SCENE_LEVELS.race) < 1e-9);
  // Loop: the crossfade starts a second voice at the restart point and fades the first out.
  for (let k = 0; k < 5; k++) {
    ctx.currentTime += 54;
    timers.runNext();
    assert.ok(music.voices <= 2, 'never more than two voices');
    const srcs = nodes.filter((n) => n.kind === 'src');
    const last = srcs[srcs.length - 1];
    assert.equal(last.started.offset, 0, 'restart point');
    assert.ok(srcs[srcs.length - 2].stopped != null, 'previous voice is stopped after the crossfade');
    // ended voices are released
    srcs[srcs.length - 2].onended?.();
  }
  assert.equal(music.stats.loops, 5);
  assert.equal(fetchImpl.calls.length, 1, 'the track is fetched once');
});

test('soundtrack: scenes ramp smoothly, volume and mute apply at once, hidden tab pauses and resumes in place, dispose releases nodes', async () => {
  const { ctx, nodes } = fakeAudio();
  const loader = createAudioLoader({ getContext: () => ctx, fetchImpl: fakeFetch({ [MUSIC_URL]: 1000 }), canPlayType: () => 'probably', log: () => {} });
  const timers = fakeTimers();
  const music = createMusicPlayer({ getContext: () => ctx, loader, trackId: 'music.nitrox-racing', setTimer: timers.set, clearTimer: timers.clear, volume: 0.8 });
  music.unlock();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  const bus = nodes.find((n) => n.kind === 'gain');
  music.setScene('pause');
  const last = bus.gain.events[bus.gain.events.length - 1];
  assert.equal(last[0], 'target', 'smooth (exponential) transition, not a jump');
  assert.ok(Math.abs(last[1] - 0.8 * MUSIC_SCENE_LEVELS.pause) < 1e-9);
  music.setVolume(0.25);
  assert.ok(Math.abs(music.targetGain - 0.25 * MUSIC_SCENE_LEVELS.pause) < 1e-9);
  ctx.currentTime = 20;
  music.setHidden(true);
  assert.equal(music.state, 'hidden');
  assert.equal(music.voices, 0);
  music.setHidden(false);
  await new Promise((r) => setTimeout(r, 0));
  const srcs = nodes.filter((n) => n.kind === 'src');
  assert.ok(Math.abs(srcs[srcs.length - 1].started.offset - 20) < 0.05, 'resumes where it stopped');
  music.setEnabled(false);
  assert.equal(music.state, 'stopped');
  assert.equal(music.targetGain, 0);
  music.setEnabled(true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(music.state, 'playing');
  music.dispose();
  assert.equal(music.state, 'disposed');
  assert.ok(bus.disconnected);
  assert.ok(nodes.filter((n) => n.kind === 'src').every((n) => n.stopped != null || n.disconnected));
  assert.equal(timers.size, 0, 'no pending loop timer after dispose');
});

test('soundtrack: a failed load leaves the game silent but working (error state, no exception)', async () => {
  const { ctx } = fakeAudio();
  const loader = createAudioLoader({ getContext: () => ctx, fetchImpl: fakeFetch({}), canPlayType: () => 'probably', log: () => {} });
  const music = createMusicPlayer({ getContext: () => ctx, loader, trackId: 'music.nitrox-racing' });
  music.unlock();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(music.state, 'error');
  assert.match(music.error, /404/);
  music.setScene('race');
  music.setVolume(1);
  music.dispose();
});

test('engine start: once per run, no overlapping ignition, idle loop ducked then restored; unavailable while the licence is pending', async () => {
  const { ctx } = fakeAudio();
  const duck = [];
  const timers = fakeTimers();
  // A loader stand-in that "has" the asset (simulates the licence being confirmed).
  const buffer = { duration: 22.2 };
  const loader = { load: async () => ({ buffer, asset: { gainDb: 0, settleSec: 3, idleBlendSec: 4 } }) };
  const st = createStartupAudio({ getContext: () => ctx, loader, assetId: 'startup.lamborghini', duck: (l, r) => duck.push([l, r]), setTimer: timers.set, clearTimer: timers.clear });
  assert.equal(await st.play(1), 'played');
  assert.equal(st.playing, true);
  assert.equal(await st.play(1), 'overlap');
  assert.deepEqual(duck[0], [0.15, 0.05], 'idle ducked under the crank and bark');
  timers.runAll();
  assert.deepEqual(duck[1], [1, 4], 'idle brought back over the blend time');
  st.stop();
  assert.equal(await st.play(1), 'repeat', 'not replayed in the same run');
  st.newRun();
  assert.equal(await st.play(2), 'played');
  st.setEnabled(false);
  assert.equal(st.playing, false);
  assert.equal(await st.play(3), 'disabled');
  // The real loader: pending licence → nothing requested, existing engine audio unchanged.
  const real = createAudioLoader({ getContext: () => ctx, fetchImpl: fakeFetch({}), canPlayType: () => 'probably', log: () => {} });
  const st2 = createStartupAudio({ getContext: () => ctx, loader: real, assetId: 'startup.lamborghini', duck: (l, r) => duck.push(['x', l, r]) });
  assert.equal(await st2.play(1), 'unavailable');
  assert.ok(!duck.some((d) => d[0] === 'x'), 'no duck when the recording is not installed');
  st.dispose();
});

test('audio preferences persist and reject invalid stored data', () => {
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  assert.deepEqual(readAudioPrefs(storage), AUDIO_PREF_DEFAULTS);
  writeAudioPrefs({ musicEnabled: false, musicVolume: 0.2 }, storage);
  assert.deepEqual(readAudioPrefs(storage), { ...AUDIO_PREF_DEFAULTS, musicEnabled: false, musicVolume: 0.2 }); // A.1 added mixer fields with defaults
  store.set(AUDIO_PREFS_KEY, '{"musicVolume": 7, "musicEnabled": "yes"}');
  assert.deepEqual(readAudioPrefs(storage), { ...AUDIO_PREF_DEFAULTS, musicVolume: 1 });
  store.set(AUDIO_PREFS_KEY, 'not json');
  assert.deepEqual(readAudioPrefs(storage), AUDIO_PREF_DEFAULTS);
  assert.deepEqual(readAudioPrefs(null), AUDIO_PREF_DEFAULTS);
});

test('the deployment excludes audio masters and the recorded audio loads only on demand', () => {
  const ignore = read('.vercelignore');
  assert.match(ignore, /audio-masters/);
  assert.match(ignore, /\*\.wav/);
  const html = read('index.html');
  assert.doesNotMatch(html, /nitrox_racing|\.m4a|\.opus/, 'no audio file referenced by the page itself');
});
