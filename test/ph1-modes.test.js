// NVDE PH.1: physics-mode selection, Legacy isolation, lazy loading and
// separation of experimental results from the Legacy best score and the
// global leaderboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  resolvePhysicsMode,
  isExplicitModeRequest,
  rulesetFor,
  isLeaderboardEligible,
  storageKeys,
  buildModeSwitchUrl,
  readComparisonParams,
  NVDE_CAR_ID,
} from '../src/game/physicsMode.js';
import { getRapierLoadStats } from '../src/physics/rapierLoader.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('mode selection: Legacy by default and for anything unknown; NVDE only when asked', () => {
  assert.equal(resolvePhysicsMode(''), 'legacy');
  assert.equal(resolvePhysicsMode('?room=ABCD'), 'legacy');
  assert.equal(resolvePhysicsMode('?physics=legacy'), 'legacy');
  assert.equal(resolvePhysicsMode('?physics=rapier'), 'legacy');
  assert.equal(resolvePhysicsMode('?physics=NVDE'), 'nvde');
  assert.equal(resolvePhysicsMode('?x=1&physics=nvde&car=nitro-xgt'), 'nvde');
  assert.equal(isExplicitModeRequest(''), false);
  assert.equal(isExplicitModeRequest('?physics=legacy'), true);
});

test('rulesets are distinct and only Legacy may reach the global leaderboard', () => {
  assert.notEqual(rulesetFor('nvde').id, rulesetFor('legacy').id);
  assert.equal(rulesetFor('nvde').id, 'nvde-ph1-experimental');
  assert.equal(isLeaderboardEligible('legacy'), true);
  assert.equal(isLeaderboardEligible('nvde'), false);
  assert.equal(isLeaderboardEligible('anything-else'), true, 'unknown resolves to Legacy rules');
});

test('saved results: NVDE never reads or writes the Legacy best score', async () => {
  const legacyKeys = storageKeys('legacy');
  const nvdeKeys = storageKeys('nvde');
  assert.equal(legacyKeys.bestScore, 'highScore');
  assert.notEqual(nvdeKeys.bestScore, 'highScore');
  const store = new Map([['highScore', '4321']]);
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const { saveNvdeResult, readNvdeBest, readNvdeResults } = await import('../src/nvde/nvdeRules.js');
  for (let i = 0; i < 25; i++) saveNvdeResult({ score: 1000 + i, distanceKm: 1 }, storage);
  assert.equal(store.get('highScore'), '4321', 'Legacy best score untouched');
  assert.equal(readNvdeBest(storage), 1024);
  const results = readNvdeResults(storage);
  assert.equal(results.length, 20, 'keeps the last 20');
  assert.ok(results.every((r) => r.rulesetId === 'nvde-ph1-experimental' && r.physicsVersion === 'nvde-0.2.0-ph1'));
  assert.deepEqual([...store.keys()].sort(), ['highScore', nvdeKeys.bestScore, nvdeKeys.results].sort());
});

test('NVDE scoring is driven by the simulated distance, air time and slip', async () => {
  const { createNvdeScore, NVDE_SCORE } = await import('../src/nvde/nvdeRules.js');
  const sc = createNvdeScore();
  const tel = { wheelInContact: [true, true, true, true], wheelSlipAngle: [0, 0, 0, 0] };
  sc.step({ distanceM: 100, airborne: false, speedMs: 30 }, tel);
  assert.equal(Math.round(sc.total), 100);
  assert.equal(sc.landing(0.2), 0, 'no bonus below the minimum air time');
  assert.equal(sc.landing(1.5), 1.5 * NVDE_SCORE.airBonusPerSec);
  tel.wheelSlipAngle = [0, 0, 0.3, 0.3];
  sc.step({ distanceM: 140, airborne: false, speedMs: 30 }, tel);
  assert.ok(sc.drifting);
  tel.wheelSlipAngle = [0, 0, 0, 0];
  const banked = sc.step({ distanceM: 150, airborne: false, speedMs: 30 }, tel);
  assert.equal(banked, 80, '2 points per metre slid (40 m)');
});

test('comparison links keep car, weather and quality and switch only the mode', () => {
  const url = buildModeSwitchUrl('https://example.test/game/?physics=nvde&room=X', 'legacy', { car: NVDE_CAR_ID, weather: 3, quality: 'LOW' });
  const u = new URL(url);
  assert.equal(u.searchParams.get('physics'), 'legacy');
  assert.equal(u.searchParams.get('car'), 'nitro-xgt');
  assert.equal(u.searchParams.get('weather'), '3');
  assert.equal(u.searchParams.get('quality'), 'LOW');
  assert.equal(u.searchParams.get('room'), 'X');
  assert.deepEqual(readComparisonParams(u.search), { car: 'nitro-xgt', weather: 3, quality: 'LOW' });
  assert.deepEqual(readComparisonParams('?car=<script>&weather=x&quality=bad!'), { car: null, weather: null, quality: null });
});

test('lazy loading: importing the NVDE game layer does not load Rapier', async () => {
  const mod = await import('../src/nvde/nvdeGame.js');
  assert.equal(typeof mod.createNvdeGame, 'function');
  assert.equal(getRapierLoadStats(), null, 'Rapier is only loaded when an NVDE game is created');
});

test('Legacy regression guard: the Legacy racing step is byte-identical to the PH.0 base (upstream 9493ddc)', () => {
  const src = read('main.js');
  const start = src.indexOf('function stepSimulation(isLastStep) {');
  const end = src.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start);
  const sha = crypto.createHash('sha256').update(src.slice(start, end + 2)).digest('hex');
  assert.equal(sha, '0e556e550efa6709b2f89dde93c2b760e1f6d5b3278502d20c1774143cd98f29');
});

test('Legacy keeps its constants and ramp logic; NVDE code paths are gated by IS_NVDE', () => {
  const src = read('main.js');
  for (const c of ['const WORLD_SPEED_MULT = 4.2;', 'const DIST_PER_SPEED_STEP = 0.0042;', 'const GRAVITY = 26.0;']) {
    assert.ok(src.includes(c), `${c} unchanged`);
  }
  // The racing loop picks the NVDE step only for an active NVDE run.
  assert.match(src, /const nvdeRun = IS_NVDE && nvdeGame && nvdeGame\.runActive;/);
  assert.match(src, /if \(nvdeRun\) stepSimulationNvde\(i === steps - 1\);\s*else stepSimulation\(i === steps - 1\);/);
  // Legacy best-score writes go through one function that is a no-op in NVDE.
  assert.equal((src.match(/localStorage\.setItem\('highScore'/g) || []).length, 1);
  // PH.1H: benchmark runs never save a score either.
  assert.match(src, /function saveLegacyBestScore\(value\) \{\s*if \(IS_NVDE \|\| BENCHMARK_REQUESTED\) return;/);
});

test('NVDE never submits scores anywhere', () => {
  for (const f of fs.readdirSync(path.join(root, 'src', 'nvde'))) {
    const src = read(path.join('src', 'nvde', f));
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|api\/scores/i, `${f}`);
    assert.doesNotMatch(src, /from\s*['"][^'"]*(leaderboard|multiplayer|firebase|peerjs)/i, `${f} imports a network module`);
  }
  // The NVDE step in main.js does not call any network or multiplayer send.
  const src = read('main.js');
  const start = src.indexOf('function stepSimulationNvde(isLastStep) {');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  assert.doesNotMatch(body, /fetch\(|mpClient\.|sendRaceState|api\/scores/);
});

test('NVDE runs never pass through finishRace() (where Legacy result / leaderboard hooks live)', () => {
  const src = read('main.js');
  const nvdeStart = src.indexOf('// NVDE PH.1: EXPERIMENTAL RIGID-BODY PHYSICS ON THE REAL HIGHWAY');
  const nvdeEnd = src.indexOf("window.addEventListener('resize', resize);");
  const nvdeSection = src.slice(nvdeStart, nvdeEnd);
  assert.ok(nvdeSection.length > 1000);
  assert.doesNotMatch(nvdeSection, /\bfinishRace\(/, 'the NVDE section ends runs with finishNvdeRun()');
  assert.doesNotMatch(nvdeSection, /handlePlayerCrash\(/, 'NVDE collisions are physical, not the Legacy wreck path');
  const step = src.slice(src.indexOf('function stepSimulationNvde('), src.indexOf('function presentNvdeFrame('));
  assert.doesNotMatch(step, /finishRace\(|handlePlayerCrash\(/);
});
