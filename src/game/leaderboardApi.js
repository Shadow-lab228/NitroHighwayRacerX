/**
 * Leaderboard network layer (Phase LB.1) — talks to Omkumar's v1 backend
 * (backend/leaderboard/src/worker.js). DOM-free; every function returns a
 * plain result object and NEVER throws, so a network failure can never
 * reach the game loop. Nothing here runs per frame: main.js calls it only
 * from menu screens and the game-over panel.
 *
 * Backend URL resolution (first match wins):
 *   1. `?lbApi=<url>` — developer override, honoured ONLY when the page
 *      itself is served from localhost/127.0.0.1 (lets a local `wrangler
 *      dev` worker be tested without editing files).
 *   2. <meta name="nhrx-leaderboard-api" content="https://…"> in index.html
 *      — the production switch. Empty = "not connected yet".
 * Only https URLs are accepted, except http://localhost / 127.0.0.1.
 */

import {
  LEADERBOARD_CAPABILITIES,
  OUTBOX_STORAGE_KEY,
  classifySubmitResponse,
  isFinalSubmissionState,
  isRetryableSubmissionState,
  normalizeScoresResponse,
} from './leaderboard.js';

export const DEFAULT_TIMEOUT_MS = 8000;
export const SCORES_CACHE_TTL_MS = 30_000;
export const OUTBOX_LIMIT = 5;
export const OUTBOX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

/** Accept https anywhere, http only for loopback. Returns origin+path without trailing slash, or ''. */
export function sanitizeBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return '';
  }
  if (url.username || url.password || url.search || url.hash) return '';
  const isLoopback = LOCAL_HOST.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) return '';
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

export function resolveLeaderboardConfig({ metaContent = '', search = '', pageHostname = '' } = {}) {
  if (LOCAL_HOST.test(String(pageHostname))) {
    const override = new URLSearchParams(search).get('lbApi');
    const fromOverride = sanitizeBaseUrl(override || '');
    if (fromOverride) return { baseUrl: fromOverride, source: 'dev-override' };
  }
  const fromMeta = sanitizeBaseUrl(metaContent);
  if (fromMeta) return { baseUrl: fromMeta, source: 'meta' };
  return { baseUrl: '', source: 'none' };
}

function isOffline(nav) {
  return !!nav && nav.onLine === false;
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

/**
 * @param {object} opts
 * @param {string} opts.baseUrl          '' = backend not connected
 * @param {Function} [opts.fetchImpl]
 * @param {object} [opts.navigatorRef]   for onLine (defaults to globalThis.navigator)
 * @param {number} [opts.timeoutMs]
 * @param {Function} [opts.now]
 */
export function createLeaderboardClient({
  baseUrl = '',
  fetchImpl,
  navigatorRef = globalThis.navigator,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
} = {}) {
  const base = sanitizeBaseUrl(baseUrl);
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const cache = new Map(); // key -> { at, result }
  const inflight = new Map(); // key -> Promise

  async function request(path, init = {}) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await doFetch(`${base}${path}`, { ...init, signal: ctrl ? ctrl.signal : undefined });
      return { status: res.status, body: await readJson(res) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function networkFailureState() {
    return isOffline(navigatorRef) ? 'offline' : 'unavailable';
  }

  return {
    configured: !!base,
    baseUrl: base,

    /**
     * GET /api/scores. Result: { state: 'ok'|'not_configured'|'offline'|
     * 'unavailable'|'malformed'|'bad_request', entries, dropped, fetchedAt,
     * limit, carId, fromCache }.
     */
    async fetchScores({ carId = 'all', limit = LEADERBOARD_CAPABILITIES.pageSize, force = false } = {}) {
      const safeLimit = Math.max(1, Math.min(LEADERBOARD_CAPABILITIES.maxLimit, Math.floor(limit) || 1));
      const safeCar = String(carId || 'all');
      const base0 = { entries: [], dropped: 0, limit: safeLimit, carId: safeCar, fromCache: false };
      if (!base) return { ...base0, state: 'not_configured' };
      if (isOffline(navigatorRef)) return { ...base0, state: 'offline' };

      const key = `${safeCar}|${safeLimit}`;
      const cached = cache.get(key);
      if (!force && cached && now() - cached.at < SCORES_CACHE_TTL_MS) {
        return { ...cached.result, fromCache: true };
      }
      if (inflight.has(key)) return inflight.get(key);

      const p = (async () => {
        try {
          const qs = `?limit=${encodeURIComponent(safeLimit)}&carId=${encodeURIComponent(safeCar)}`;
          const { status, body } = await request(`/api/scores${qs}`, { method: 'GET' });
          if (status === 400) return { ...base0, state: 'bad_request' };
          if (status !== 200) return { ...base0, state: 'unavailable' };
          const norm = normalizeScoresResponse(body);
          if (!norm.ok) return { ...base0, state: 'malformed' };
          const result = { ...base0, state: 'ok', entries: norm.entries, dropped: norm.dropped, fetchedAt: now() };
          cache.set(key, { at: now(), result });
          return result;
        } catch {
          return { ...base0, state: networkFailureState() };
        } finally {
          inflight.delete(key);
        }
      })();
      inflight.set(key, p);
      return p;
    },

    /**
     * POST /api/scores. Result: { state, rank?, scoreId?, category? } where
     * state ∈ accepted|duplicate|pending|rejected|rate_limited|unavailable|
     * malformed|offline|not_configured.
     */
    async submitScore(payload) {
      if (!base) return { state: 'not_configured' };
      if (isOffline(navigatorRef)) return { state: 'offline' };
      try {
        const { status, body } = await request('/api/scores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const result = classifySubmitResponse(status, body);
        if (result.state === 'accepted' || result.state === 'duplicate') cache.clear();
        return result;
      } catch {
        return { state: networkFailureState() };
      }
    },

    /** GET /health — used only to label availability; never polled. */
    async health() {
      if (!base) return { state: 'not_configured' };
      if (isOffline(navigatorRef)) return { state: 'offline' };
      try {
        const { status, body } = await request('/health', { method: 'GET' });
        return { state: status === 200 && body && body.ok === true ? 'ok' : 'unavailable' };
      } catch {
        return { state: networkFailureState() };
      }
    },

    clearCache() {
      cache.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Offline outbox — submissions that could not reach the server are kept
// (bounded, expiring) and retried idempotently via their clientRunId.
// ---------------------------------------------------------------------------

function readOutbox(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(OUTBOX_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((i) => i && i.payload && typeof i.payload.clientRunId === 'string') : [];
  } catch {
    return [];
  }
}

function writeOutbox(storage, items) {
  try {
    storage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* storage full / disabled — the outbox is best-effort */
  }
}

export function createSubmissionOutbox({ storage, now = () => Date.now() } = {}) {
  if (!storage) throw new Error('createSubmissionOutbox needs a localStorage-like storage');
  let flushing = false;

  function live() {
    const t = now();
    return readOutbox(storage).filter((i) => t - (i.queuedAt || 0) < OUTBOX_MAX_AGE_MS);
  }

  return {
    list: live,

    enqueue(payload) {
      const items = live().filter((i) => i.payload.clientRunId !== payload.clientRunId);
      items.push({ payload, queuedAt: now() });
      writeOutbox(storage, items.slice(-OUTBOX_LIMIT));
    },

    remove(clientRunId) {
      writeOutbox(storage, live().filter((i) => i.payload.clientRunId !== clientRunId));
    },

    /**
     * Retry queued submissions one at a time. Stops at the first network
     * failure (no point hammering a down server). Calls onResult(runId,
     * result) for every attempt that got a definitive answer.
     */
    async flush(client, { onResult } = {}) {
      if (flushing || !client || !client.configured) return { attempted: 0 };
      flushing = true;
      let attempted = 0;
      try {
        for (const item of live()) {
          const result = await client.submitScore(item.payload);
          attempted += 1;
          if (isRetryableSubmissionState(result.state) || result.state === 'rate_limited') break;
          if (isFinalSubmissionState(result.state) || result.state === 'malformed') {
            this.remove(item.payload.clientRunId);
            if (onResult) onResult(item.payload.clientRunId, result);
          }
        }
      } finally {
        flushing = false;
      }
      writeOutbox(storage, live());
      return { attempted };
    },
  };
}
