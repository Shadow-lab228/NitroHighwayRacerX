/**
 * Leaderboard controller (Phase LB.1) — glue between the menu/game-over
 * DOM, the network client and the pure logic. main.js creates one and
 * calls three hooks: openScreen(), onRaceStart(), onRaceFinished().
 *
 * Performance contract: nothing here is called from the simulation loop.
 * Network calls happen only when the Leaderboard screen opens, when the
 * player presses Submit / Refresh / Load more, or when the browser comes
 * back online while the player is NOT racing. No polling, no timers.
 */

import {
  LEADERBOARD_CAPABILITIES,
  MIN_DURATION_MS,
  PLAYER_NAME_STORAGE_KEY,
  RUN_HISTORY_STORAGE_KEY,
  addRunToHistory,
  buildBoardViewModel,
  buildSubmission,
  checkPlausibility,
  createSubmitGate,
  derivePersonalRecords,
  isFinalSubmissionState,
  isRetryableSubmissionState,
  nextRequestLimit,
  ownEntryKeys,
  parseRunHistory,
  rankImprovement,
  summarizeRunResult,
  updateRunSubmission,
  validatePlayerName,
  entryMatchKey,
} from './leaderboard.js';
import { createSubmissionOutbox } from './leaderboardApi.js';
import {
  boardNotice,
  clearBoard,
  formatScore,
  rankImprovementText,
  renderBoard,
  renderNotice,
  renderPersonalRecords,
  renderSegments,
  renderSkeleton,
  renderStatusPill,
  renderSubmitStatus,
} from './leaderboardView.js';

function safeGet(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage, key, value) {
  try {
    storage.setItem(key, value);
  } catch {
    /* storage disabled/full — records are best-effort */
  }
}

/**
 * @param {object} deps
 * @param {Document} deps.doc
 * @param {Window} deps.win
 * @param {Storage} deps.storage
 * @param {object} deps.client           createLeaderboardClient(...)
 * @param {Array<{id,name}>} deps.carRoster
 * @param {(id:string)=>string} deps.carName
 * @param {()=>string} deps.getDefaultName
 * @param {()=>boolean} deps.isRacing     true while the simulation runs
 * @param {()=>void} [deps.playClick]
 * @param {{entries:Array, ownIndex:number}|null} [deps.preview]
 */
export function createLeaderboardController(deps) {
  const { doc, win, storage, client, carRoster, carName, getDefaultName, isRacing, playClick = () => {}, preview = null } = deps;
  const $ = (id) => doc.getElementById(id);
  const ui = {
    pill: $('lbStatusPill'),
    refresh: $('lbRefreshBtn'),
    periodTabs: $('lbPeriodTabs'),
    categoryTabs: $('lbCategoryTabs'),
    carFilter: $('lbCarFilter'),
    records: $('lbRecords'),
    notice: $('lbNotice'),
    podium: $('lbPodium'),
    table: $('lbTable'),
    tableHead: doc.querySelector('.lb-table-head'),
    loadMore: $('lbLoadMore'),
    footNote: $('lbFootNote'),
    result: $('lbResult'),
    resPb: $('lbResPbBadge'),
    resFinal: $('lbResFinal'),
    resPrev: $('lbResPrev'),
    resRank: $('lbResRank'),
    resImprove: $('lbResImprove'),
    form: $('lbSubmitForm'),
    nameInput: $('lbNameInput'),
    submitBtn: $('lbSubmitBtn'),
    status: $('lbSubmitStatus'),
  };
  if (!ui.table || !ui.result) return null; // markup missing — feature off, game unaffected

  const outbox = createSubmissionOutbox({ storage });
  const gate = createSubmitGate();
  const view = {
    period: 'all',
    category: 'score',
    carId: 'all',
    requestLimit: LEADERBOARD_CAPABILITIES.pageSize,
    visibleCount: LEADERBOARD_CAPABILITIES.pageSize,
    entries: [],
    state: client.configured ? 'idle' : 'not_configured',
    loadToken: 0,
  };
  let history = parseRunHistory(safeGet(storage, RUN_HISTORY_STORAGE_KEY));
  let currentRun = null; // { clientRunId, input, eligible, state }
  let submitting = false;

  function saveHistory() {
    safeSet(storage, RUN_HISTORY_STORAGE_KEY, JSON.stringify(history));
  }

  function legacyBest() {
    return Number(safeGet(storage, 'highScore')) || 0;
  }

  function records() {
    return derivePersonalRecords(history, { legacyBestScore: legacyBest() });
  }

  // ------------------------------------------------------------------
  // Board screen
  // ------------------------------------------------------------------

  function ownKeys() {
    if (preview && preview.entries[preview.ownIndex]) {
      return new Set([entryMatchKey(preview.entries[preview.ownIndex])]);
    }
    return ownEntryKeys(history);
  }

  function renderRecordsPanel() {
    renderPersonalRecords({ doc, el: ui.records, records: records(), carName });
  }

  function renderFoot(vm) {
    ui.loadMore.hidden = !vm.hasMore;
    const notes = [];
    if (vm.atContractCap && !vm.hasMore) notes.push('Showing the top 100 — the most the leaderboard service returns.');
    const rec = records();
    if (!preview && rec.bestRank && !vm.ownEntryVisible && view.state === 'ok') {
      notes.push(`Your best rank at submission: #${formatScore(rec.bestRank.rank)}.`);
    }
    ui.footNote.textContent = notes.join(' ');
  }

  function drawBoard() {
    const state = preview ? 'preview' : view.state;
    renderStatusPill(ui.pill, state === 'idle' ? 'loading' : state);
    if (state === 'loading' && !view.entries.length) {
      renderNotice({ doc, noticeEl: ui.notice, notice: null });
      renderSkeleton({ doc, podiumEl: ui.podium, tableEl: ui.table });
      ui.loadMore.hidden = true;
      ui.footNote.textContent = '';
      return;
    }
    const showData = state === 'ok' || state === 'preview' || (state === 'loading' && view.entries.length);
    let notice = boardNotice(state, { dropped: view.dropped || 0 });
    if (showData) {
      const vm = buildBoardViewModel(view.entries, {
        ownKeys: ownKeys(),
        visibleCount: view.visibleCount,
        requestedLimit: preview ? 0 : view.requestLimit,
      });
      if (vm.isEmpty && !notice) {
        notice = {
          tone: 'idle',
          title: view.carId === 'all' ? 'No scores yet' : 'No scores with this car yet',
          body: 'Finish a solo Endless run and submit it to claim the top spot.',
        };
      }
      renderNotice({ doc, noticeEl: ui.notice, notice });
      renderBoard({ doc, podiumEl: ui.podium, tableEl: ui.table, vm, carName });
      if (ui.tableHead) ui.tableHead.hidden = vm.rows.length === 0;
      renderFoot(vm);
    } else {
      renderNotice({ doc, noticeEl: ui.notice, notice });
      clearBoard({ podiumEl: ui.podium, tableEl: ui.table });
      if (ui.tableHead) ui.tableHead.hidden = true;
      ui.loadMore.hidden = true;
      ui.footNote.textContent = '';
    }
  }

  async function loadBoard({ force = false } = {}) {
    if (preview) {
      const filtered = view.carId === 'all'
        ? preview.entries
        : preview.entries.filter((e) => e.carId === view.carId).map((e, i) => ({ ...e, rank: i + 1 }));
      view.entries = filtered;
      view.state = 'ok';
      drawBoard();
      return;
    }
    if (!client.configured) {
      view.state = 'not_configured';
      view.entries = [];
      drawBoard();
      return;
    }
    const token = ++view.loadToken;
    view.state = 'loading';
    drawBoard();
    const res = await client.fetchScores({ carId: view.carId, limit: view.requestLimit, force });
    if (token !== view.loadToken) return; // a newer request superseded this one
    view.state = res.state;
    view.dropped = res.dropped || 0;
    view.entries = res.state === 'ok' ? res.entries : [];
    drawBoard();
  }

  function resetPaging() {
    view.requestLimit = LEADERBOARD_CAPABILITIES.pageSize;
    view.visibleCount = LEADERBOARD_CAPABILITIES.pageSize;
  }

  function renderControls() {
    renderSegments({ doc, container: ui.periodTabs, kind: 'period', activeId: view.period });
    renderSegments({ doc, container: ui.categoryTabs, kind: 'category', activeId: view.category });
    if (ui.carFilter && ui.carFilter.options.length <= 1) {
      for (const car of carRoster) {
        const opt = doc.createElement('option');
        opt.value = car.id;
        opt.textContent = car.name;
        ui.carFilter.appendChild(opt);
      }
    }
    if (ui.carFilter) ui.carFilter.disabled = !LEADERBOARD_CAPABILITIES.carFilter;
  }

  function openScreen() {
    renderRecordsPanel();
    loadBoard();
    flushOutbox();
  }

  // ------------------------------------------------------------------
  // Submission + outbox
  // ------------------------------------------------------------------

  function recordSubmission(clientRunId, result, playerName) {
    history = updateRunSubmission(history, clientRunId, {
      state: result.state,
      rank: Number.isInteger(result.rank) ? result.rank : null,
      playerName: playerName || '',
      at: new Date().toISOString(),
    });
    saveHistory();
  }

  function flushOutbox() {
    if (preview || !client.configured || isRacing()) return;
    outbox.flush(client, {
      onResult(clientRunId, result) {
        const queued = history.find((r) => r.clientRunId === clientRunId);
        recordSubmission(clientRunId, result, queued && queued.submission ? queued.submission.playerName : '');
        if (currentRun && currentRun.clientRunId === clientRunId) applyResultToPanel(result);
        renderRecordsPanel();
      },
    });
  }

  function setFormEnabled(enabled) {
    ui.submitBtn.disabled = !enabled;
    ui.nameInput.disabled = !enabled;
  }

  function applyResultToPanel(result) {
    if (!currentRun) return;
    currentRun.state = result.state;
    currentRun.category = result.category || null;
    renderSubmitStatus(ui.status, result);
    const final = isFinalSubmissionState(result.state);
    const nameProblem = result.state === 'rejected' && (result.category === 'name' || result.category === 'name_blocked');
    if (result.state === 'accepted' || result.state === 'duplicate') {
      ui.resRank.textContent = Number.isInteger(result.rank) ? `#${formatScore(result.rank)}` : 'Posted';
      const imp = rankImprovement(currentRun.previousBestRank, result.rank);
      ui.resImprove.textContent = rankImprovementText(imp);
      ui.resImprove.hidden = !imp;
      ui.resImprove.dataset.kind = imp ? imp.kind : '';
      client.clearCache();
    } else if (result.state === 'pending') {
      ui.resRank.textContent = 'Pending';
    }
    ui.form.hidden = final && !nameProblem;
    setFormEnabled(!final || nameProblem);
    ui.submitBtn.textContent = isRetryableSubmissionState(result.state) || result.state === 'rate_limited' ? 'Retry' : 'Submit score';
  }

  async function submitCurrentRun() {
    if (!currentRun || submitting || preview) return;
    if (!currentRun.eligible) return;
    // A run with a final answer is never resubmitted — except a name
    // rejection, where the player may fix the name and try again (same
    // clientRunId, so the server still sees at most one stored run).
    const nameRetry = currentRun.state === 'rejected' && (currentRun.category === 'name' || currentRun.category === 'name_blocked');
    if (currentRun.state && isFinalSubmissionState(currentRun.state) && !nameRetry) return;
    const name = validatePlayerName(ui.nameInput.value);
    if (!name.ok) {
      renderSubmitStatus(ui.status, { state: 'name_invalid' });
      ui.nameInput.focus();
      return;
    }
    if (!client.configured) {
      renderSubmitStatus(ui.status, { state: 'not_configured' });
      return;
    }
    const slot = gate.tryAcquire();
    if (!slot.ok) {
      renderSubmitStatus(ui.status, { state: 'throttled' });
      return;
    }
    safeSet(storage, PLAYER_NAME_STORAGE_KEY, name.value);
    const run = currentRun;
    const payload = buildSubmission({ ...run.input, playerName: name.value });
    renderSubmitStatus(ui.status, { state: 'validating' });
    const check = checkPlausibility(payload);
    if (!check.ok) {
      // Never send what the game itself knows is malformed.
      recordSubmission(run.clientRunId, { state: 'blocked_client' }, name.value);
      applyResultToPanel({ state: 'rejected', category: 'client' });
      renderSubmitStatus(ui.status, { state: 'blocked_client' });
      return;
    }
    submitting = true;
    setFormEnabled(false);
    renderSubmitStatus(ui.status, { state: 'submitting' });
    let result;
    try {
      result = await client.submitScore(payload);
    } finally {
      submitting = false;
    }
    if (isRetryableSubmissionState(result.state)) outbox.enqueue(payload);
    else outbox.remove(payload.clientRunId);
    recordSubmission(run.clientRunId, result, name.value);
    if (currentRun === run) applyResultToPanel(result);
    renderRecordsPanel();
  }

  // ------------------------------------------------------------------
  // Race hooks
  // ------------------------------------------------------------------

  /** Called at race start; returns nothing. Hides any previous result. */
  function onRaceStart() {
    currentRun = null;
    ui.result.hidden = true;
  }

  /**
   * @param {object} run
   * @param {boolean} run.eligible       solo Endless (not multiplayer)
   * @param {number} run.score
   * @param {number} run.previousBest    personal best snapshotted at race start
   * @param {number} run.distanceKm
   * @param {number} run.durationMs      simulated time
   * @param {string} run.carId
   * @param {string} run.envMode
   * @param {object} run.trackerSnapshot
   * @param {string} run.clientRunId
   * @param {string} run.finishedAt
   */
  function onRaceFinished(run) {
    if (!run.eligible) {
      currentRun = null;
      ui.result.hidden = true;
      return;
    }
    const before = records();
    history = addRunToHistory(history, {
      clientRunId: run.clientRunId,
      score: run.score,
      distanceKm: run.distanceKm,
      durationMs: run.durationMs,
      carId: run.carId,
      finishedAt: run.finishedAt,
      submission: null,
    });
    saveHistory();

    const summary = summarizeRunResult({ score: run.score, previousBest: run.previousBest });
    const longEnough = run.durationMs >= MIN_DURATION_MS;
    currentRun = {
      clientRunId: run.clientRunId,
      eligible: longEnough,
      state: null,
      previousBestRank: before.bestRank ? before.bestRank.rank : null,
      input: {
        score: run.score,
        distanceKm: run.distanceKm,
        durationMs: run.durationMs,
        carId: run.carId,
        envMode: run.envMode,
        trackerSnapshot: run.trackerSnapshot,
        clientRunId: run.clientRunId,
        finishedAt: run.finishedAt,
      },
    };

    ui.result.hidden = false;
    ui.resFinal.textContent = formatScore(summary.finalScore);
    ui.resPrev.textContent = summary.previousBest ? formatScore(summary.previousBest) : '—';
    ui.resRank.textContent = '—';
    ui.resPb.hidden = !summary.isNewPersonalBest;
    ui.resPb.textContent = summary.previousBest
      ? `NEW PERSONAL BEST · +${formatScore(summary.personalBestDelta)}`
      : 'FIRST RECORDED BEST';
    ui.resImprove.hidden = true;
    ui.submitBtn.textContent = 'Submit score';

    if (preview) {
      ui.form.hidden = true;
      ui.status.textContent = 'Preview mode — submissions are disabled.';
      ui.status.dataset.tone = 'preview';
    } else if (!longEnough) {
      ui.form.hidden = true;
      ui.status.textContent = 'Runs shorter than 10 seconds can’t be ranked.';
      ui.status.dataset.tone = 'idle';
    } else if (!client.configured) {
      ui.form.hidden = true;
      renderSubmitStatus(ui.status, { state: 'not_configured' });
    } else {
      ui.form.hidden = false;
      setFormEnabled(true);
      if (!ui.nameInput.value) {
        ui.nameInput.value = validatePlayerName(safeGet(storage, PLAYER_NAME_STORAGE_KEY) || getDefaultName()).value;
      }
      renderSubmitStatus(ui.status, { state: null });
    }
  }

  // ------------------------------------------------------------------
  // Wiring
  // ------------------------------------------------------------------

  renderControls();
  renderRecordsPanel();
  drawBoard();

  ui.refresh.addEventListener('click', () => {
    playClick();
    renderRecordsPanel();
    loadBoard({ force: true });
  });

  ui.loadMore.addEventListener('click', () => {
    playClick();
    view.visibleCount += LEADERBOARD_CAPABILITIES.pageSize;
    const rest = view.entries.filter((e) => e.rank > 3).length + Math.min(3, view.entries.length);
    if (!preview && view.visibleCount > rest && view.requestLimit < LEADERBOARD_CAPABILITIES.maxLimit) {
      view.requestLimit = nextRequestLimit(view.requestLimit);
      loadBoard();
    } else {
      drawBoard();
    }
  });

  if (ui.carFilter) {
    ui.carFilter.addEventListener('change', () => {
      view.carId = ui.carFilter.value || 'all';
      resetPaging();
      loadBoard();
    });
  }

  // Period/category: only supported options are enabled (see renderSegments).
  for (const [container, key] of [[ui.periodTabs, 'period'], [ui.categoryTabs, 'category']]) {
    container.addEventListener('click', (e) => {
      const btn = e.target.closest ? e.target.closest('button[data-value]') : null;
      if (!btn || btn.disabled || btn.dataset.value === view[key]) return;
      playClick();
      view[key] = btn.dataset.value;
      renderControls();
      resetPaging();
      loadBoard();
    });
  }

  ui.form.addEventListener('submit', (e) => {
    e.preventDefault();
    playClick();
    submitCurrentRun();
  });

  // Typing a name must not trigger the game's global hotkeys (Q pause,
  // Enter = race again, T/C/M/…): keep key events inside the field.
  for (const type of ['keydown', 'keyup']) {
    ui.nameInput.addEventListener(type, (e) => e.stopPropagation());
  }

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('online', () => flushOutbox());
  }

  return {
    openScreen,
    onRaceStart,
    onRaceFinished,
    flushOutbox,
    /** test/debug hook */
    _state: () => ({ view: { ...view }, history: [...history], currentRun }),
  };
}
