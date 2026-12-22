/**
 * Contract integration: the LB.1 client (leaderboardApi.js + leaderboard.js)
 * against Omkumar's REAL backend code (backend/leaderboard/src/worker.js +
 * validation.js + schema.sql), executed in-process on an in-memory SQLite
 * D1 shim. No network, no deployed service, no production data.
 *
 * What this proves: the request/response shapes, status codes, idempotency,
 * guardrail rejections, rate limiting and ranking agree end to end.
 * What it does NOT prove: a deployed Worker's URL, CORS from the live game
 * origin, or real D1 behaviour — those stay pending until deployment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import worker from '../backend/leaderboard/src/worker.js';
import { createD1 } from './helpers/d1Shim.js';
import { createLeaderboardClient } from '../src/game/leaderboardApi.js';
import { buildBoardViewModel, checkPlausibility, ownEntryKeys, addRunToHistory, updateRunSubmission } from '../src/game/leaderboard.js';
import { honestPayload } from './helpers/leaderboardFixtures.js';

const SCHEMA = fileURLToPath(new URL('../backend/leaderboard/schema.sql', import.meta.url));
const BASE = 'http://127.0.0.1:8787';

function harness({ ip = '203.0.113.7' } = {}) {
  const env = { DB: createD1(SCHEMA) };
  const fetchImpl = async (url, init = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('Origin', 'http://127.0.0.1:8125');
    headers.set('CF-Connecting-IP', ip);
    const req = new Request(url, { method: init.method || 'GET', headers, body: init.body });
    return worker.fetch(req, env);
  };
  const client = createLeaderboardClient({ baseUrl: BASE, fetchImpl, navigatorRef: { onLine: true } });
  return { env, client, fetchImpl };
}

const recent = (minsAgo) => new Date(Date.now() - minsAgo * 60_000);

test('integration: honest run from the client tracker is accepted (201) with a rank', async () => {
  const { client } = harness();
  const payload = honestPayload({}, { finishedAt: recent(1), clientRunId: 'it-accept-0001' });
  assert.equal(checkPlausibility(payload).ok, true);
  const res = await client.submitScore(payload);
  assert.equal(res.state, 'accepted');
  assert.equal(res.rank, 1);
  assert.match(res.scoreId, /^[0-9a-f-]{36}$/);
});

test('integration: duplicate submission is idempotent (200 duplicate, same scoreId, one row)', async () => {
  const { client, env } = harness();
  const payload = honestPayload({}, { finishedAt: recent(1), clientRunId: 'it-dupe-00001' });
  const a = await client.submitScore(payload);
  const b = await client.submitScore(payload);
  assert.equal(a.state, 'accepted');
  assert.equal(b.state, 'duplicate');
  assert.equal(b.scoreId, a.scoreId);
  const count = env.DB._db.prepare('SELECT COUNT(*) AS n FROM scores').get().n;
  assert.equal(count, 1);
});

test('integration: server rejects manipulated scores the client never sends (422 -> rejected)', async () => {
  const { client } = harness();
  const base = honestPayload({}, { finishedAt: recent(1), clientRunId: 'it-cheat-0001' });
  const res = await client.submitScore({ ...base, score: base.score + 200_000 });
  assert.equal(res.state, 'rejected');
  assert.equal(res.category, 'unverified');
  const name = await client.submitScore({ ...base, clientRunId: 'it-name-00001', playerName: 'xX_hitler_Xx' });
  assert.equal(name.state, 'rejected');
  assert.equal(name.category, 'name_blocked');
});

test('integration: GET returns server-ranked entries the client view-model accepts', async () => {
  const { client } = harness();
  const scores = [[9000, 'Ana'], [12000, 'Ben'], [12000, 'Cy'], [5000, 'Dee']];
  let i = 0;
  for (const [extra, name] of scores) {
    const p = honestPayload({}, { finishedAt: recent(5 + i), clientRunId: `it-rank-000${i}` });
    // raise the score by adding continuous points so it still reconciles
    const res = await client.submitScore({ ...p, playerName: name, score: p.score + extra, continuousScore: p.continuousScore + extra });
    assert.equal(res.state, 'accepted', `${name}: ${JSON.stringify(res)}`);
    i += 1;
  }
  const board = await client.fetchScores({ carId: 'all', limit: 25, force: true });
  assert.equal(board.state, 'ok');
  assert.deepEqual(board.entries.map((e) => e.rank), [1, 2, 3, 4]);
  assert.deepEqual(board.entries.map((e) => e.playerName).slice(2), ['Ana', 'Dee']);
  // Equal scores: distinct ranks, flagged as a tie by the view-model
  const vm = buildBoardViewModel(board.entries, {});
  assert.equal(vm.podium[0].score, vm.podium[1].score);
  assert.equal(vm.podium[0].tiedWithNext, true);
});

test('integration: per-car filter works and unknown cars are a bad request', async () => {
  const { client } = harness();
  await client.submitScore(honestPayload({}, { finishedAt: recent(2), clientRunId: 'it-car-000001' }));
  const p2 = honestPayload({ carId: 'nitro-xgt', peakSpeedKmh: 410 }, { finishedAt: recent(3), clientRunId: 'it-car-000002' });
  assert.equal((await client.submitScore(p2)).state, 'accepted');
  const xgt = await client.fetchScores({ carId: 'nitro-xgt', force: true });
  assert.equal(xgt.state, 'ok');
  assert.deepEqual(xgt.entries.map((e) => e.carId), ['nitro-xgt']);
  const bad = await client.fetchScores({ carId: 'tank-9000', force: true });
  assert.equal(bad.state, 'bad_request');
});

test('integration: server rate limit (10/min/IP) surfaces as rate_limited', async () => {
  const { client } = harness({ ip: '198.51.100.9' });
  let last;
  for (let i = 0; i < 11; i++) {
    last = await client.submitScore(honestPayload({}, { finishedAt: recent(1), clientRunId: `it-rate-${String(i).padStart(5, '0')}` }));
  }
  assert.equal(last.state, 'rate_limited');
});

test('integration: current-player highlighting matches the server echo of an accepted run', async () => {
  const { client } = harness();
  const finishedAt = recent(4);
  const payload = honestPayload({ playerName: '  Abe  ' }, { finishedAt, clientRunId: 'it-own-000001' });
  const res = await client.submitScore({ ...payload, playerName: 'Abe' });
  let history = addRunToHistory([], { clientRunId: 'it-own-000001', score: payload.score, distanceKm: payload.distanceKm, finishedAt: payload.finishedAt });
  history = updateRunSubmission(history, 'it-own-000001', { state: res.state, rank: res.rank, playerName: 'Abe' });
  const board = await client.fetchScores({ force: true });
  const vm = buildBoardViewModel(board.entries, { ownKeys: ownEntryKeys(history) });
  assert.ok(vm.ownEntry, 'own entry recognised');
  assert.equal(vm.ownEntry.rank, res.rank);
});

test('integration: health endpoint is read as available', async () => {
  const { client } = harness();
  assert.deepEqual(await client.health(), { state: 'ok' });
});

test('KNOWN GAP (documented for Omkumar, R-1): a long honest drift bank is rejected by the v1 server', async () => {
  // main.js banks drift points without a cap: speed * intensity * 420 per
  // second, i.e. up to ~548 pts/s at 450 km/h, and a zig-zag keeps one
  // drift alive. A 12 s full-intensity drift banks ~6,576 points, above
  // validation.js's 5,000-per-event drift ceiling. The client does not
  // second-guess this (server is the authority); this test pins the
  // current behaviour so the fix is visible when the backend changes.
  const { client } = harness();
  const p = honestPayload({}, { finishedAt: recent(1), clientRunId: 'it-drift-0001' });
  const bank = Math.floor((450 / 345) * 1 * 420 * 12);
  const ledger = p.bonusLedger.map((e) => (e.type === 'drift' ? { type: 'drift', count: 1, points: bank } : e));
  const ledgerTotal = ledger.reduce((s, e) => s + e.points, 0);
  const payload = { ...p, bonusLedger: ledger, score: p.continuousScore + ledgerTotal };
  assert.equal(checkPlausibility(payload).ok, true, 'client accepts the honest run');
  const res = await client.submitScore(payload);
  assert.equal(res.state, 'rejected');
});
