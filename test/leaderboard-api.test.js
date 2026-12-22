import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createLeaderboardClient,
  createSubmissionOutbox,
  resolveLeaderboardConfig,
  sanitizeBaseUrl,
  SCORES_CACHE_TTL_MS,
} from '../src/game/leaderboardApi.js';
import { OUTBOX_STORAGE_KEY } from '../src/game/leaderboard.js';
import { createMemoryStorage } from './helpers/fakeDom.js';
import { honestPayload } from './helpers/leaderboardFixtures.js';

const json = (status, body) => ({ status, json: async () => body });
const ENTRY = { rank: 1, playerName: 'Ana', score: 1000, distanceKm: 2, carId: 'apex-rs', finishedAt: '2026-12-22T10:00:00.000Z' };

test('config: meta URL is the production switch; empty means not connected', () => {
  assert.deepEqual(resolveLeaderboardConfig({ metaContent: '' }), { baseUrl: '', source: 'none' });
  assert.deepEqual(
    resolveLeaderboardConfig({ metaContent: 'https://nitro-highway-leaderboard.example.workers.dev/' }),
    { baseUrl: 'https://nitro-highway-leaderboard.example.workers.dev', source: 'meta' },
  );
});

test('config: ?lbApi override only works on a localhost page', () => {
  const search = '?lbApi=http://127.0.0.1:8787';
  assert.equal(resolveLeaderboardConfig({ search, pageHostname: 'omkumar-rajput.github.io' }).source, 'none');
  assert.deepEqual(resolveLeaderboardConfig({ search, pageHostname: '127.0.0.1' }), { baseUrl: 'http://127.0.0.1:8787', source: 'dev-override' });
});

test('config: insecure or odd URLs are refused', () => {
  assert.equal(sanitizeBaseUrl('http://evil.example.com'), '');
  assert.equal(sanitizeBaseUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeBaseUrl('https://user:pw@x.example.com'), '');
  assert.equal(sanitizeBaseUrl('https://x.example.com/?a=1'), '');
  assert.equal(sanitizeBaseUrl('http://localhost:8787/'), 'http://localhost:8787');
});

test('client: not configured never touches the network', async () => {
  let calls = 0;
  const c = createLeaderboardClient({ baseUrl: '', fetchImpl: async () => { calls += 1; } });
  assert.equal(c.configured, false);
  assert.equal((await c.fetchScores()).state, 'not_configured');
  assert.equal((await c.submitScore(honestPayload())).state, 'not_configured');
  assert.equal(calls, 0);
});

test('client: offline is detected before any request', async () => {
  let calls = 0;
  const c = createLeaderboardClient({ baseUrl: 'https://lb.example.com', navigatorRef: { onLine: false }, fetchImpl: async () => { calls += 1; } });
  assert.equal((await c.fetchScores()).state, 'offline');
  assert.equal((await c.submitScore(honestPayload())).state, 'offline');
  assert.equal(calls, 0);
});

test('client: network errors become unavailable; timeouts abort', async () => {
  const c = createLeaderboardClient({ baseUrl: 'https://lb.example.com', navigatorRef: { onLine: true }, fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  assert.equal((await c.fetchScores()).state, 'unavailable');
  assert.equal((await c.submitScore(honestPayload())).state, 'unavailable');

  const slow = createLeaderboardClient({
    baseUrl: 'https://lb.example.com',
    timeoutMs: 20,
    navigatorRef: { onLine: true },
    fetchImpl: (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  assert.equal((await slow.fetchScores()).state, 'unavailable');
});

test('client: malformed and server-error responses are surfaced, not thrown', async () => {
  const mk = (res) => createLeaderboardClient({ baseUrl: 'https://lb.example.com', navigatorRef: { onLine: true }, fetchImpl: async () => res });
  assert.equal((await mk(json(200, { nope: true })).fetchScores()).state, 'malformed');
  assert.equal((await mk({ status: 200, json: async () => { throw new SyntaxError('bad'); } }).fetchScores()).state, 'malformed');
  assert.equal((await mk(json(500, { error: 'internal_error' })).fetchScores()).state, 'unavailable');
  assert.equal((await mk(json(400, { error: 'invalid_car_id' })).fetchScores({ carId: 'x' })).state, 'bad_request');
  assert.equal((await mk(json(201, { rank: 3 })).submitScore(honestPayload())).state, 'malformed');
});

test('client: request shape, limit clamping, cache and in-flight de-duplication', async () => {
  const urls = [];
  let t = 0;
  const c = createLeaderboardClient({
    baseUrl: 'https://lb.example.com/',
    navigatorRef: { onLine: true },
    now: () => t,
    fetchImpl: async (url) => { urls.push(url); return json(200, { carId: 'all', entries: [ENTRY] }); },
  });
  const [a, b] = await Promise.all([c.fetchScores({ limit: 500 }), c.fetchScores({ limit: 500 })]);
  assert.equal(urls.length, 1, 'concurrent identical requests share one fetch');
  assert.equal(urls[0], 'https://lb.example.com/api/scores?limit=100&carId=all');
  assert.equal(a.entries.length, 1);
  assert.equal(b.state, 'ok');
  t = SCORES_CACHE_TTL_MS - 1;
  assert.equal((await c.fetchScores({ limit: 500 })).fromCache, true);
  t = SCORES_CACHE_TTL_MS + 1;
  await c.fetchScores({ limit: 500 });
  assert.equal(urls.length, 2);
  await c.fetchScores({ limit: 500, force: true });
  assert.equal(urls.length, 3);
});

test('client: POST sends the JSON payload and accepted clears the board cache', async () => {
  const calls = [];
  const c = createLeaderboardClient({
    baseUrl: 'https://lb.example.com',
    navigatorRef: { onLine: true },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return init.method === 'POST' ? json(201, { rank: 2, scoreId: 'abc' }) : json(200, { entries: [ENTRY] });
    },
  });
  await c.fetchScores();
  const res = await c.submitScore(honestPayload());
  assert.deepEqual(res, { state: 'accepted', rank: 2, scoreId: 'abc' });
  const post = calls.find((x) => x.init.method === 'POST');
  assert.equal(post.url, 'https://lb.example.com/api/scores');
  assert.equal(post.init.headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(post.init.body).clientRunId, 'run-honest-0001');
  await c.fetchScores();
  assert.equal(calls.filter((x) => x.init.method === 'GET').length, 2, 'cache invalidated after accept');
});

test('outbox: queues offline submissions, retries idempotently, drops final results', async () => {
  const storage = createMemoryStorage();
  let t = 1_000;
  const outbox = createSubmissionOutbox({ storage, now: () => t });
  outbox.enqueue(honestPayload({}, { clientRunId: 'queued-00001' }));
  outbox.enqueue(honestPayload({}, { clientRunId: 'queued-00001' })); // same run: replaced, not duplicated
  outbox.enqueue(honestPayload({}, { clientRunId: 'queued-00002' }));
  assert.equal(outbox.list().length, 2);

  const down = { configured: true, submitScore: async () => ({ state: 'unavailable' }) };
  assert.equal((await outbox.flush(down)).attempted, 1, 'stops at the first network failure');
  assert.equal(outbox.list().length, 2);

  const seen = [];
  const up = { configured: true, submitScore: async (p) => (p.clientRunId === 'queued-00001' ? { state: 'duplicate', rank: 3, scoreId: 's' } : { state: 'rejected', category: 'unverified' }) };
  await outbox.flush(up, { onResult: (id, r) => seen.push([id, r.state]) });
  assert.deepEqual(seen, [['queued-00001', 'duplicate'], ['queued-00002', 'rejected']]);
  assert.equal(outbox.list().length, 0);
});

test('outbox: bounded, expiring, and corrupt storage tolerated', () => {
  const storage = createMemoryStorage({ [OUTBOX_STORAGE_KEY]: '{oops' });
  let t = 0;
  const outbox = createSubmissionOutbox({ storage, now: () => t });
  assert.deepEqual(outbox.list(), []);
  for (let i = 0; i < 8; i++) outbox.enqueue(honestPayload({}, { clientRunId: `bounded-${String(i).padStart(4, '0')}` }));
  assert.equal(outbox.list().length, 5);
  t = 8 * 24 * 3600 * 1000;
  assert.equal(outbox.list().length, 0);
});
