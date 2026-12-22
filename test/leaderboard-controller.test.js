import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createLeaderboardController } from '../src/game/leaderboardController.js';
import { PLAYER_NAME_STORAGE_KEY, RUN_HISTORY_STORAGE_KEY, OUTBOX_STORAGE_KEY } from '../src/game/leaderboard.js';
import { createFakeDocument, createMemoryStorage, addClassElement, LEADERBOARD_DOM_IDS } from './helpers/fakeDom.js';
import { createPreviewEntries } from '../src/game/leaderboardPreview.js';

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const ROSTER = [{ id: 'apex-rs', name: 'Porsche 911 GT3' }, { id: 'hyperion-450', name: 'Hyperion' }];
const ENTRIES = Array.from({ length: 30 }, (_, i) => ({
  rank: i + 1, playerName: `R${i + 1}`, score: 90_000 - i * 1000, distanceKm: 9, carId: 'apex-rs', finishedAt: '2026-12-22T10:00:00.000Z',
}));

function fakeClient(over = {}) {
  const calls = { fetch: [], submit: [] };
  return {
    calls,
    configured: true,
    clearCache() {},
    async fetchScores(args) {
      calls.fetch.push(args);
      return over.fetch ? over.fetch(args) : { state: 'ok', entries: ENTRIES.slice(0, args.limit), dropped: 0 };
    },
    async submitScore(payload) {
      calls.submit.push(payload);
      return over.submit ? over.submit(payload) : { state: 'accepted', rank: 7, scoreId: 'sid' };
    },
  };
}

function setup({ client = fakeClient(), storage = createMemoryStorage(), racing = false, preview = null } = {}) {
  const doc = createFakeDocument(LEADERBOARD_DOM_IDS);
  addClassElement(doc, 'lb-table-head');
  const win = { _l: {}, addEventListener(t, f) { (this._l[t] ||= []).push(f); } };
  const ctl = createLeaderboardController({
    doc, win, storage, client, carRoster: ROSTER, carName: (id) => id, getDefaultName: () => 'Racer', isRacing: () => racing, preview,
  });
  const $ = (id) => doc.getElementById(id);
  return { ctl, doc, $, client, storage, win };
}

function run(over = {}) {
  return {
    eligible: true,
    score: 54_321,
    previousBest: 40_000,
    distanceKm: 12.5,
    durationMs: 120_000,
    carId: 'apex-rs',
    envMode: 'sunny-afternoon',
    trackerSnapshot: { bonusLedger: [{ type: 'boostPad', count: 2, points: 1200 }], continuousScore: 53_121, peakSpeedKmh: 300 },
    clientRunId: 'ctl-run-0001',
    finishedAt: new Date(Date.now() - 1000).toISOString(),
    ...over,
  };
}

test('controller: opening the screen loads page one and renders podium + rows', async () => {
  const { ctl, $, client } = setup();
  ctl.openScreen();
  await flush();
  assert.deepEqual(client.calls.fetch[0], { carId: 'all', limit: 25, force: false });
  assert.equal($('lbPodium').children.length, 3);
  assert.equal($('lbTable').children.length, 22);
  assert.equal($('lbStatusPill').textContent, 'Live');
  assert.equal($('lbLoadMore').hidden, false);
});

test('controller: load more grows the server window (incremental, no offset)', async () => {
  const { ctl, $, client } = setup();
  ctl.openScreen();
  await flush();
  $('lbLoadMore').dispatch('click');
  await flush();
  assert.equal(client.calls.fetch.at(-1).limit, 50);
  assert.equal($('lbTable').children.length, 27); // 30 available entries
  assert.equal($('lbLoadMore').hidden, true);
});

test('controller: car filter re-queries with carId and resets paging', async () => {
  const { ctl, $, client } = setup();
  ctl.openScreen();
  await flush();
  assert.equal($('lbCarFilter').options.length, 2); // roster options appended (the HTML "All cars" option lives in index.html)
  $('lbCarFilter').value = 'hyperion-450';
  $('lbCarFilter').dispatch('change');
  await flush();
  assert.deepEqual(client.calls.fetch.at(-1), { carId: 'hyperion-450', limit: 25, force: false });
});

test('controller: disabled period tabs cannot switch the board', async () => {
  const { ctl, $, client } = setup();
  ctl.openScreen();
  await flush();
  const before = client.calls.fetch.length;
  const daily = $('lbPeriodTabs').children.find((b) => b.dataset.value === 'daily');
  $('lbPeriodTabs').dispatch('click', { target: daily });
  await flush();
  assert.equal(client.calls.fetch.length, before);
});

test('controller: loading, empty, offline, error and malformed states', async () => {
  let resolve;
  const slow = fakeClient({ fetch: () => new Promise((r) => { resolve = r; }) });
  const a = setup({ client: slow });
  a.ctl.openScreen();
  await flush();
  assert.equal(a.$('lbStatusPill').textContent, 'Connecting…');
  assert.equal(a.$('lbTable').children.length, 6, 'skeleton rows');
  resolve({ state: 'ok', entries: [], dropped: 0 });
  await flush();
  assert.match(a.$('lbNotice').textContent, /No scores yet/);

  for (const [state, text] of [['offline', /offline/i], ['unavailable', /unavailable/i], ['malformed', /couldn’t be read/]]) {
    const s = setup({ client: fakeClient({ fetch: () => ({ state, entries: [], dropped: 0 }) }) });
    s.ctl.openScreen();
    await flush();
    assert.match(s.$('lbNotice').textContent, text, state);
    assert.equal(s.$('lbTable').hidden, true);
  }
});

test('controller: backend not configured shows availability honestly and never fetches', async () => {
  const client = fakeClient();
  client.configured = false;
  const { ctl, $ } = setup({ client });
  ctl.openScreen();
  await flush();
  assert.equal(client.calls.fetch.length, 0);
  assert.equal($('lbStatusPill').textContent, 'Not connected yet');
  assert.match($('lbNotice').textContent, /not connected yet/i);
  ctl.onRaceFinished(run());
  assert.equal($('lbResult').hidden, false);
  assert.equal($('lbSubmitForm').hidden, true);
  assert.match($('lbSubmitStatus').textContent, /not connected yet/i);
});

test('controller: end-of-race panel shows final score, previous best and new PB', () => {
  const { ctl, $, storage } = setup();
  ctl.onRaceFinished(run());
  assert.equal($('lbResFinal').textContent, '54,321');
  assert.equal($('lbResPrev').textContent, '40,000');
  assert.equal($('lbResPbBadge').hidden, false);
  assert.match($('lbResPbBadge').textContent, /\+14,321/);
  assert.equal($('lbSubmitForm').hidden, false);
  assert.equal($('lbNameInput').value, 'Racer');
  assert.equal(JSON.parse(storage.getItem(RUN_HISTORY_STORAGE_KEY)).length, 1, 'run recorded locally');
});

test('controller: multiplayer runs and sub-10s runs are not submittable', () => {
  const a = setup();
  a.ctl.onRaceFinished(run({ eligible: false }));
  assert.equal(a.$('lbResult').hidden, true);
  const b = setup();
  b.ctl.onRaceFinished(run({ durationMs: 8_000 }));
  assert.equal(b.$('lbResult').hidden, false);
  assert.equal(b.$('lbSubmitForm').hidden, true);
  assert.match(b.$('lbSubmitStatus').textContent, /10 seconds/);
});

test('controller: submit -> accepted shows rank, stores name, blocks a second submit', async () => {
  const { ctl, $, client, storage } = setup();
  ctl.onRaceFinished(run());
  $('lbNameInput').value = '  Abe  ';
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 1);
  assert.equal(client.calls.submit[0].playerName, 'Abe');
  assert.equal($('lbResRank').textContent, '#7');
  assert.match($('lbSubmitStatus').textContent, /Accepted/);
  assert.equal($('lbSubmitForm').hidden, true);
  assert.equal(storage.getItem(PLAYER_NAME_STORAGE_KEY), 'Abe');
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 1, 'duplicate submission prevented');
  const hist = JSON.parse(storage.getItem(RUN_HISTORY_STORAGE_KEY));
  assert.equal(hist[0].submission.state, 'accepted');
  assert.equal(hist[0].submission.rank, 7);
});

test('controller: double-tap while a submit is in flight sends once', async () => {
  let release;
  const client = fakeClient({ submit: () => new Promise((r) => { release = r; }) });
  const { ctl, $ } = setup({ client });
  ctl.onRaceFinished(run());
  $('lbSubmitForm').dispatch('submit');
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 1);
  assert.match($('lbSubmitStatus').textContent, /Submitting/);
  release({ state: 'accepted', rank: 2, scoreId: 'x' });
  await flush();
  assert.match($('lbSubmitStatus').textContent, /#2/);
});

test('controller: invalid name is refused locally; malformed run is never sent', async () => {
  const a = setup();
  a.ctl.onRaceFinished(run());
  a.$('lbNameInput').value = '<b>';
  a.$('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(a.client.calls.submit.length, 0);
  assert.match(a.$('lbSubmitStatus').textContent, /1–20 characters/);

  const b = setup();
  b.ctl.onRaceFinished(run({ score: 9_999_999 })); // does not reconcile with its ledger
  b.$('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(b.client.calls.submit.length, 0);
  assert.match(b.$('lbSubmitStatus').textContent, /didn’t pass the game’s own checks/);
});

test('controller: rejected, rate-limited, duplicate and pending server answers', async () => {
  const cases = [
    [{ state: 'rejected', category: 'unverified' }, /couldn’t be verified/, true],
    [{ state: 'rejected', category: 'name_blocked' }, /isn’t allowed/, false],
    [{ state: 'rate_limited' }, /Too many/, false],
    [{ state: 'duplicate', rank: 4, scoreId: 'x' }, /Already on the board/, true],
    [{ state: 'pending', scoreId: 'x' }, /verification/, true],
  ];
  for (const [answer, text, formHidden] of cases) {
    const s = setup({ client: fakeClient({ submit: () => answer }) });
    s.ctl.onRaceFinished(run());
    s.$('lbSubmitForm').dispatch('submit');
    await flush();
    assert.match(s.$('lbSubmitStatus').textContent, text, answer.state);
    assert.equal(s.$('lbSubmitForm').hidden, formHidden, `${answer.state} form visibility`);
  }
});

test('controller: offline/unavailable submit is queued and later flushed when online and not racing', async () => {
  const storage = createMemoryStorage();
  let mode = 'offline';
  const client = fakeClient({ submit: () => (mode === 'offline' ? { state: 'offline' } : { state: 'duplicate', rank: 9, scoreId: 's' }) });
  let racing = false;
  const doc = createFakeDocument(LEADERBOARD_DOM_IDS);
  addClassElement(doc, 'lb-table-head');
  const win = { _l: {}, addEventListener(t, f) { (this._l[t] ||= []).push(f); } };
  const ctl = createLeaderboardController({ doc, win, storage, client, carRoster: ROSTER, carName: (id) => id, getDefaultName: () => 'Abe', isRacing: () => racing });
  ctl.onRaceFinished(run());
  doc.getElementById('lbSubmitForm').dispatch('submit');
  await flush();
  assert.match(doc.getElementById('lbSubmitStatus').textContent, /offline/i);
  assert.equal(JSON.parse(storage.getItem(OUTBOX_STORAGE_KEY)).length, 1);
  assert.equal(doc.getElementById('lbSubmitBtn').textContent, 'Retry');

  mode = 'online';
  racing = true;
  win._l.online.forEach((f) => f());
  await flush();
  assert.equal(client.calls.submit.length, 1, 'no network work while racing');
  racing = false;
  win._l.online.forEach((f) => f());
  await flush();
  assert.equal(client.calls.submit.length, 2);
  assert.equal(JSON.parse(storage.getItem(OUTBOX_STORAGE_KEY)).length, 0);
  assert.equal(doc.getElementById('lbResRank').textContent, '#9');
});

test('controller: typing a name never reaches the game hotkeys', () => {
  const { $ } = setup();
  for (const type of ['keydown', 'keyup']) {
    const { stopped } = $('lbNameInput').dispatch(type, { key: 'Enter' });
    assert.equal(stopped, true, type);
  }
});

test('controller: personal records and rank improvement across runs', async () => {
  const client = fakeClient({ submit: (p) => ({ state: 'accepted', rank: p.clientRunId === 'ctl-run-0001' ? 40 : 12, scoreId: p.clientRunId }) });
  const { ctl, $ } = setup({ client });
  ctl.onRaceFinished(run());
  $('lbSubmitForm').dispatch('submit');
  await flush();
  ctl.onRaceStart();
  assert.equal($('lbResult').hidden, true);
  await new Promise((r) => setTimeout(r, 4100)); // client-side pacing between submissions
  ctl.onRaceFinished(run({
    clientRunId: 'ctl-run-0002', score: 70_000, previousBest: 54_321,
    trackerSnapshot: { bonusLedger: [{ type: 'boostPad', count: 2, points: 1200 }], continuousScore: 68_800, peakSpeedKmh: 300 },
  }));
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.match($('lbResImprove').textContent, /28 places above/);
  ctl.openScreen();
  await flush();
  const labels = $('lbRecords').findAll('lb-rec-label').map((n) => n.textContent);
  assert.deepEqual(labels, ['Personal best', 'Longest distance', 'Best global rank', 'Previous best']);
});

test('controller: preview mode labels fixtures, highlights a sample row and never submits', async () => {
  const client = fakeClient();
  const { ctl, $ } = setup({ client, preview: { entries: createPreviewEntries(), ownIndex: 6 } });
  ctl.openScreen();
  await flush();
  assert.equal(client.calls.fetch.length, 0);
  assert.equal($('lbStatusPill').textContent, 'Preview fixtures');
  assert.match($('lbNotice').textContent, /not real scores/);
  assert.ok($('lbTable').children.some((r) => r.className.includes('is-own')));
  assert.ok(createPreviewEntries().every((e) => e.playerName.startsWith('Test ')));
  ctl.onRaceFinished(run());
  assert.equal($('lbSubmitForm').hidden, true);
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 0);
});

test('controller: missing markup disables the feature instead of throwing', () => {
  const doc = createFakeDocument([]);
  const ctl = createLeaderboardController({ doc, win: null, storage: createMemoryStorage(), client: fakeClient(), carRoster: ROSTER, carName: (x) => x, getDefaultName: () => 'R', isRacing: () => false });
  assert.equal(ctl, null);
});

test('controller: after a name rejection the player can fix the name and resubmit', async () => {
  let n = 0;
  const client = fakeClient({ submit: () => (++n === 1 ? { state: 'rejected', category: 'name_blocked' } : { state: 'accepted', rank: 3, scoreId: 's' }) });
  const { ctl, $ } = setup({ client });
  ctl.onRaceFinished(run());
  $('lbNameInput').value = 'BadName';
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.match($('lbSubmitStatus').textContent, /isn’t allowed/);
  await new Promise((r) => setTimeout(r, 4100)); // client-side pacing
  $('lbNameInput').value = 'GoodName';
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 2);
  assert.equal(client.calls.submit[1].playerName, 'GoodName');
  assert.equal(client.calls.submit[1].clientRunId, client.calls.submit[0].clientRunId);
  assert.equal($('lbResRank').textContent, '#3');
});

test('controller: a rejected run (not a name problem) cannot be resubmitted', async () => {
  const client = fakeClient({ submit: () => ({ state: 'rejected', category: 'unverified' }) });
  const { ctl, $ } = setup({ client });
  ctl.onRaceFinished(run());
  $('lbSubmitForm').dispatch('submit');
  await flush();
  await new Promise((r) => setTimeout(r, 4100));
  $('lbSubmitForm').dispatch('submit');
  await flush();
  assert.equal(client.calls.submit.length, 1);
});
