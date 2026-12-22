import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BONUS_UNIT_POINTS,
  CAR_BOOST_MAX_KMH,
  LEADERBOARD_CAPABILITIES,
  addRunToHistory,
  buildBoardViewModel,
  checkPlausibility,
  classifySubmitResponse,
  createRunTracker,
  createSubmitGate,
  derivePersonalRecords,
  entryMatchKey,
  envModeIdFromName,
  generateRunId,
  isFinalSubmissionState,
  isRetryableSubmissionState,
  nextRequestLimit,
  normalizeScoresResponse,
  ownEntryKeys,
  parseRunHistory,
  rankImprovement,
  rejectionCategory,
  sanitizeDisplayName,
  summarizeRunResult,
  updateRunSubmission,
  validatePlayerName,
} from '../src/game/leaderboard.js';
import { CAR_ROSTER } from '../src/config/cars.js';
import { NOW, honestPayload } from './helpers/leaderboardFixtures.js';

// ---------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------

test('tracker reconciles exactly: continuous + ledger total == awarded score', () => {
  const t = createRunTracker();
  let score = 0;
  const add = (n) => { score += n; t.addContinuous(n); };
  const bonus = (type, n) => { score += n ?? BONUS_UNIT_POINTS[type]; t.recordBonus(type, n); };
  for (let i = 0; i < 300; i++) add(10.37);
  bonus('boostPad'); bonus('nitroPickup'); bonus('airTime', 1820); bonus('drift', 433);
  const s = t.snapshot();
  assert.ok(Math.abs(s.continuousScore + s.ledgerTotal - Math.floor(score)) <= 1);
});

test('tracker uses fixed unit values, canonical order, omits zero counts', () => {
  const t = createRunTracker();
  t.recordBonus('drift', 100);
  t.recordBonus('barrier');
  t.recordBonus('boostPad');
  t.recordBonus('boostPad');
  assert.deepEqual(t.snapshot().bonusLedger, [
    { type: 'boostPad', count: 2, points: 1200 },
    { type: 'barrier', count: 1, points: 200 },
    { type: 'drift', count: 1, points: 100 },
  ]);
});

test('tracker rejects unknown types, negative and non-finite amounts', () => {
  const t = createRunTracker();
  assert.equal(t.recordBonus('takedown', 1500), false);
  assert.equal(t.recordBonus('drift', -5), false);
  assert.equal(t.recordBonus('airTime', NaN), false);
  t.addContinuous(-10);
  t.addContinuous(Infinity);
  assert.equal(t.snapshot().continuousScore, 0);
  assert.equal(t.snapshot().bonusLedger.length, 0);
});

test('tracker integrates simulated time per fixed step and reset clears everything', () => {
  const t = createRunTracker();
  for (let i = 0; i < 600; i++) t.addSimulatedTime(1 / 60);
  t.observeSpeedKmh(300);
  t.observeSpeedKmh(250);
  assert.equal(t.snapshot().simulatedMs, 10_000);
  assert.equal(t.snapshot().peakSpeedKmh, 300);
  t.reset();
  assert.deepEqual(t.snapshot(), { bonusLedger: [], continuousScore: 0, peakSpeedKmh: 0, ledgerTotal: 0, simulatedMs: 0 });
});

test('client car caps mirror the game roster exactly', () => {
  const roster = Object.fromEntries(CAR_ROSTER.map((c) => [c.id, c.boostMaxKMH]));
  assert.deepEqual({ ...CAR_BOOST_MAX_KMH }, roster);
});

// ---------------------------------------------------------------------------
// Payload + guardrails
// ---------------------------------------------------------------------------

test('buildSubmission emits the exact contract v1 shape', () => {
  const p = honestPayload();
  assert.deepEqual(Object.keys(p).sort(), [
    'bonusLedger', 'carId', 'clientRunId', 'continuousScore', 'distanceKm', 'durationMs',
    'envMode', 'finishedAt', 'peakSpeedKmh', 'playerName', 'score', 'version',
  ]);
  assert.equal(p.version, 1);
  assert.equal(p.finishedAt, new Date(NOW - 30_000).toISOString());
});

test('honest payload passes the client guardrails', () => {
  assert.deepEqual(checkPlausibility(honestPayload(), NOW), { ok: true });
});

test('invalid / malformed scores are refused before sending', () => {
  const cases = [
    [{ score: -1 }, 'negative_score'],
    [{ score: NaN }, 'non_finite_score'],
    [{ score: Infinity }, 'non_finite_score'],
    [{ distanceKm: '12' }, 'non_finite_distanceKm'],
    [{ continuousScore: null }, 'non_finite_continuousScore'],
    [{ peakSpeedKmh: -3 }, 'negative_peakSpeedKmh'],
    [{ version: 2 }, 'version'],
    [{ clientRunId: 'short' }, 'run_id'],
    [{ clientRunId: 'bad id with spaces!!' }, 'run_id'],
    [{ carId: 'tank-9000' }, 'car'],
    [{ envMode: '' }, 'env_mode'],
    [{ playerName: '' }, 'name'],
    [{ playerName: '<script>' }, 'name'],
    [{ finishedAt: 'yesterday' }, 'finished_at'],
  ];
  for (const [over, reason] of cases) {
    assert.deepEqual(checkPlausibility(honestPayload(over), NOW), { ok: false, reason }, JSON.stringify(over));
  }
  assert.equal(checkPlausibility(null, NOW).ok, false);
  assert.equal(checkPlausibility([], NOW).ok, false);
});

test('impossible gameplay metrics are refused', () => {
  assert.equal(checkPlausibility(honestPayload({ score: 999_999, continuousScore: 999_999 - 15_350, durationMs: 60_000, distanceKm: 6 }), NOW).reason, 'score_rate');
  assert.equal(checkPlausibility(honestPayload({ distanceKm: 120 }), NOW).reason, 'distance_rate');
  assert.equal(checkPlausibility(honestPayload({ peakSpeedKmh: 456 }), NOW).reason, 'peak_speed');
  assert.equal(checkPlausibility(honestPayload({ peakSpeedKmh: 455 }), NOW).ok, true);
  assert.equal(checkPlausibility(honestPayload({ durationMs: 9_999 }), NOW).reason, 'duration_too_short');
  assert.equal(checkPlausibility(honestPayload({ finishedAt: new Date(NOW + 10 * 60_000).toISOString() }), NOW).reason, 'finished_in_future');
});

test('client-side score manipulation is caught by the decomposition check', () => {
  const p = honestPayload();
  assert.equal(checkPlausibility({ ...p, score: p.score + 50_000 }, NOW).reason, 'score_mismatch');
  const tampered = honestPayload();
  tampered.bonusLedger[0] = { ...tampered.bonusLedger[0], points: 99_999 };
  assert.equal(checkPlausibility(tampered, NOW).reason, 'ledger_arithmetic');
  const dup = honestPayload();
  dup.bonusLedger.push({ ...dup.bonusLedger[0] });
  assert.equal(checkPlausibility(dup, NOW).reason, 'ledger_duplicate_type');
  const mp = honestPayload();
  mp.bonusLedger.push({ type: 'takedown', count: 1, points: 1500 });
  assert.equal(checkPlausibility(mp, NOW).reason, 'ledger_unknown_type');
});

test('player names: trimmed, collapsed, 1–20 chars, no control chars or angle brackets', () => {
  assert.deepEqual(validatePlayerName('  Speed   King '), { ok: true, value: 'Speed King' });
  assert.equal(validatePlayerName('').reason, 'empty');
  assert.equal(validatePlayerName('x'.repeat(21)).reason, 'too_long');
  assert.equal(validatePlayerName('a<b').reason, 'characters');
  assert.equal(validatePlayerName('tab\u0007bell').reason, 'characters');
  assert.equal(validatePlayerName('Ünïcødé 🏎').ok, true);
});

test('untrusted display names from the server are neutralised', () => {
  assert.equal(sanitizeDisplayName('\u202Eevil\u202C name'), 'evil name');
  assert.equal(sanitizeDisplayName('a'.repeat(50)).length, 20);
  assert.equal(sanitizeDisplayName('   '), 'Racer');
  assert.equal(sanitizeDisplayName('<img src=x>'), '<img src=x>'); // rendered via textContent, never HTML
});

test('generateRunId satisfies the backend clientRunId pattern', () => {
  for (let i = 0; i < 20; i++) assert.match(generateRunId(), /^[a-zA-Z0-9_-]{8,80}$/);
});

test('envModeIdFromName slugifies display names', () => {
  assert.equal(envModeIdFromName('☀ SUNNY AFTERNOON'), 'sunny-afternoon');
  assert.equal(envModeIdFromName(''), 'unknown');
});

// ---------------------------------------------------------------------------
// Response handling
// ---------------------------------------------------------------------------

const entry = (rank, score, over = {}) => ({
  rank, playerName: `P${rank}`, score, distanceKm: 10 + rank, carId: 'apex-rs',
  finishedAt: `2026-12-2${rank % 3}T10:00:00.000Z`, ...over,
});

test('normalizeScoresResponse keeps server rank order and drops malformed rows', () => {
  const res = normalizeScoresResponse({
    carId: 'all',
    entries: [
      entry(2, 900), entry(1, 1000),
      { ...entry(3, 800), score: 'NaN' },
      { ...entry(4, 700), score: -5 },
      { ...entry(5, 600), finishedAt: 'never' },
      { ...entry(6, 500), rank: 0 },
      entry(7, 400), entry(7, 300),
      null, 42,
    ],
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.entries.map((e) => e.rank), [1, 2, 7]);
  assert.equal(res.dropped, 7);
});

test('normalizeScoresResponse rejects malformed envelopes', () => {
  for (const body of [undefined, null, 'oops', [], {}, { entries: 'x' }]) {
    assert.equal(normalizeScoresResponse(body).ok, false);
  }
  assert.deepEqual(normalizeScoresResponse({ entries: [] }).entries, []);
});

test('classifySubmitResponse maps every contract status', () => {
  assert.deepEqual(classifySubmitResponse(201, { rank: 4, scoreId: 's1' }), { state: 'accepted', rank: 4, scoreId: 's1' });
  assert.deepEqual(classifySubmitResponse(200, { rank: 4, scoreId: 's1', duplicate: true }), { state: 'duplicate', rank: 4, scoreId: 's1' });
  assert.equal(classifySubmitResponse(202, { scoreId: 's2' }).state, 'pending');
  assert.deepEqual(classifySubmitResponse(422, { error: 'implausible', reason: 'distanceKm exceeds speed ceiling' }), { state: 'rejected', category: 'unverified' });
  assert.equal(classifySubmitResponse(422, { reason: 'playerName blocked by profanity filter' }).category, 'name_blocked');
  assert.equal(classifySubmitResponse(422, { reason: 'playerName must be 1-20 characters' }).category, 'name');
  assert.equal(classifySubmitResponse(429, { error: 'rate_limited' }).state, 'rate_limited');
  assert.equal(classifySubmitResponse(500, { error: 'internal_error' }).state, 'unavailable');
  assert.equal(classifySubmitResponse(503, undefined).state, 'unavailable');
  assert.equal(classifySubmitResponse(201, { rank: 1 }).state, 'malformed');
  assert.equal(classifySubmitResponse(201, 'not json').state, 'malformed');
});

test('final vs retryable submission states', () => {
  for (const s of ['accepted', 'duplicate', 'pending', 'rejected']) assert.equal(isFinalSubmissionState(s), true);
  for (const s of ['offline', 'unavailable']) assert.equal(isRetryableSubmissionState(s), true);
  assert.equal(isFinalSubmissionState('rate_limited'), false);
  assert.equal(rejectionCategory(undefined), 'unverified');
});

test('submit gate throttles double-taps and bursts', () => {
  let t = 0;
  const gate = createSubmitGate({ minIntervalMs: 4000, maxPerMinute: 3, now: () => t });
  assert.equal(gate.tryAcquire().ok, true);
  assert.equal(gate.tryAcquire().ok, false);
  t = 5000; assert.equal(gate.tryAcquire().ok, true);
  t = 10000; assert.equal(gate.tryAcquire().ok, true);
  t = 15000;
  const blocked = gate.tryAcquire();
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryInMs > 0);
  t = 61_000; assert.equal(gate.tryAcquire().ok, true);
});

// ---------------------------------------------------------------------------
// Board view-model: ordering, ties, highlighting, pagination
// ---------------------------------------------------------------------------

test('board view-model splits podium/rows and keeps server ranking order', () => {
  const entries = Array.from({ length: 10 }, (_, i) => entry(i + 1, 1000 - i * 10));
  const vm = buildBoardViewModel(entries, { visibleCount: 25 });
  assert.deepEqual(vm.podium.map((e) => e.rank), [1, 2, 3]);
  assert.deepEqual(vm.rows.map((e) => e.rank), [4, 5, 6, 7, 8, 9, 10]);
  assert.equal(vm.isEmpty, false);
  assert.equal(buildBoardViewModel([], {}).isEmpty, true);
});

test('equal scores keep distinct server ranks and are flagged as ties', () => {
  const entries = [entry(1, 1000), entry(2, 900), entry(3, 900), entry(4, 800)];
  const vm = buildBoardViewModel(entries, {});
  const all = [...vm.podium, ...vm.rows];
  assert.deepEqual(all.map((e) => e.rank), [1, 2, 3, 4]);
  assert.deepEqual(all.map((e) => e.tiedWithPrevious || e.tiedWithNext), [false, true, true, false]);
});

test('current player entry is highlighted from server-accepted local runs only', () => {
  const mine = entry(5, 600, { playerName: 'Abe', finishedAt: '2026-12-22T09:00:00.000Z' });
  const entries = [entry(1, 1000), entry(2, 900), entry(3, 800), entry(4, 700), mine, entry(6, 500, { playerName: 'Abe' })];
  let history = addRunToHistory([], { clientRunId: 'r-1', score: 600, distanceKm: 9, finishedAt: mine.finishedAt });
  assert.equal(buildBoardViewModel(entries, { ownKeys: ownEntryKeys(history) }).ownEntry, null);
  history = updateRunSubmission(history, 'r-1', { state: 'accepted', rank: 5, playerName: ' Abe ' });
  const vm = buildBoardViewModel(entries, { ownKeys: ownEntryKeys(history) });
  assert.equal(vm.ownEntry.rank, 5);
  assert.equal(vm.rows.filter((r) => r.isOwn).length, 1);
  assert.equal(vm.ownEntryVisible, true);
});

test('pagination: local page window, then server limit growth up to the contract cap', () => {
  const entries = Array.from({ length: 25 }, (_, i) => entry(i + 1, 5000 - i));
  const first = buildBoardViewModel(entries, { visibleCount: 10, requestedLimit: 25 });
  assert.equal(first.rows.length, 7);
  assert.equal(first.hasMore, true);
  const all = buildBoardViewModel(entries, { visibleCount: 25, requestedLimit: 25 });
  assert.equal(all.rows.length, 22);
  assert.equal(all.hasMore, true);
  const short = buildBoardViewModel(entries.slice(0, 12), { visibleCount: 25, requestedLimit: 25 });
  assert.equal(short.hasMore, false);
  assert.equal(nextRequestLimit(25), 50);
  assert.equal(nextRequestLimit(90), LEADERBOARD_CAPABILITIES.maxLimit);
  const capped = Array.from({ length: 100 }, (_, i) => entry(i + 1, 9000 - i));
  const vmCap = buildBoardViewModel(capped, { visibleCount: 100, requestedLimit: 100 });
  assert.equal(vmCap.hasMore, false);
  assert.equal(vmCap.atContractCap, true);
});

test('entryMatchKey normalises timestamps and case', () => {
  assert.equal(
    entryMatchKey({ playerName: 'ABE', score: 10.9, finishedAt: '2026-12-22T09:00:00Z' }),
    entryMatchKey({ playerName: 'abe', score: 10, finishedAt: '2026-12-22T09:00:00.000Z' }),
  );
});

// ---------------------------------------------------------------------------
// Personal records
// ---------------------------------------------------------------------------

test('personal best detection and improvement come from real local runs', () => {
  let h = [];
  h = addRunToHistory(h, { clientRunId: 'a', score: 5000, distanceKm: 4, finishedAt: '2026-12-20T10:00:00Z' });
  h = addRunToHistory(h, { clientRunId: 'b', score: 9000, distanceKm: 3, finishedAt: '2026-12-21T10:00:00Z' });
  h = addRunToHistory(h, { clientRunId: 'c', score: 7000, distanceKm: 8, finishedAt: '2026-12-22T10:00:00Z' });
  const r = derivePersonalRecords(h);
  assert.equal(r.bestScore, 9000);
  assert.equal(r.previousBest, 5000);
  assert.deepEqual(r.improvement, { from: 5000, to: 9000, delta: 4000 });
  assert.equal(r.longestDistanceKm, 8);
  assert.deepEqual(r.recentRuns.map((x) => x.clientRunId), ['c', 'b', 'a']);
  assert.equal(r.bestRank, null);
});

test('legacy high score keeps the personal best honest for pre-LB.1 players', () => {
  const h = addRunToHistory([], { clientRunId: 'a', score: 5000, distanceKm: 4, finishedAt: '2026-12-20T10:00:00Z' });
  const r = derivePersonalRecords(h, { legacyBestScore: 12000 });
  assert.equal(r.bestScore, 12000);
  assert.equal(r.bestScoreIsLegacy, true);
  assert.equal(r.previousBest, null);
  assert.equal(derivePersonalRecords([], {}).bestScore, null);
});

test('best global rank uses only accepted submissions', () => {
  let h = [];
  h = addRunToHistory(h, { clientRunId: 'a', score: 5000, distanceKm: 4, finishedAt: '2026-12-20T10:00:00Z' });
  h = addRunToHistory(h, { clientRunId: 'b', score: 9000, distanceKm: 3, finishedAt: '2026-12-21T10:00:00Z' });
  h = updateRunSubmission(h, 'a', { state: 'accepted', rank: 40, playerName: 'Abe', at: '2026-12-20T10:01:00Z' });
  h = updateRunSubmission(h, 'b', { state: 'rejected', rank: 2, playerName: 'Abe' });
  assert.equal(derivePersonalRecords(h).bestRank.rank, 40);
});

test('run history parsing survives corrupt storage and is bounded', () => {
  assert.deepEqual(parseRunHistory('{not json'), []);
  assert.deepEqual(parseRunHistory('{"a":1}'), []);
  assert.equal(parseRunHistory(JSON.stringify([{ score: 'x' }, { score: 1, distanceKm: 1, finishedAt: '2026-12-22T00:00:00Z' }])).length, 1);
  let h = [];
  for (let i = 0; i < 40; i++) h = addRunToHistory(h, { clientRunId: `r${i}`, score: i, distanceKm: 1, finishedAt: '2026-12-22T00:00:00Z' });
  assert.equal(h.length, 30);
  h = addRunToHistory(h, { clientRunId: 'r39', score: 99, distanceKm: 1, finishedAt: '2026-12-22T00:00:00Z' });
  assert.equal(h.filter((r) => r.clientRunId === 'r39').length, 1);
});

test('end-of-race summary and rank improvement', () => {
  assert.deepEqual(summarizeRunResult({ score: 12000.7, previousBest: 10000 }), {
    finalScore: 12000, previousBest: 10000, isNewPersonalBest: true, personalBestDelta: 2000, previousBestRank: null,
  });
  assert.equal(summarizeRunResult({ score: 9000, previousBest: 10000 }).isNewPersonalBest, false);
  assert.equal(summarizeRunResult({ score: 500, previousBest: 0 }).previousBest, null);
  assert.equal(summarizeRunResult({ score: 0, previousBest: 0 }).isNewPersonalBest, false);
  assert.deepEqual(rankImprovement(40, 12), { kind: 'up', places: 28 });
  assert.deepEqual(rankImprovement(null, 12), { kind: 'first', places: 0 });
  assert.deepEqual(rankImprovement(12, 12), { kind: 'same', places: 0 });
  assert.deepEqual(rankImprovement(10, 12), { kind: 'below_best', places: 2 });
  assert.equal(rankImprovement(10, null), null);
});
