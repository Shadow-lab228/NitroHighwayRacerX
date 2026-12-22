/**
 * Leaderboard DOM rendering (Phase LB.1).
 *
 * Every function takes the document and target elements explicitly, builds
 * nodes with createElement + textContent (never innerHTML — player names
 * are untrusted), and replaces a container's children in one pass via a
 * DocumentFragment. Nothing here touches the game loop or the network.
 * The text helpers at the top are pure so the wording is unit-tested.
 */

import { ALL_CATEGORIES, ALL_PERIODS, LEADERBOARD_CAPABILITIES } from './leaderboard.js';

// ---------------------------------------------------------------------------
// Pure text helpers
// ---------------------------------------------------------------------------

export function formatScore(n) {
  return Math.floor(Number(n) || 0).toLocaleString('en-US');
}

export function formatKm(n) {
  return `${(Number(n) || 0).toFixed(2)} km`;
}

/** Short absolute date, timezone-independent wording ("Dec 21"). */
export function formatShortDate(iso, locale = 'en-US') {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

export function initialsFor(name) {
  const parts = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const letters = parts.length === 1 ? Array.from(parts[0]).slice(0, 2) : [Array.from(parts[0])[0], Array.from(parts[1])[0]];
  return letters.join('').toUpperCase();
}

/** Board-level availability label for the status pill. */
export function availabilityLabel(state) {
  switch (state) {
    case 'ok':
      return { tone: 'live', text: 'Live' };
    case 'loading':
      return { tone: 'busy', text: 'Connecting…' };
    case 'offline':
      return { tone: 'warn', text: 'Offline' };
    case 'not_configured':
      return { tone: 'idle', text: 'Not connected yet' };
    case 'preview':
      return { tone: 'preview', text: 'Preview fixtures' };
    default:
      return { tone: 'error', text: 'Unavailable' };
  }
}

/** Notice shown above the board for every non-happy state. null = no notice. */
export function boardNotice(state, { dropped = 0 } = {}) {
  switch (state) {
    case 'ok':
      return dropped > 0
        ? { tone: 'warn', title: 'Some entries were hidden', body: `${dropped} entr${dropped === 1 ? 'y' : 'ies'} from the server failed validation and ${dropped === 1 ? 'is' : 'are'} not shown.` }
        : null;
    case 'loading':
      return null;
    case 'not_configured':
      return {
        tone: 'idle',
        title: 'Global board not connected yet',
        body: 'The leaderboard service hasn’t been switched on for this build, so there are no global scores to show. Your runs are still saved to your personal records on this device.',
      };
    case 'offline':
      return {
        tone: 'warn',
        title: 'You’re offline',
        body: 'Reconnect to see the global board. Scores you post while offline are kept on this device and sent when you’re back online.',
      };
    case 'malformed':
      return { tone: 'error', title: 'Leaderboard data couldn’t be read', body: 'The server sent a response this version of the game doesn’t understand. Try again later.' };
    case 'bad_request':
      return { tone: 'error', title: 'That filter isn’t available', body: 'The server doesn’t recognise this car filter. Showing all cars may work.' };
    case 'preview':
      return {
        tone: 'preview',
        title: 'Preview fixtures — not real scores',
        body: 'This board is filled with labelled test data for design review. Nothing here was submitted by a player.',
      };
    default:
      return { tone: 'error', title: 'Leaderboard unavailable', body: 'The leaderboard service didn’t respond. Your game isn’t affected — try again in a moment.' };
  }
}

/** One status line for a score submission. */
export function submissionMessage(result) {
  const state = result && result.state;
  const rank = result && Number.isInteger(result.rank) ? result.rank : null;
  switch (state) {
    case 'validating':
      return { tone: 'busy', text: 'Checking your run…' };
    case 'submitting':
      return { tone: 'busy', text: 'Submitting your score…' };
    case 'accepted':
      return { tone: 'good', text: rank ? `Accepted — you’re #${formatScore(rank)} on the global board.` : 'Accepted by the global board.' };
    case 'duplicate':
      return { tone: 'good', text: rank ? `Already on the board — this run is #${formatScore(rank)}.` : 'This run was already submitted.' };
    case 'pending':
      return { tone: 'busy', text: 'Received — waiting for server verification.' };
    case 'rejected':
      if (result.category === 'name') return { tone: 'bad', text: 'The server didn’t accept that name. Try a different one (1–20 characters).' };
      if (result.category === 'name_blocked') return { tone: 'bad', text: 'That name isn’t allowed on the board. Please pick another.' };
      return { tone: 'bad', text: 'This run couldn’t be verified by the server, so it wasn’t added to the board.' };
    case 'blocked_client':
      return { tone: 'bad', text: 'This run’s data didn’t pass the game’s own checks, so it wasn’t sent.' };
    case 'rate_limited':
      return { tone: 'warn', text: 'Too many submissions right now — wait a minute and try again.' };
    case 'throttled':
      return { tone: 'warn', text: 'Hold on a moment before submitting again.' };
    case 'offline':
      return { tone: 'warn', text: 'You’re offline. Your score is saved on this device and will be sent when you reconnect.' };
    case 'unavailable':
      return { tone: 'warn', text: 'The leaderboard service didn’t respond. Your score is saved and will be retried later.' };
    case 'malformed':
      return { tone: 'bad', text: 'The server’s reply couldn’t be read, so the result is unknown.' };
    case 'not_configured':
      return { tone: 'idle', text: 'Global board not connected yet — this run is saved to your personal records.' };
    case 'name_invalid':
      return { tone: 'bad', text: 'Enter a name of 1–20 characters (no < or >).' };
    case 'not_eligible':
      return { tone: 'idle', text: 'Only solo Endless runs go on the global board.' };
    default:
      return { tone: 'idle', text: '' };
  }
}

export function rankImprovementText(imp) {
  if (!imp) return '';
  if (imp.kind === 'first') return 'Your first ranked run';
  if (imp.kind === 'up') return `▲ ${formatScore(imp.places)} place${imp.places === 1 ? '' : 's'} above your previous best rank`;
  if (imp.kind === 'same') return 'Matches your best rank';
  return `Your best rank is still ${imp.places} place${imp.places === 1 ? '' : 's'} higher`;
}

// ---------------------------------------------------------------------------
// DOM builders
// ---------------------------------------------------------------------------

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function replaceChildren(container, fragment) {
  while (container.firstChild) container.removeChild(container.firstChild);
  container.appendChild(fragment);
}

function carLabel(carId, carName) {
  return (carName && carName(carId)) || carId || '';
}

function podiumCard(doc, entry, carName) {
  const card = el(doc, 'li', `lb-podium-card place-${entry.rank}${entry.isOwn ? ' is-own' : ''}`);
  card.setAttribute('aria-label', `Rank ${entry.rank}: ${entry.playerName}, ${formatScore(entry.score)} points${entry.isOwn ? ' (you)' : ''}`);
  const medal = el(doc, 'span', 'lb-podium-medal', String(entry.rank));
  medal.setAttribute('aria-hidden', 'true');
  card.appendChild(medal);
  const avatar = el(doc, 'span', 'lb-avatar', initialsFor(entry.playerName));
  avatar.setAttribute('aria-hidden', 'true');
  card.appendChild(avatar);
  const name = el(doc, 'span', 'lb-podium-name', entry.playerName);
  name.title = entry.playerName;
  card.appendChild(name);
  if (entry.isOwn) card.appendChild(el(doc, 'span', 'lb-you-tag', 'YOU'));
  card.appendChild(el(doc, 'span', 'lb-podium-score', formatScore(entry.score)));
  card.appendChild(el(doc, 'span', 'lb-podium-meta', `${formatKm(entry.distanceKm)} · ${carLabel(entry.carId, carName)}`));
  card.appendChild(el(doc, 'span', 'lb-podium-step'));
  return card;
}

function tableRow(doc, entry, carName) {
  const row = el(doc, 'li', `lb-row${entry.isOwn ? ' is-own' : ''}`);
  row.setAttribute('aria-label', `Rank ${entry.rank}: ${entry.playerName}, ${formatScore(entry.score)} points, ${formatKm(entry.distanceKm)}${entry.isOwn ? ' (you)' : ''}`);
  const rank = el(doc, 'span', 'lb-cell-rank', `#${entry.rank}`);
  if (entry.tiedWithPrevious || entry.tiedWithNext) {
    rank.appendChild(el(doc, 'span', 'lb-tie', '='));
    rank.title = 'Tied score — the server ranks the shorter run first, then the earlier submission';
  }
  row.appendChild(rank);
  const who = el(doc, 'span', 'lb-cell-player');
  const avatar = el(doc, 'span', 'lb-avatar sm', initialsFor(entry.playerName));
  avatar.setAttribute('aria-hidden', 'true');
  who.appendChild(avatar);
  const name = el(doc, 'span', 'lb-name', entry.playerName);
  name.title = entry.playerName;
  who.appendChild(name);
  if (entry.isOwn) who.appendChild(el(doc, 'span', 'lb-you-tag', 'YOU'));
  row.appendChild(who);
  row.appendChild(el(doc, 'span', 'lb-cell-car', carLabel(entry.carId, carName)));
  row.appendChild(el(doc, 'span', 'lb-cell-dist', formatKm(entry.distanceKm)));
  row.appendChild(el(doc, 'span', 'lb-cell-score', formatScore(entry.score)));
  return row;
}

/** Podium + ranked rows. Empty containers when the board has no entries. */
export function renderBoard({ doc, podiumEl, tableEl, vm, carName }) {
  const podiumFrag = doc.createDocumentFragment();
  for (const entry of vm.podium) podiumFrag.appendChild(podiumCard(doc, entry, carName));
  replaceChildren(podiumEl, podiumFrag);
  podiumEl.hidden = vm.podium.length === 0;

  const rowsFrag = doc.createDocumentFragment();
  for (const entry of vm.rows) rowsFrag.appendChild(tableRow(doc, entry, carName));
  replaceChildren(tableEl, rowsFrag);
  tableEl.hidden = vm.rows.length === 0;
}

/** Skeleton rows while loading (no fake names or numbers). */
export function renderSkeleton({ doc, podiumEl, tableEl, rows = 6 }) {
  const podiumFrag = doc.createDocumentFragment();
  for (let i = 1; i <= 3; i++) {
    const card = el(doc, 'li', `lb-podium-card place-${i} is-skeleton`);
    card.setAttribute('aria-hidden', 'true');
    card.appendChild(el(doc, 'span', 'lb-podium-step'));
    podiumFrag.appendChild(card);
  }
  replaceChildren(podiumEl, podiumFrag);
  podiumEl.hidden = false;
  const rowsFrag = doc.createDocumentFragment();
  for (let i = 0; i < rows; i++) {
    const row = el(doc, 'li', 'lb-row is-skeleton');
    row.setAttribute('aria-hidden', 'true');
    rowsFrag.appendChild(row);
  }
  replaceChildren(tableEl, rowsFrag);
  tableEl.hidden = false;
}

export function clearBoard({ podiumEl, tableEl }) {
  while (podiumEl.firstChild) podiumEl.removeChild(podiumEl.firstChild);
  while (tableEl.firstChild) tableEl.removeChild(tableEl.firstChild);
  podiumEl.hidden = true;
  tableEl.hidden = true;
}

export function renderNotice({ doc, noticeEl, notice }) {
  const frag = doc.createDocumentFragment();
  if (notice) {
    frag.appendChild(el(doc, 'strong', 'lb-notice-title', notice.title));
    frag.appendChild(el(doc, 'span', 'lb-notice-body', notice.body));
  }
  replaceChildren(noticeEl, frag);
  noticeEl.hidden = !notice;
  noticeEl.dataset.tone = notice ? notice.tone : '';
}

export function renderStatusPill(pillEl, state) {
  const { tone, text } = availabilityLabel(state);
  pillEl.textContent = text;
  pillEl.dataset.tone = tone;
}

/**
 * Segmented controls for periods/categories. Unsupported options render
 * disabled with a "needs backend" note — visible roadmap, never a control
 * that pretends to work.
 */
export function renderSegments({ doc, container, kind, activeId }) {
  const options = kind === 'period' ? ALL_PERIODS : ALL_CATEGORIES;
  const supported = kind === 'period' ? LEADERBOARD_CAPABILITIES.periods : LEADERBOARD_CAPABILITIES.categories;
  const frag = doc.createDocumentFragment();
  for (const opt of options) {
    const isSupported = supported.includes(opt.id);
    const btn = el(doc, 'button', `lb-seg-btn${opt.id === activeId ? ' active' : ''}`, opt.label);
    btn.type = 'button';
    btn.dataset.value = opt.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', opt.id === activeId ? 'true' : 'false');
    if (!isSupported) {
      btn.disabled = true;
      btn.setAttribute('aria-disabled', 'true');
      btn.title = 'Needs leaderboard backend support (not in contract v1)';
      btn.appendChild(el(doc, 'span', 'lb-seg-soon', 'Soon'));
    }
    frag.appendChild(btn);
  }
  replaceChildren(container, frag);
}

function recordTile(doc, label, value, sub) {
  const tile = el(doc, 'div', 'lb-rec-tile');
  tile.appendChild(el(doc, 'span', 'lb-rec-label', label));
  tile.appendChild(el(doc, 'span', 'lb-rec-value', value));
  if (sub) tile.appendChild(el(doc, 'span', 'lb-rec-sub', sub));
  return tile;
}

/** Personal records panel. Only metrics present in `records` are drawn. */
export function renderPersonalRecords({ doc, el: container, records, carName }) {
  const frag = doc.createDocumentFragment();
  if (!records || (!records.bestScore && !records.totalRuns)) {
    frag.appendChild(el(doc, 'p', 'lb-rec-empty', 'No solo Endless runs recorded on this device yet. Finish a run to start your records.'));
    replaceChildren(container, frag);
    return;
  }
  const grid = el(doc, 'div', 'lb-rec-grid');
  if (records.bestScore) {
    grid.appendChild(recordTile(
      doc,
      'Personal best',
      formatScore(records.bestScore),
      records.bestScoreRun ? formatShortDate(records.bestScoreRun.finishedAt) : (records.bestScoreIsLegacy ? 'Before records began' : ''),
    ));
  }
  if (records.longestDistanceKm !== null) {
    grid.appendChild(recordTile(doc, 'Longest distance', formatKm(records.longestDistanceKm), 'Recorded runs'));
  }
  if (records.bestRank) {
    grid.appendChild(recordTile(doc, 'Best global rank', `#${formatScore(records.bestRank.rank)}`, `At submission · ${formatShortDate(records.bestRank.at)}`));
  }
  if (records.previousBest !== null) {
    grid.appendChild(recordTile(doc, 'Previous best', formatScore(records.previousBest), records.improvement ? `+${formatScore(records.improvement.delta)} since` : ''));
  }
  frag.appendChild(grid);

  if (records.recentRuns && records.recentRuns.length) {
    frag.appendChild(el(doc, 'div', 'lb-rec-subhead', 'Recent runs'));
    const list = el(doc, 'ol', 'lb-recent');
    for (const run of records.recentRuns) {
      const item = el(doc, 'li', 'lb-recent-row');
      item.appendChild(el(doc, 'span', 'lb-recent-score', formatScore(run.score)));
      item.appendChild(el(doc, 'span', 'lb-recent-meta', `${formatKm(run.distanceKm)} · ${carLabel(run.carId, carName)}`));
      const s = run.submission;
      let badge = 'Local';
      if (s && (s.state === 'accepted' || s.state === 'duplicate')) badge = s.rank ? `#${formatScore(s.rank)}` : 'Posted';
      else if (s && s.state === 'rejected') badge = 'Not verified';
      else if (s && (s.state === 'offline' || s.state === 'unavailable')) badge = 'Queued';
      else if (s && s.state === 'pending') badge = 'Pending';
      item.appendChild(el(doc, 'span', 'lb-recent-badge', badge));
      list.appendChild(item);
    }
    frag.appendChild(list);
  }
  replaceChildren(container, frag);
}

export function renderSubmitStatus(statusEl, result) {
  const { tone, text } = submissionMessage(result);
  statusEl.textContent = text;
  statusEl.dataset.tone = tone;
}
