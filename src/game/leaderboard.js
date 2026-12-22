/**
 * Global leaderboard — pure, DOM-free logic (Phase LB.1).
 *
 * Split of responsibilities (agreed with Omkumar): he owns the backend
 * (backend/leaderboard, Cloudflare Workers + D1, "contract v1"); this
 * module is the client half — run tracking, submission building, client
 * guardrails, response validation, ranking view-models and personal
 * records. Everything here is deterministic so it can be unit-tested in
 * the house style; src/game/leaderboardApi.js does the networking and
 * src/game/leaderboardView.js does the DOM. main.js wires all three in.
 *
 * The contract in one paragraph: a submission decomposes the final score
 * into `continuousScore` (the speed integral, plus the small skill-reward
 * trickle — see grantNitroReward in main.js) and a `bonusLedger` of the
 * six discrete event bonuses. `continuousScore + sum(ledger) ≈ score` by
 * construction, so the backend can audit a run with arithmetic instead of
 * trust. `clientRunId` makes retries idempotent. The SERVER is the only
 * authority on whether a run counts — nothing in this file verifies a
 * score, it only refuses to send obviously malformed ones.
 *
 * Full contract + open backend requirements: docs/leaderboard/CONTRACT.md.
 */

// ---------------------------------------------------------------------------
// Contract constants (derived from the game's own scoring code in main.js
// and cross-checked against backend/leaderboard/src/validation.js)
// ---------------------------------------------------------------------------

export const CONTRACT_VERSION = 1;
/** Back-compat alias used by the earlier mock branch. */
export const SUBMISSION_VERSION = CONTRACT_VERSION;

/** Fixed-value bonus events: type -> points per event. */
export const BONUS_UNIT_POINTS = Object.freeze({
  boostPad: 600,
  nitroPickup: 350,
  barrel: 300,
  barrier: 200,
});

/** Canonical ledger order used in every payload. */
export const BONUS_TYPES = Object.freeze(['boostPad', 'nitroPickup', 'barrel', 'barrier', 'airTime', 'drift']);

/** airTime bonus = floor(airSeconds * 1400) (main.js). */
export const AIR_TIME_POINTS_PER_SEC = 1400;

/** Per-car boost caps (km/h) — mirrors src/config/cars.js CAR_ROSTER. */
export const CAR_BOOST_MAX_KMH = Object.freeze({
  'apex-rs': 320,
  'viper-gtr': 355,
  'solaris-v10': 390,
  'nitro-xgt': 420,
  'hyperion-450': 450,
});

/**
 * Client guardrail limits. These reject only what can never come from an
 * honest run of this build (non-finite numbers, negative values, physics
 * the engine cannot produce). They are deliberately no stricter than the
 * server: where a server bound could false-positive on an honest run, the
 * client leaves the decision to the server.
 */
export const MAX_SCORE_RATE_PER_SEC = 1100; // hard continuous ceiling ≈ 939 pts/s + headroom
export const MAX_DISTANCE_KM_PER_SEC = 0.125; // 450 km/h
export const PEAK_SPEED_TOLERANCE_KMH = 5;
export const MIN_DURATION_MS = 10_000;
export const MAX_DURATION_MS = 6 * 60 * 60 * 1000;
export const FINISHED_AT_FUTURE_SLACK_MS = 5 * 60 * 1000;
export const RECONCILE_TOLERANCE = 0.01;
export const RECONCILE_MIN_DRIFT = 50;
export const MAX_LEDGER_ITEMS = 16;
export const CLIENT_RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{8,80}$/;

export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 20;

/**
 * What the deployed backend contract (v1) actually supports. The UI reads
 * this so it never offers a control that silently does nothing. When
 * Omkumar ships a feature (e.g. a `period` query param), flip it here.
 */
export const LEADERBOARD_CAPABILITIES = Object.freeze({
  periods: Object.freeze(['all']), // daily / weekly need backend support
  categories: Object.freeze(['score']), // distance ranking needs backend support
  carFilter: true, // GET /api/scores?carId=
  maxLimit: 100, // GET clamps limit to 1..100, no offset/cursor
  pageSize: 25,
  avatars: false, // no avatar field in the contract
  rankHistory: false, // no historical ranks -> no movement arrows
});

export const ALL_PERIODS = Object.freeze([
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'all', label: 'All-time' },
]);

export const ALL_CATEGORIES = Object.freeze([
  { id: 'score', label: 'Highest score' },
  { id: 'distance', label: 'Longest distance' },
]);

export const PLAYER_NAME_STORAGE_KEY = 'nhrx.leaderboardName';
export const RUN_HISTORY_STORAGE_KEY = 'nhrx.lb.runs.v1';
export const OUTBOX_STORAGE_KEY = 'nhrx.lb.outbox.v1';
export const RUN_HISTORY_LIMIT = 30;

// ---------------------------------------------------------------------------
// Run tracker — fed by main.js at the scoring sites while a run is live
// ---------------------------------------------------------------------------

/**
 * Accumulates the auditable decomposition of one run's score.
 * Invariant (maintained by the main.js wiring): at any moment,
 * continuousScore + ledgerTotal ≈ the game's live `score`, because every
 * `score +=` site in a single-player run feeds exactly one of the two.
 * The multiplayer takedown bonus (+1500) deliberately never reaches this
 * tracker — the board is single-player endless runs only.
 *
 * It also integrates simulated time (one call per fixed 1/60 s step) so
 * the submitted duration is the time the physics actually ran — paused
 * time and dropped frames are excluded, which keeps every rate check
 * (distance/sec, score/sec) consistent with what the engine can produce.
 */
export function createRunTracker() {
  const counts = {};
  const points = {};
  let continuous = 0;
  let peakSpeedKmh = 0;
  let simulatedMs = 0;

  function reset() {
    for (const type of BONUS_TYPES) {
      counts[type] = 0;
      points[type] = 0;
    }
    continuous = 0;
    peakSpeedKmh = 0;
    simulatedMs = 0;
  }
  reset();

  return {
    reset,

    /** Speed-integral points (and the skill-reward trickle) accrue here. */
    addContinuous(amount) {
      if (Number.isFinite(amount) && amount > 0) continuous += amount;
    },

    observeSpeedKmh(kmh) {
      if (Number.isFinite(kmh) && kmh > peakSpeedKmh) peakSpeedKmh = kmh;
    },

    /** One fixed simulation step elapsed. */
    addSimulatedTime(seconds) {
      if (Number.isFinite(seconds) && seconds > 0) simulatedMs += seconds * 1000;
    },

    /**
     * Record one discrete bonus event. Fixed-value types take their unit
     * value when `amount` is omitted; variable types (airTime, drift)
     * require the exact points the game awarded so reconciliation is exact.
     */
    recordBonus(type, amount) {
      if (!BONUS_TYPES.includes(type)) return false;
      const pts = amount === undefined ? BONUS_UNIT_POINTS[type] : amount;
      if (!Number.isFinite(pts) || pts < 0) return false;
      counts[type] += 1;
      points[type] += pts;
      return true;
    },

    snapshot() {
      const bonusLedger = BONUS_TYPES
        .filter((type) => counts[type] > 0)
        .map((type) => ({ type, count: counts[type], points: Math.floor(points[type]) }));
      return {
        bonusLedger,
        continuousScore: Math.floor(continuous),
        peakSpeedKmh: Math.round(peakSpeedKmh),
        ledgerTotal: bonusLedger.reduce((sum, e) => sum + e.points, 0),
        simulatedMs: Math.round(simulatedMs),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

let fallbackIdCounter = 0;

/** UUID for the idempotency key; generated once per race at race start. */
export function generateRunId() {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  fallbackIdCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
  return `run-${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${rand}`;
}

// eslint-disable-next-line no-control-regex
const NAME_DISALLOWED = /[\u0000-\u001F\u007F<>]/;

/**
 * Contract name rule, mirrored from the server's sanitizer: whitespace
 * collapsed, 1–20 chars, no control characters or angle brackets. The
 * server additionally runs a profanity filter; it stays the authority.
 */
export function validatePlayerName(raw) {
  const value = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (value.length < NAME_MIN_LENGTH) return { ok: false, reason: 'empty', value };
  if (value.length > NAME_MAX_LENGTH) return { ok: false, reason: 'too_long', value };
  if (NAME_DISALLOWED.test(value)) return { ok: false, reason: 'characters', value };
  return { ok: true, value };
}

/**
 * Display-safety for names that come BACK from the server (untrusted):
 * strip control and bidi-override characters, collapse whitespace, clamp
 * length. Rendering always goes through textContent as well.
 */
export function sanitizeDisplayName(raw) {
  const cleaned = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, NAME_MAX_LENGTH) || 'Racer';
}

/** ENVIRONMENT_MODES entries carry display names ('☀ SUNNY AFTERNOON'), no id — slugify. */
export function envModeIdFromName(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// ---------------------------------------------------------------------------
// Payload builder (POST /api/scores body, contract v1)
// ---------------------------------------------------------------------------

export function buildSubmission(input) {
  const snap = input.trackerSnapshot || {
    bonusLedger: input.bonusLedger || [],
    continuousScore: input.continuousScore || 0,
    peakSpeedKmh: input.peakSpeedKmh || 0,
  };
  const finishedAtIso = input.finishedAt instanceof Date
    ? input.finishedAt.toISOString()
    : new Date(input.finishedAt ?? Date.now()).toISOString();
  return {
    version: CONTRACT_VERSION,
    playerName: validatePlayerName(input.playerName).value,
    score: Math.floor(input.score || 0),
    distanceKm: Number((input.distanceKm || 0).toFixed(3)),
    durationMs: Math.round(input.durationMs || 0),
    carId: String(input.carId ?? ''),
    envMode: String(input.envMode ?? ''),
    peakSpeedKmh: Math.round(snap.peakSpeedKmh || 0),
    bonusLedger: (snap.bonusLedger || []).map((e) => ({
      type: e.type,
      count: Math.floor(e.count),
      points: Math.floor(e.points),
    })),
    continuousScore: Math.floor(snap.continuousScore || 0),
    clientRunId: String(input.clientRunId ?? ''),
    finishedAt: finishedAtIso,
  };
}

// ---------------------------------------------------------------------------
// Client guardrails. One job: refuse to send payloads that are malformed or
// physically impossible for this build. An honest run NEVER fails here.
// Not a verifier — the browser is untrusted and the server decides.
// ---------------------------------------------------------------------------

export function checkPlausibility(payload, nowMs = Date.now()) {
  const reject = (reason) => ({ ok: false, reason });

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return reject('shape');
  if (payload.version !== CONTRACT_VERSION) return reject('version');
  const name = validatePlayerName(payload.playerName);
  if (!name.ok) return reject('name');
  if (typeof payload.clientRunId !== 'string' || !CLIENT_RUN_ID_PATTERN.test(payload.clientRunId)) {
    return reject('run_id');
  }
  if (typeof payload.carId !== 'string' || !Object.hasOwn(CAR_BOOST_MAX_KMH, payload.carId)) {
    return reject('car');
  }
  if (typeof payload.envMode !== 'string' || !payload.envMode.trim() || payload.envMode.length > 40) {
    return reject('env_mode');
  }

  for (const field of ['score', 'continuousScore', 'distanceKm', 'durationMs', 'peakSpeedKmh']) {
    if (!isFiniteNumber(payload[field])) return reject(`non_finite_${field}`);
    if (payload[field] < 0) return reject(`negative_${field}`);
  }

  if (payload.durationMs < MIN_DURATION_MS) return reject('duration_too_short');
  if (payload.durationMs > MAX_DURATION_MS) return reject('duration_too_long');
  const durationSec = payload.durationMs / 1000;

  const finishedMs = Date.parse(payload.finishedAt);
  if (typeof payload.finishedAt !== 'string' || !Number.isFinite(finishedMs)) return reject('finished_at');
  if (finishedMs > nowMs + FINISHED_AT_FUTURE_SLACK_MS) return reject('finished_in_future');

  if (!Array.isArray(payload.bonusLedger) || payload.bonusLedger.length > MAX_LEDGER_ITEMS) {
    return reject('ledger_shape');
  }
  const seen = new Set();
  let ledgerTotal = 0;
  for (const entry of payload.bonusLedger) {
    if (!entry || typeof entry !== 'object') return reject('ledger_shape');
    if (!BONUS_TYPES.includes(entry.type)) return reject('ledger_unknown_type');
    if (seen.has(entry.type)) return reject('ledger_duplicate_type');
    seen.add(entry.type);
    if (!Number.isInteger(entry.count) || entry.count < 0) return reject('ledger_count');
    if (!isFiniteNumber(entry.points) || entry.points < 0) return reject('ledger_points');
    if (entry.type in BONUS_UNIT_POINTS && entry.points !== entry.count * BONUS_UNIT_POINTS[entry.type]) {
      return reject('ledger_arithmetic');
    }
    ledgerTotal += entry.points;
  }

  // Decomposition must reconcile with the claimed score (same tolerance as the server).
  const decomposed = payload.continuousScore + ledgerTotal;
  const tolerance = Math.max(RECONCILE_MIN_DRIFT, Math.abs(decomposed) * RECONCILE_TOLERANCE);
  if (Math.abs(decomposed - payload.score) > tolerance) return reject('score_mismatch');

  // Rate ceilings from the game's own physics.
  if (payload.score > durationSec * MAX_SCORE_RATE_PER_SEC + ledgerTotal) return reject('score_rate');
  if (payload.distanceKm > durationSec * MAX_DISTANCE_KM_PER_SEC + 0.05) return reject('distance_rate');
  const carCap = CAR_BOOST_MAX_KMH[payload.carId];
  if (payload.peakSpeedKmh > carCap + PEAK_SPEED_TOLERANCE_KMH) return reject('peak_speed');

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Response validation — everything the server sends back is untrusted input
// ---------------------------------------------------------------------------

function parseEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { rank, playerName, score, distanceKm, carId, finishedAt } = raw;
  if (!Number.isInteger(rank) || rank < 1) return null;
  if (typeof playerName !== 'string' || !playerName.trim()) return null;
  if (!isFiniteNumber(score) || score < 0) return null;
  if (!isFiniteNumber(distanceKm) || distanceKm < 0) return null;
  if (typeof carId !== 'string' || carId.length > 40) return null;
  const finishedMs = typeof finishedAt === 'string' ? Date.parse(finishedAt) : NaN;
  if (!Number.isFinite(finishedMs)) return null;
  return {
    rank,
    playerName: sanitizeDisplayName(playerName),
    score: Math.floor(score),
    distanceKm,
    carId,
    finishedAt: new Date(finishedMs).toISOString(),
  };
}

/**
 * Validate a GET /api/scores body. Malformed rows are dropped (counted);
 * a malformed envelope fails the whole response. Entries come back sorted
 * by server rank — the server's order is authoritative, including its
 * tie-break (equal score: shorter run first, then earliest submission).
 */
export function normalizeScoresResponse(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.entries)) {
    return { ok: false, error: 'malformed', entries: [], dropped: 0 };
  }
  const entries = [];
  let dropped = 0;
  const seenRanks = new Set();
  for (const raw of body.entries) {
    const entry = parseEntry(raw);
    if (!entry || seenRanks.has(entry.rank)) {
      dropped += 1;
      continue;
    }
    seenRanks.add(entry.rank);
    entries.push(entry);
  }
  entries.sort((a, b) => a.rank - b.rank);
  return { ok: true, entries, dropped, carId: typeof body.carId === 'string' ? body.carId : 'all' };
}

/** Plain-language buckets for server rejection reasons (never shown raw). */
export function rejectionCategory(reason) {
  const r = String(reason ?? '').toLowerCase();
  if (r.includes('playername')) return r.includes('profanity') ? 'name_blocked' : 'name';
  if (r.includes('clientrunid') || r.includes('version') || r.includes('json') || r.includes('body')) return 'client';
  return 'unverified';
}

/**
 * Map a POST /api/scores HTTP result onto one submission state.
 * States: accepted | duplicate | pending | rejected | rate_limited |
 *         unavailable | malformed. (offline / not_configured are decided
 *         before a request is made — see leaderboardApi.js.)
 */
export function classifySubmitResponse(status, body) {
  const b = body && typeof body === 'object' ? body : {};
  const rank = Number.isInteger(b.rank) && b.rank > 0 ? b.rank : null;
  const scoreId = typeof b.scoreId === 'string' && b.scoreId ? b.scoreId : null;
  if (status === 201 || status === 200) {
    if (!scoreId) return { state: 'malformed' };
    return { state: b.duplicate === true || status === 200 ? 'duplicate' : 'accepted', rank, scoreId };
  }
  if (status === 202) return { state: 'pending', rank, scoreId };
  if (status === 422 || status === 400) {
    return { state: 'rejected', category: rejectionCategory(b.reason ?? b.error) };
  }
  if (status === 429) return { state: 'rate_limited' };
  return { state: 'unavailable' };
}

/** States after which this run must not be submitted again. */
export function isFinalSubmissionState(state) {
  return state === 'accepted' || state === 'duplicate' || state === 'pending' || state === 'rejected';
}

/** States worth keeping in the offline outbox for an idempotent retry. */
export function isRetryableSubmissionState(state) {
  return state === 'offline' || state === 'unavailable';
}

// ---------------------------------------------------------------------------
// Client submission pacing (the server rate-limits 10/min/IP; we stay well
// under it so a double-tap or a retry storm never trips it)
// ---------------------------------------------------------------------------

export function createSubmitGate({ minIntervalMs = 4000, maxPerMinute = 6, now = () => Date.now() } = {}) {
  const stamps = [];
  return {
    /** Returns { ok } or { ok:false, retryInMs }. Records the attempt when ok. */
    tryAcquire() {
      const t = now();
      while (stamps.length && t - stamps[0] > 60_000) stamps.shift();
      const last = stamps[stamps.length - 1];
      if (last !== undefined && t - last < minIntervalMs) {
        return { ok: false, retryInMs: minIntervalMs - (t - last) };
      }
      if (stamps.length >= maxPerMinute) {
        return { ok: false, retryInMs: 60_000 - (t - stamps[0]) };
      }
      stamps.push(t);
      return { ok: true };
    },
  };
}

// ---------------------------------------------------------------------------
// Personal records — local run history (genuine runs on this device)
// ---------------------------------------------------------------------------

function cleanRun(run) {
  if (!run || typeof run !== 'object') return null;
  if (!isFiniteNumber(run.score) || run.score < 0) return null;
  if (!isFiniteNumber(run.distanceKm) || run.distanceKm < 0) return null;
  const finishedMs = Date.parse(run.finishedAt);
  if (!Number.isFinite(finishedMs)) return null;
  return {
    clientRunId: typeof run.clientRunId === 'string' ? run.clientRunId : '',
    score: Math.floor(run.score),
    distanceKm: run.distanceKm,
    durationMs: isFiniteNumber(run.durationMs) ? run.durationMs : 0,
    carId: typeof run.carId === 'string' ? run.carId : '',
    finishedAt: new Date(finishedMs).toISOString(),
    submission: run.submission && typeof run.submission === 'object'
      ? {
          state: String(run.submission.state || ''),
          rank: Number.isInteger(run.submission.rank) ? run.submission.rank : null,
          playerName: typeof run.submission.playerName === 'string' ? run.submission.playerName : '',
          at: typeof run.submission.at === 'string' ? run.submission.at : '',
        }
      : null,
  };
}

export function parseRunHistory(raw) {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(cleanRun).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** Newest-first history, bounded. Replaces an existing entry with the same clientRunId. */
export function addRunToHistory(history, run, limit = RUN_HISTORY_LIMIT) {
  const clean = cleanRun(run);
  if (!clean) return history.slice(0, limit);
  const rest = history.filter((r) => !clean.clientRunId || r.clientRunId !== clean.clientRunId);
  return [clean, ...rest].slice(0, limit);
}

export function updateRunSubmission(history, clientRunId, submission) {
  return history.map((r) => (r.clientRunId === clientRunId ? { ...r, submission: { ...submission } } : r));
}

/**
 * Personal records from real local data. `legacyBestScore` is the game's
 * pre-existing localStorage 'highScore' (all solo runs since install), so
 * the personal best never regresses for players who raced before LB.1.
 * Only metrics that the stored data actually supports are returned; the
 * UI hides any that are null.
 */
export function derivePersonalRecords(history, { legacyBestScore = 0 } = {}) {
  const runs = Array.isArray(history) ? history : [];
  const legacy = isFiniteNumber(legacyBestScore) && legacyBestScore > 0 ? Math.floor(legacyBestScore) : 0;

  // Chronological best-progression over recorded runs.
  const chrono = [...runs].sort((a, b) => Date.parse(a.finishedAt) - Date.parse(b.finishedAt));
  let best = null;
  let previousBest = null;
  for (const run of chrono) {
    if (!best || run.score > best.score) {
      previousBest = best;
      best = run;
    }
  }

  let bestScore = best ? best.score : 0;
  let bestSource = best ? 'history' : null;
  if (legacy > bestScore) {
    bestScore = legacy;
    bestSource = 'legacy';
  }

  let longest = null;
  for (const run of runs) if (!longest || run.distanceKm > longest.distanceKm) longest = run;

  // Best global rank ever returned by the server for this device's runs.
  let bestRank = null;
  for (const run of runs) {
    const s = run.submission;
    if (s && (s.state === 'accepted' || s.state === 'duplicate') && Number.isInteger(s.rank)) {
      if (!bestRank || s.rank < bestRank.rank) bestRank = { rank: s.rank, at: s.at || run.finishedAt, score: run.score };
    }
  }

  const improvement = bestSource === 'history' && previousBest
    ? { from: previousBest.score, to: best.score, delta: best.score - previousBest.score }
    : null;

  return {
    totalRuns: runs.length,
    bestScore: bestScore > 0 ? bestScore : null,
    bestScoreRun: bestSource === 'history' ? best : null,
    bestScoreIsLegacy: bestSource === 'legacy',
    previousBest: bestSource === 'history' && previousBest ? previousBest.score : null,
    improvement,
    longestDistanceKm: longest ? longest.distanceKm : null,
    bestRank,
    recentRuns: runs.slice(0, 5),
  };
}

/**
 * End-of-race summary from real values captured by main.js. `previousBest`
 * is the personal best snapshotted at race start (main.js updates the live
 * best during a run, so it cannot be read at game over).
 */
export function summarizeRunResult({ score, previousBest, previousBestRank = null }) {
  const final = Math.max(0, Math.floor(score || 0));
  const prev = isFiniteNumber(previousBest) && previousBest > 0 ? Math.floor(previousBest) : 0;
  return {
    finalScore: final,
    previousBest: prev > 0 ? prev : null,
    isNewPersonalBest: final > prev && final > 0,
    personalBestDelta: final > prev ? final - prev : 0,
    previousBestRank: Number.isInteger(previousBestRank) ? previousBestRank : null,
  };
}

/** Rank movement versus the player's previous best rank (lower is better). */
export function rankImprovement(previousRank, newRank) {
  if (!Number.isInteger(newRank)) return null;
  if (!Number.isInteger(previousRank)) return { kind: 'first', places: 0 };
  if (newRank < previousRank) return { kind: 'up', places: previousRank - newRank };
  if (newRank > previousRank) return { kind: 'below_best', places: newRank - previousRank };
  return { kind: 'same', places: 0 };
}

// ---------------------------------------------------------------------------
// Board view-model — what the UI draws, computed without the DOM
// ---------------------------------------------------------------------------

/** Identity of an entry as the server returns it (no ids in the v1 GET). */
export function entryMatchKey(e) {
  if (!e) return '';
  const t = Date.parse(e.finishedAt);
  return `${String(e.playerName ?? '').trim().toLowerCase()}|${Math.floor(Number(e.score) || 0)}|${Number.isFinite(t) ? new Date(t).toISOString() : ''}`;
}

/** Keys of this device's server-accepted runs, for current-player highlighting. */
export function ownEntryKeys(history) {
  const keys = new Set();
  for (const run of history || []) {
    const s = run.submission;
    if (s && (s.state === 'accepted' || s.state === 'duplicate') && s.playerName) {
      keys.add(entryMatchKey({ playerName: validatePlayerName(s.playerName).value, score: run.score, finishedAt: run.finishedAt }));
    }
  }
  return keys;
}

export function buildBoardViewModel(entries, { ownKeys = new Set(), visibleCount = LEADERBOARD_CAPABILITIES.pageSize, requestedLimit = 0 } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const decorated = list.map((e, i) => ({
    ...e,
    isOwn: ownKeys.has(entryMatchKey(e)),
    tiedWithPrevious: i > 0 && list[i - 1].score === e.score,
    tiedWithNext: i < list.length - 1 && list[i + 1].score === e.score,
  }));
  const podium = decorated.filter((e) => e.rank <= 3).slice(0, 3);
  const rest = decorated.filter((e) => e.rank > 3);
  const shownRest = rest.slice(0, Math.max(0, visibleCount - podium.length));
  // More can be loaded if rows are hidden locally, or if the server filled
  // the whole requested window (it may hold more, up to the contract cap).
  const serverMayHaveMore = requestedLimit > 0
    && list.length >= requestedLimit
    && requestedLimit < LEADERBOARD_CAPABILITIES.maxLimit;
  const ownEntry = decorated.find((e) => e.isOwn) || null;
  return {
    podium,
    rows: shownRest,
    total: decorated.length,
    hasMore: shownRest.length < rest.length || serverMayHaveMore,
    atContractCap: list.length >= LEADERBOARD_CAPABILITIES.maxLimit,
    ownEntry,
    ownEntryVisible: !!ownEntry && (ownEntry.rank <= 3 || shownRest.includes(ownEntry)),
    isEmpty: decorated.length === 0,
  };
}

/** Next GET limit for incremental loading (contract: 1..100, no offset). */
export function nextRequestLimit(currentLimit, pageSize = LEADERBOARD_CAPABILITIES.pageSize) {
  return Math.min(LEADERBOARD_CAPABILITIES.maxLimit, Math.max(pageSize, (currentLimit || 0) + pageSize));
}
