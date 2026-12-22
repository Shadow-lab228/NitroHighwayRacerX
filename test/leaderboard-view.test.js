import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  availabilityLabel,
  boardNotice,
  formatScore,
  initialsFor,
  rankImprovementText,
  renderBoard,
  renderNotice,
  renderPersonalRecords,
  renderSegments,
  renderSkeleton,
  submissionMessage,
} from '../src/game/leaderboardView.js';
import { buildBoardViewModel, derivePersonalRecords, addRunToHistory } from '../src/game/leaderboard.js';
import { createFakeDocument } from './helpers/fakeDom.js';

const entry = (rank, score, over = {}) => ({ rank, playerName: `P${rank}`, score, distanceKm: 5, carId: 'apex-rs', finishedAt: '2026-12-22T10:00:00.000Z', ...over });

function boardDoc() {
  const doc = createFakeDocument([['podium', 'ol'], ['table', 'ol'], 'notice', 'segs', 'records']);
  return { doc, podiumEl: doc.getElementById('podium'), tableEl: doc.getElementById('table') };
}

test('renderBoard draws a 3-card podium and ranked rows in server order', () => {
  const { doc, podiumEl, tableEl } = boardDoc();
  const vm = buildBoardViewModel(Array.from({ length: 8 }, (_, i) => entry(i + 1, 9000 - i * 100)), {});
  renderBoard({ doc, podiumEl, tableEl, vm, carName: () => 'Porsche 911 GT3' });
  const cards = podiumEl.children;
  assert.equal(cards.length, 3);
  assert.deepEqual(cards.map((c) => c.className.match(/place-(\d)/)[1]), ['1', '2', '3']);
  assert.equal(cards[0].findAll('lb-podium-score')[0].textContent, '9,000');
  const rows = tableEl.children;
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((r) => r.findAll('lb-cell-rank')[0].textContent), ['#4', '#5', '#6', '#7', '#8']);
  assert.equal(rows[0].findAll('lb-cell-car')[0].textContent, 'Porsche 911 GT3');
  assert.equal(podiumEl.hidden, false);
  assert.equal(tableEl.hidden, false);
});

test('renderBoard: current player highlighted and tagged YOU; ties marked', () => {
  const { doc, podiumEl, tableEl } = boardDoc();
  const entries = [entry(1, 900), entry(2, 800), entry(3, 700), entry(4, 600), entry(5, 600), entry(6, 500, { playerName: 'Abe' })];
  const own = new Set(['abe|500|2026-12-22T10:00:00.000Z']);
  renderBoard({ doc, podiumEl, tableEl, vm: buildBoardViewModel(entries, { ownKeys: own }), carName: () => '' });
  const rows = tableEl.children;
  assert.ok(rows[2].className.includes('is-own'));
  assert.equal(rows[2].findAll('lb-you-tag')[0].textContent, 'YOU');
  assert.match(rows[2].getAttribute('aria-label'), /\(you\)/);
  assert.equal(rows[0].findAll('lb-tie').length, 1);
  assert.equal(rows[1].findAll('lb-tie').length, 1);
  assert.equal(rows[2].findAll('lb-tie').length, 0);
});

test('renderBoard never interprets names as markup', () => {
  const { doc, podiumEl, tableEl } = boardDoc();
  const evil = '<img src=x onerror=alert(1)>';
  renderBoard({ doc, podiumEl, tableEl, vm: buildBoardViewModel([entry(1, 5, { playerName: evil })], {}), carName: () => '' });
  const name = podiumEl.children[0].findAll('lb-podium-name')[0];
  assert.equal(name.textContent, evil);
  assert.equal(name.children.length, 0, 'text node only, no elements created from the name');
});

test('empty board renders nothing and hides containers', () => {
  const { doc, podiumEl, tableEl } = boardDoc();
  renderBoard({ doc, podiumEl, tableEl, vm: buildBoardViewModel([], {}), carName: () => '' });
  assert.equal(podiumEl.children.length, 0);
  assert.equal(podiumEl.hidden, true);
  assert.equal(tableEl.hidden, true);
});

test('loading skeleton contains no names or numbers', () => {
  const { doc, podiumEl, tableEl } = boardDoc();
  renderSkeleton({ doc, podiumEl, tableEl, rows: 4 });
  assert.equal(tableEl.children.length, 4);
  assert.equal(podiumEl.textContent + tableEl.textContent, '');
  assert.ok(tableEl.children.every((r) => r.getAttribute('aria-hidden') === 'true'));
});

test('every non-happy board state has a notice; preview is labelled as not real', () => {
  for (const s of ['not_configured', 'offline', 'unavailable', 'malformed', 'bad_request', 'preview']) {
    const n = boardNotice(s);
    assert.ok(n && n.title && n.body, s);
  }
  assert.equal(boardNotice('ok'), null);
  assert.match(boardNotice('ok', { dropped: 2 }).body, /2 entries/);
  assert.match(boardNotice('preview').title, /not real/i);
  assert.equal(availabilityLabel('ok').text, 'Live');
  assert.equal(availabilityLabel('not_configured').text, 'Not connected yet');
  assert.equal(availabilityLabel('weird').tone, 'error');
  const { doc } = boardDoc();
  const noticeEl = doc.getElementById('notice');
  renderNotice({ doc, noticeEl, notice: boardNotice('offline') });
  assert.equal(noticeEl.hidden, false);
  assert.equal(noticeEl.dataset.tone, 'warn');
  renderNotice({ doc, noticeEl, notice: null });
  assert.equal(noticeEl.hidden, true);
});

test('unsupported periods/categories render disabled, never as working controls', () => {
  const { doc } = boardDoc();
  const segs = doc.getElementById('segs');
  renderSegments({ doc, container: segs, kind: 'period', activeId: 'all' });
  const byValue = Object.fromEntries(segs.children.map((b) => [b.dataset.value, b]));
  assert.equal(byValue.all.disabled, false);
  assert.equal(byValue.all.getAttribute('aria-selected'), 'true');
  assert.equal(byValue.daily.disabled, true);
  assert.equal(byValue.weekly.disabled, true);
  assert.equal(byValue.daily.getAttribute('aria-disabled'), 'true');
  renderSegments({ doc, container: segs, kind: 'category', activeId: 'score' });
  const cat = Object.fromEntries(segs.children.map((b) => [b.dataset.value, b]));
  assert.equal(cat.score.disabled, false);
  assert.equal(cat.distance.disabled, true);
});

test('personal records panel shows only metrics that exist', () => {
  const { doc } = boardDoc();
  const el = doc.getElementById('records');
  renderPersonalRecords({ doc, el, records: derivePersonalRecords([]), carName: () => '' });
  assert.match(el.textContent, /No solo Endless runs recorded/);
  const h = addRunToHistory([], { clientRunId: 'a', score: 4321, distanceKm: 6.5, carId: 'apex-rs', finishedAt: '2026-12-22T10:00:00Z' });
  renderPersonalRecords({ doc, el, records: derivePersonalRecords(h), carName: () => 'Porsche' });
  const labels = el.findAll('lb-rec-label').map((n) => n.textContent);
  assert.deepEqual(labels, ['Personal best', 'Longest distance']);
  assert.equal(el.findAll('lb-recent-badge')[0].textContent, 'Local');
});

test('every submission state has user-facing wording', () => {
  const states = ['validating', 'submitting', 'accepted', 'duplicate', 'pending', 'rejected', 'blocked_client', 'rate_limited', 'throttled', 'offline', 'unavailable', 'malformed', 'not_configured', 'name_invalid', 'not_eligible'];
  for (const s of states) assert.ok(submissionMessage({ state: s }).text.length > 10, s);
  assert.match(submissionMessage({ state: 'accepted', rank: 1234 }).text, /#1,234/);
  assert.match(submissionMessage({ state: 'rejected', category: 'name_blocked' }).text, /name/);
  assert.doesNotMatch(submissionMessage({ state: 'rejected', category: 'unverified' }).text, /distance|ledger|ceiling/i, 'raw server reasons never shown');
});

test('formatting helpers', () => {
  assert.equal(formatScore(1234567.9), '1,234,567');
  assert.equal(initialsFor('Speed King'), 'SK');
  assert.equal(initialsFor('abe'), 'AB');
  assert.equal(initialsFor(''), '?');
  assert.match(rankImprovementText({ kind: 'up', places: 3 }), /3 places/);
});

test('responsive + accessibility CSS is present for the leaderboard', () => {
  const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
  const lb = css.slice(css.indexOf('PHASE LB.1'));
  assert.match(lb, /@media \(max-width: 900px\)/, 'tablet layout');
  assert.match(lb, /@media \(max-width: 560px\)/, 'phone layout');
  assert.match(lb, /@media \(max-height: 520px\)/, 'short landscape layout');
  assert.match(lb, /prefers-reduced-motion: reduce/, 'reduced motion');
  assert.match(lb, /:focus-visible/, 'keyboard focus styles');
  assert.match(lb, /\[hidden\][\s\S]*display: none !important/, 'hidden attribute always wins');
});
