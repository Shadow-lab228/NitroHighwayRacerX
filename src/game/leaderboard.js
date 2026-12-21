/**
 * Global leaderboard — pure logic + mock API (contract v1).
 *
 * Split (agreed with Omkumar): he owns the backend, this module is the
 * frontend + guardrails. Everything here is deterministic and DOM-free so
 * it can be unit-tested in the house style; main.js wires it to the game.
 *
 * The contract in one paragraph: a submission decomposes the final score
 * into `continuousScore` (the speed integral, plus the small skill-reward
 * trickle — see grantNitroReward in main.js) and a `bonusLedger` of the
 * six discrete event bonuses. `continuousScore + sum(ledger) === score`
 * by construction, so the backend can audit a run with arithmetic instead
 * of trust. `clientRunId` makes retries idempotent.
 *
 * The mock API implements the exact contract shapes against localStorage
 * behind LEADERBOARD_API_CONFIG — pointing at the real backend later is a
 * config change (baseUrl + useMock:false), not a rewrite. Mock seed data
 * is always flagged `mock: true` and rendered as mock in the UI; nothing
 * here pretends local demo scores are real global scores.
 */

// ---------------------------------------------------------------------------
// Contract constants (derived from the game's own scoring code in main.js)
// ---------------------------------------------------------------------------

/** Fixed-value bonus events: type -> points per event. */
export const BONUS_UNIT_POINTS = {
  boostPad: 600,
  nitroPickup: 350,
  barrel: 300,
  barrier: 200,
};

/** Canonical ledger order used in every payload. */
export const BONUS_TYPES = ['boostPad', 'nitroPickup', 'barrel', 'barrier', 'airTime', 'drift'];

/** airTime bonus = floor(airSeconds * 1400); a single flight is capped at ~4 s. */
export const AIR_TIME_POINTS_PER_SEC = 1400;
export const AIR_TIME_MAX_POINTS_PER_EVENT = 5600; // 4.0 s * 1400

/** Drift banks are variable; this per-bank cap is generous vs the accrual rate. */
export const DRIFT_MAX_POINTS_PER_BANK = 20000;

/** Per-car boost caps (km/h) — mirrors src/config/cars.js CAR_ROSTER. */
export const CAR_BOOST_MAX_KMH = {
  'apex-rs': 320,
  'viper-gtr': 355,
  'solaris-v10': 390,
  'nitro-xgt': 420,
  'hyperion-450': 450,
};
export const GLOBAL_BOOST_MAX_KMH = 450;

/**
 * Hard ceiling on the continuous score rate: fastest car at full boost —
 * (450 / 345) * 12 * 60 ≈ 939 pts/sec. Real runs average far below it.
 */
export const CONTINUOUS_CEILING_PTS_PER_SEC = 939;

/** Server rejection thresholds (with headroom so honest runs never trip them). */
export const MAX_SCORE_RATE_PER_SEC = 1100; // > 939 ceiling + margin
export const MAX_DISTANCE_KM_PER_SEC = 0.125; // 450 km/h in km/s
export const PEAK_SPEED_TOLERANCE_KMH = 5;
export const MIN_DURATION_MS = 10000;
export const RECONCILE_TOLERANCE = 0.01; // ±1% between decomposition and score
export const FINISHED_AT_FUTURE_SLACK_MS = 60000;

export const NAME_MIN_LENGTH = 1;
export const NAME_MAX_LENGTH = 20;

export const SUBMISSION_VERSION = 1;

/**
 * The one config flag for the backend. While `useMock` is true (or no
 * baseUrl is set) all traffic goes to the localStorage mock below.
 */
export const LEADERBOARD_API_CONFIG = {
  baseUrl: '',
  useMock: true,
};

export const MOCK_BOARD_STORAGE_KEY = 'nhrx.mockLeaderboard.v1';
export const PLAYER_NAME_STORAGE_KEY = 'nhrx.leaderboardName';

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
 */
export function createRunTracker() {
  const counts = {};
  const points = {};
  let continuous = 0;
  let peakSpeedKmh = 0;

  function reset() {
    for (const type of BONUS_TYPES) {
      counts[type] = 0;
      points[type] = 0;
    }
    continuous = 0;
    peakSpeedKmh = 0;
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

/** Contract name rule: trimmed, 1–20 chars. Server stays the authority. */
export function validatePlayerName(raw) {
  const value = String(raw ?? '').trim();
  if (value.length < NAME_MIN_LENGTH) return { ok: false, reason: 'empty', value };
  if (value.length > NAME_MAX_LENGTH) return { ok: false, reason: 'too_long', value };
  return { ok: true, value };
}

/** ENVIRONMENT_MODES entries carry display names ('☀ SUNNY AFTERNOON'), no id — slugify. */
export function envModeIdFromName(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';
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
    version: SUBMISSION_VERSION,
    playerName: String(input.playerName ?? '').trim(),
    score: Math.floor(input.score || 0),
    distanceKm: Number((input.distanceKm || 0).toFixed(3)),
    durationMs: Math.round(input.durationMs || 0),
    carId: String(input.carId ?? ''),
    envMode: String(input.envMode ?? ''),
    peakSpeedKmh: Math.round(snap.peakSpeedKmh || 0),
    bonusLedger: snap.bonusLedger.map((e) => ({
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
// Plausibility mirror — the client-side copy of the server guardrails.
// Its one job: an honest run NEVER fails here. Where a server check could
// false-positive on an honest run (e.g. per-cycle item-count bounds, whose
// true item density lives in level data), the mirror deliberately omits it
// and the server remains the authority.
// ---------------------------------------------------------------------------

export function checkPlausibility(payload, nowMs = Date.now()) {
  const reject = (reason) => ({ ok: false, reason });

  if (!payload || payload.version !== SUBMISSION_VERSION) return reject('version');
  const name = validatePlayerName(payload.playerName);
  if (!name.ok) return reject('name');

  const durationSec = (payload.durationMs || 0) / 1000;
  if (!(payload.durationMs >= MIN_DURATION_MS)) return reject('duration_too_short');

  const finishedMs = Date.parse(payload.finishedAt);
  if (!Number.isFinite(finishedMs) || finishedMs > nowMs + FINISHED_AT_FUTURE_SLACK_MS) {
    return reject('finished_in_future');
  }

  if (!Array.isArray(payload.bonusLedger)) return reject('ledger_shape');
  let ledgerTotal = 0;
  for (const entry of payload.bonusLedger) {
    if (!BONUS_TYPES.includes(entry.type)) return reject('ledger_unknown_type');
    if (!Number.isInteger(entry.count) || entry.count < 0) return reject('ledger_count');
    if (!Number.isFinite(entry.points) || entry.points < 0) return reject('ledger_points');
    if (entry.type in BONUS_UNIT_POINTS) {
      if (entry.points !== entry.count * BONUS_UNIT_POINTS[entry.type]) return reject('ledger_arithmetic');
    } else if (entry.type === 'airTime') {
      if (entry.points > entry.count * AIR_TIME_MAX_POINTS_PER_EVENT) return reject('ledger_airtime_cap');
    } else if (entry.type === 'drift') {
      if (entry.points > entry.count * DRIFT_MAX_POINTS_PER_BANK) return reject('ledger_drift_cap');
    }
    ledgerTotal += entry.points;
  }

  // Decomposition must reconcile with the claimed score (±1%).
  const decomposed = (payload.continuousScore || 0) + ledgerTotal;
  const tolerance = Math.max(1, Math.abs(payload.score || 0) * RECONCILE_TOLERANCE);
  if (Math.abs(decomposed - (payload.score || 0)) > tolerance) return reject('score_mismatch');

  // Rate ceilings from the game's own scoring formula.
  if ((payload.score || 0) > durationSec * MAX_SCORE_RATE_PER_SEC + ledgerTotal) return reject('score_rate');
  if ((payload.continuousScore || 0) > durationSec * MAX_SCORE_RATE_PER_SEC) return reject('continuous_rate');
  if ((payload.distanceKm || 0) > durationSec * MAX_DISTANCE_KM_PER_SEC) return reject('distance_rate');

  const carCap = CAR_BOOST_MAX_KMH[payload.carId] ?? GLOBAL_BOOST_MAX_KMH;
  if ((payload.peakSpeedKmh || 0) > carCap + PEAK_SPEED_TOLERANCE_KMH) return reject('peak_speed');

  return { ok: true };
}

// ---------------------------------------------------------------------------
// Ranking / merge — shared by the mock, the real client and the UI
// ---------------------------------------------------------------------------

/** Sort by score desc, earliest finish wins ties; returns new objects with `rank`. */
export function rankEntries(entries, limit = 50) {
  const sorted = [...(entries || [])].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ta = Date.parse(a.finishedAt) || 0;
    const tb = Date.parse(b.finishedAt) || 0;
    if (ta !== tb) return ta - tb;
    return String(a.playerName).localeCompare(String(b.playerName));
  });
  return sorted.slice(0, limit).map((e, i) => ({ ...e, rank: i + 1 }));
}

function entryKey(e) {
  return e.clientRunId || e.scoreId || `${e.playerName}|${e.score}|${e.finishedAt}`;
}

/** Merge a local list with a fetched list (dedupe by run/score id), ranked. */
export function mergeEntries(localEntries, remoteEntries, limit = 50) {
  const byKey = new Map();
  for (const e of [...(localEntries || []), ...(remoteEntries || [])]) {
    if (e) byKey.set(entryKey(e), e);
  }
  return rankEntries([...byKey.values()], limit);
}

// ---------------------------------------------------------------------------
// Mock API — exact contract shapes against a localStorage-like store.
// Every seeded entry is flagged mock:true; player submissions are stored
// alongside and flagged mock:false (they are real local runs, still on a
// local demo board — the UI labels the whole board as mock while
// LEADERBOARD_API_CONFIG.useMock is on).
// ---------------------------------------------------------------------------

export function createMockSeedEntries(nowMs = Date.now()) {
  const day = 86400000;
  const seeds = [
    { playerName: 'MockMarauder', score: 512840, distanceKm: 61.204, carId: 'hyperion-450', hoursAgo: 5 },
    { playerName: 'MockVelocity', score: 431205, distanceKm: 52.877, carId: 'nitro-xgt', hoursAgo: 26 },
    { playerName: 'MockDrifter', score: 358940, distanceKm: 44.510, carId: 'solaris-v10', hoursAgo: 49 },
    { playerName: 'MockApex', score: 274315, distanceKm: 35.962, carId: 'viper-gtr', hoursAgo: 74 },
    { playerName: 'MockSunday', score: 189470, distanceKm: 26.348, carId: 'apex-rs', hoursAgo: 97 },
    { playerName: 'MockRookie', score: 96420, distanceKm: 14.725, carId: 'apex-rs', hoursAgo: 122 },
  ];
  return seeds.map((s, i) => ({
    scoreId: `mock-seed-${i + 1}`,
    clientRunId: `mock-seed-${i + 1}`,
    playerName: s.playerName,
    score: s.score,
    distanceKm: s.distanceKm,
    carId: s.carId,
    finishedAt: new Date(nowMs - s.hoursAgo * 3600000 - (i * 37 % 50) * day / 50).toISOString(),
    mock: true,
  }));
}

export function createMockLeaderboardApi({ storage, now = () => Date.now() } = {}) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
    throw new Error('createMockLeaderboardApi needs a localStorage-like storage');
  }

  function readBoard() {
    const raw = storage.getItem(MOCK_BOARD_STORAGE_KEY);
    if (raw === null || raw === undefined) {
      const seeded = createMockSeedEntries(now());
      storage.setItem(MOCK_BOARD_STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeBoard(entries) {
    storage.setItem(MOCK_BOARD_STORAGE_KEY, JSON.stringify(entries));
  }

  return {
    isMock: true,

    /** POST /api/scores — 201 {rank, scoreId} | 200 on idempotent retry | 422 guardrail rejection. */
    async submitScore(payload) {
      const check = checkPlausibility(payload, now());
      if (!check.ok) {
        return { status: 422, body: { error: 'implausible', reason: check.reason } };
      }
      const board = readBoard();
      const existing = board.find((e) => e.clientRunId && e.clientRunId === payload.clientRunId);
      if (existing) {
        const ranked = rankEntries(board);
        const mine = ranked.find((e) => e.scoreId === existing.scoreId);
        return { status: 200, body: { rank: mine ? mine.rank : null, scoreId: existing.scoreId } };
      }
      const scoreId = `mock-${board.filter((e) => !e.mock).length + 1}-${now().toString(36)}`;
      board.push({
        scoreId,
        clientRunId: payload.clientRunId,
        playerName: payload.playerName,
        score: payload.score,
        distanceKm: payload.distanceKm,
        carId: payload.carId,
        finishedAt: payload.finishedAt,
        mock: false,
      });
      writeBoard(board);
      const ranked = rankEntries(board);
      const mine = ranked.find((e) => e.scoreId === scoreId);
      return { status: 201, body: { rank: mine ? mine.rank : null, scoreId } };
    },

    /** GET /api/scores?limit=50&carId=all — ranked contract entries. */
    async fetchScores({ limit = 50, carId = 'all' } = {}) {
      const board = readBoard();
      const filtered = carId && carId !== 'all' ? board.filter((e) => e.carId === carId) : board;
      return {
        status: 200,
        body: {
          entries: rankEntries(filtered, limit).map((e) => ({
            rank: e.rank,
            playerName: e.playerName,
            score: e.score,
            distanceKm: e.distanceKm,
            carId: e.carId,
            finishedAt: e.finishedAt,
            mock: !!e.mock,
          })),
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// API factory — mock today, real backend by config flip only
// ---------------------------------------------------------------------------

export function createLeaderboardApi({ storage, config = LEADERBOARD_API_CONFIG, fetchImpl } = {}) {
  if (!config || config.useMock || !config.baseUrl) {
    return createMockLeaderboardApi({ storage });
  }
  const base = String(config.baseUrl).replace(/\/+$/, '');
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  return {
    isMock: false,
    async submitScore(payload) {
      const res = await doFetch(`${base}/api/scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: res.status, body: await res.json() };
    },
    async fetchScores({ limit = 50, carId = 'all' } = {}) {
      const res = await doFetch(`${base}/api/scores?limit=${encodeURIComponent(limit)}&carId=${encodeURIComponent(carId)}`);
      return { status: res.status, body: await res.json() };
    },
  };
}
