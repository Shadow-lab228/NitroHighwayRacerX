import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BONUS_UNIT_POINTS,
  CONTINUOUS_CEILING_PTS_PER_SEC,
  createRunTracker,
  buildSubmission,
  checkPlausibility,
  validatePlayerName,
  envModeIdFromName,
  rankEntries,
  mergeEntries,
  createMockSeedEntries,
  createMockLeaderboardApi,
  createLeaderboardApi,
} from '../src/game/leaderboard.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

/** A fully honest hyperion run: 600 s, continuous at 700 pts/sec (below the 939 ceiling). */
function honestPayload(over = {}) {
  const tracker = createRunTracker();
  tracker.addContinuous(700 * 600);
  tracker.observeSpeedKmh(438);
  for (let i = 0; i < 4; i++) tracker.recordBonus('boostPad');
  for (let i = 0; i < 6; i++) tracker.recordBonus('nitroPickup');
  for (let i = 0; i < 3; i++) tracker.recordBonus('barrel');
  for (let i = 0; i < 2; i++) tracker.recordBonus('barrier');
  tracker.recordBonus('airTime', 9800 / 5);
  tracker.recordBonus('airTime', 9800 / 5);
  tracker.recordBonus('airTime', 9800 / 5);
  tracker.recordBonus('airTime', 9800 / 5);
  tracker.recordBonus('airTime', 9800 / 5);
  tracker.recordBonus('drift', 1500);
  const snap = tracker.snapshot();
  const score = snap.continuousScore + snap.ledgerTotal;
  return buildSubmission({
    playerName: 'TestRacer',
    score,
    distanceKm: 42.318,
    durationMs: 612000,
    carId: 'hyperion-450',
    envMode: 'sunny-afternoon',
    trackerSnapshot: snap,
    clientRunId: 'run-test-1',
    finishedAt: new Date(NOW - 60000).toISOString(),
    ...over,
  });
}

// --------------------------------------------------------------------------
// Run tracker + ledger reconciliation
// --------------------------------------------------------------------------

test('tracker reconciles exactly: continuous + ledger total == awarded score', () => {
  const tracker = createRunTracker();
  let score = 0;
  const gain = 123.4;
  score += gain; tracker.addContinuous(gain);
  score += 600; tracker.recordBonus('boostPad');
  score += 350; tracker.recordBonus('nitroPickup');
  score += 1400; tracker.recordBonus('airTime', 1400);
  score += 733; tracker.recordBonus('drift', 733);
  const snap = tracker.snapshot();
  assert.equal(snap.continuousScore + snap.ledgerTotal, Math.floor(score));
});

test('tracker uses fixed unit values when amount is omitted', () => {
  const tracker = createRunTracker();
  tracker.recordBonus('boostPad');
  tracker.recordBonus('boostPad');
  tracker.recordBonus('barrel');
  const snap = tracker.snapshot();
  assert.deepEqual(snap.bonusLedger, [
    { type: 'boostPad', count: 2, points: 2 * BONUS_UNIT_POINTS.boostPad },
    { type: 'barrel', count: 1, points: BONUS_UNIT_POINTS.barrel },
  ]);
});

test('tracker omits zero-count types and keeps canonical order', () => {
  const tracker = createRunTracker();
  tracker.recordBonus('drift', 500);
  tracker.recordBonus('boostPad');
  const types = tracker.snapshot().bonusLedger.map((e) => e.type);
  assert.deepEqual(types, ['boostPad', 'drift']);
});

test('tracker rejects unknown types and negative amounts', () => {
  const tracker = createRunTracker();
  assert.equal(tracker.recordBonus('takedown', 1500), false); // MP bonus is excluded from v1
  assert.equal(tracker.recordBonus('drift', -5), false);
  assert.equal(tracker.snapshot().ledgerTotal, 0);
});

test('tracker reset clears everything and peak speed tracks the max', () => {
  const tracker = createRunTracker();
  tracker.addContinuous(100);
  tracker.observeSpeedKmh(200);
  tracker.observeSpeedKmh(150);
  assert.equal(tracker.snapshot().peakSpeedKmh, 200);
  tracker.reset();
  const snap = tracker.snapshot();
  assert.equal(snap.continuousScore, 0);
  assert.equal(snap.peakSpeedKmh, 0);
  assert.deepEqual(snap.bonusLedger, []);
});

// --------------------------------------------------------------------------
// Payload shape
// --------------------------------------------------------------------------

test('buildSubmission emits the exact contract v1 shape', () => {
  const p = honestPayload();
  assert.deepEqual(Object.keys(p), [
    'version', 'playerName', 'score', 'distanceKm', 'durationMs', 'carId',
    'envMode', 'peakSpeedKmh', 'bonusLedger', 'continuousScore', 'clientRunId', 'finishedAt',
  ]);
  assert.equal(p.version, 1);
  assert.equal(p.continuousScore + p.bonusLedger.reduce((s, e) => s + e.points, 0), p.score);
  const air = p.bonusLedger.find((e) => e.type === 'airTime');
  assert.deepEqual(air, { type: 'airTime', count: 5, points: 9800 });
});

// --------------------------------------------------------------------------
// Plausibility mirror
// --------------------------------------------------------------------------

test('honest payload passes the mirror', () => {
  assert.deepEqual(checkPlausibility(honestPayload(), NOW), { ok: true });
});

test('continuous score at exactly the 939 pts/sec ceiling passes', () => {
  const durationMs = 600000;
  const continuous = Math.floor(CONTINUOUS_CEILING_PTS_PER_SEC * (durationMs / 1000));
  const manual = { ...honestPayload(), score: continuous, distanceKm: 60, durationMs, bonusLedger: [], continuousScore: continuous, peakSpeedKmh: 450 };
  assert.deepEqual(checkPlausibility(manual, NOW), { ok: true });
});

test('score implying more than 1100 continuous pts/sec is rejected', () => {
  const durationMs = 60000;
  const continuous = 1101 * 60; // just past the server rate cap
  const manual = { ...honestPayload(), score: continuous, durationMs, distanceKm: 5, bonusLedger: [], continuousScore: continuous };
  const res = checkPlausibility(manual, NOW);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'score_rate');
});

test('lazy 999,999 fake in a short run is rejected', () => {
  const manual = { ...honestPayload(), score: 999999, durationMs: 30000, distanceKm: 2, bonusLedger: [], continuousScore: 999999 };
  assert.equal(checkPlausibility(manual, NOW).ok, false);
});

test('reconciliation beyond ±1% is rejected; within ±1% passes', () => {
  const base = honestPayload();
  const off = { ...base, score: base.score + Math.ceil(base.score * 0.05) };
  assert.equal(checkPlausibility(off, NOW).reason, 'score_mismatch');
  const within = { ...base, score: base.score + Math.floor(base.score * 0.005) };
  assert.deepEqual(checkPlausibility(within, NOW), { ok: true });
});

test('fixed-ledger arithmetic must equal count × unit value', () => {
  const base = honestPayload();
  // Inflate the boostPad points by 600 and absorb it into continuousScore so
  // reconciliation still holds — the arithmetic check is what must trip.
  const ledger = base.bonusLedger.map((e) => (e.type === 'boostPad' ? { ...e, points: e.points + 600 } : e));
  const ledgerTotal = ledger.reduce((s, e) => s + e.points, 0);
  const bad = { ...base, bonusLedger: ledger, continuousScore: base.score - ledgerTotal, score: base.score };
  assert.equal(checkPlausibility(bad, NOW).reason, 'ledger_arithmetic');
});

test('airTime points above count × 5600 cap are rejected', () => {
  const base = honestPayload();
  const ledger = base.bonusLedger.map((e) => (e.type === 'airTime' ? { type: 'airTime', count: 1, points: 5601 } : e));
  const total = ledger.reduce((s, e) => s + e.points, 0);
  const manual = { ...base, bonusLedger: ledger, score: base.continuousScore + total, continuousScore: base.continuousScore };
  assert.equal(checkPlausibility(manual, NOW).reason, 'ledger_airtime_cap');
});

test('peak speed above the car cap + 5 is rejected; at the cap passes', () => {
  const base = honestPayload();
  assert.equal(checkPlausibility({ ...base, peakSpeedKmh: 456 }, NOW).reason, 'peak_speed');
  assert.deepEqual(checkPlausibility({ ...base, peakSpeedKmh: 455 }, NOW), { ok: true });
  // Same 400 km/h peak is fine in a hyperion but impossible in an apex-rs (cap 320).
  assert.equal(checkPlausibility({ ...base, carId: 'apex-rs', peakSpeedKmh: 400 }, NOW).reason, 'peak_speed');
});

test('distance faster than 450 km/h sustained is rejected', () => {
  const base = honestPayload();
  const manual = { ...base, distanceKm: (base.durationMs / 1000) * 0.125 + 1 };
  assert.equal(checkPlausibility(manual, NOW).reason, 'distance_rate');
});

test('too-short runs and future finishes are rejected', () => {
  const base = honestPayload();
  assert.equal(checkPlausibility({ ...base, durationMs: 5000 }, NOW).reason, 'duration_too_short');
  assert.equal(
    checkPlausibility({ ...base, finishedAt: new Date(NOW + 3600000).toISOString() }, NOW).reason,
    'finished_in_future',
  );
});

test('unknown ledger types (e.g. MP takedown) are rejected', () => {
  const base = honestPayload();
  const manual = { ...base, bonusLedger: [...base.bonusLedger, { type: 'takedown', count: 1, points: 1500 }], score: base.score + 1500 };
  assert.equal(checkPlausibility(manual, NOW).reason, 'ledger_unknown_type');
});

// --------------------------------------------------------------------------
// Names + env slugs
// --------------------------------------------------------------------------

test('validatePlayerName trims and enforces 1–20 chars', () => {
  assert.deepEqual(validatePlayerName('  Abe  '), { ok: true, value: 'Abe' });
  assert.equal(validatePlayerName('   ').ok, false);
  assert.equal(validatePlayerName('x'.repeat(20)).ok, true);
  assert.equal(validatePlayerName('x'.repeat(21)).ok, false);
  assert.equal(validatePlayerName(null).ok, false);
});

test('envModeIdFromName slugifies display names', () => {
  assert.equal(envModeIdFromName('☀ SUNNY AFTERNOON'), 'sunny-afternoon');
  assert.equal(envModeIdFromName('🌧 RAINY NIGHT'), 'rainy-night');
  assert.equal(envModeIdFromName(''), 'unknown');
});

// --------------------------------------------------------------------------
// Ranking + merge
// --------------------------------------------------------------------------

test('rankEntries sorts by score desc, earliest finish wins ties, assigns ranks', () => {
  const entries = [
    { playerName: 'B', score: 100, finishedAt: '2026-12-20T10:00:00.000Z' },
    { playerName: 'A', score: 200, finishedAt: '2026-12-20T11:00:00.000Z' },
    { playerName: 'C', score: 100, finishedAt: '2026-12-20T09:00:00.000Z' },
  ];
  const ranked = rankEntries(entries);
  assert.deepEqual(ranked.map((e) => [e.rank, e.playerName]), [[1, 'A'], [2, 'C'], [3, 'B']]);
  assert.equal(rankEntries(entries, 2).length, 2);
});

test('mergeEntries dedupes by clientRunId and ranks the union', () => {
  const local = [{ playerName: 'Me', score: 500, clientRunId: 'r1', finishedAt: '2026-12-21T10:00:00.000Z' }];
  const remote = [
    { playerName: 'Me', score: 500, clientRunId: 'r1', finishedAt: '2026-12-21T10:00:00.000Z' },
    { playerName: 'Pro', score: 900, clientRunId: 'r2', finishedAt: '2026-12-21T09:00:00.000Z' },
  ];
  const merged = mergeEntries(local, remote);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.map((e) => e.playerName), ['Pro', 'Me']);
});

// --------------------------------------------------------------------------
// Mock API
// --------------------------------------------------------------------------

test('mock seeds are all flagged mock and ranked', async () => {
  const api = createMockLeaderboardApi({ storage: memoryStorage(), now: () => NOW });
  const res = await api.fetchScores({ limit: 50, carId: 'all' });
  assert.equal(res.status, 200);
  assert.ok(res.body.entries.length >= 5);
  assert.ok(res.body.entries.every((e) => e.mock === true));
  assert.equal(res.body.entries[0].rank, 1);
  for (let i = 1; i < res.body.entries.length; i++) {
    assert.ok(res.body.entries[i - 1].score >= res.body.entries[i].score);
  }
});

test('mock seed entries carry the contract GET fields only', () => {
  const seeds = createMockSeedEntries(NOW);
  for (const s of seeds) {
    assert.deepEqual(
      Object.keys(s).sort(),
      ['carId', 'clientRunId', 'distanceKm', 'finishedAt', 'mock', 'playerName', 'score', 'scoreId'].sort(),
    );
  }
});

test('mock submit accepts an honest run and returns 201 + rank', async () => {
  const api = createMockLeaderboardApi({ storage: memoryStorage(), now: () => NOW });
  const res = await api.submitScore(honestPayload());
  assert.equal(res.status, 201);
  assert.equal(typeof res.body.scoreId, 'string');
  assert.ok(res.body.rank >= 1);
  const board = await api.fetchScores({});
  const mine = board.body.entries.find((e) => e.playerName === 'TestRacer');
  assert.ok(mine);
  assert.equal(mine.mock, false);
  assert.equal(mine.rank, res.body.rank);
});

test('mock submit is idempotent: same clientRunId twice = one entry, same scoreId', async () => {
  const storage = memoryStorage();
  const api = createMockLeaderboardApi({ storage, now: () => NOW });
  const payload = honestPayload();
  const first = await api.submitScore(payload);
  const second = await api.submitScore(payload);
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.scoreId, first.body.scoreId);
  const board = await api.fetchScores({});
  assert.equal(board.body.entries.filter((e) => e.playerName === 'TestRacer').length, 1);
});

test('mock submit rejects an implausible run with 422 and stores nothing', async () => {
  const api = createMockLeaderboardApi({ storage: memoryStorage(), now: () => NOW });
  const fake = { ...honestPayload(), score: 999999, continuousScore: 999999, bonusLedger: [] };
  const res = await api.submitScore(fake);
  assert.equal(res.status, 422);
  assert.equal(res.body.error, 'implausible');
  const board = await api.fetchScores({});
  assert.equal(board.body.entries.filter((e) => e.playerName === 'TestRacer').length, 0);
});

test('mock fetchScores honours limit and carId filter', async () => {
  const api = createMockLeaderboardApi({ storage: memoryStorage(), now: () => NOW });
  const limited = await api.fetchScores({ limit: 2 });
  assert.equal(limited.body.entries.length, 2);
  const apexOnly = await api.fetchScores({ carId: 'apex-rs' });
  assert.ok(apexOnly.body.entries.length >= 1);
  assert.ok(apexOnly.body.entries.every((e) => e.carId === 'apex-rs'));
});

test('mock board persists across api instances sharing storage', async () => {
  const storage = memoryStorage();
  const api1 = createMockLeaderboardApi({ storage, now: () => NOW });
  await api1.submitScore(honestPayload());
  const api2 = createMockLeaderboardApi({ storage, now: () => NOW });
  const board = await api2.fetchScores({});
  assert.equal(board.body.entries.filter((e) => e.playerName === 'TestRacer').length, 1);
});

test('an explicitly emptied board stays empty (no reseed)', async () => {
  const storage = memoryStorage();
  storage.setItem('nhrx.mockLeaderboard.v1', '[]');
  const api = createMockLeaderboardApi({ storage, now: () => NOW });
  const board = await api.fetchScores({});
  assert.deepEqual(board.body.entries, []);
});

test('factory returns the mock while useMock is on, even with a baseUrl set later', () => {
  const api = createLeaderboardApi({ storage: memoryStorage(), config: { baseUrl: '', useMock: true } });
  assert.equal(api.isMock, true);
});
