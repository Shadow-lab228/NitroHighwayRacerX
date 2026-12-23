/**
 * PH.2 recorded-audio loader: lazy, cached, deduplicated.
 *
 *   - Nothing is fetched until a player asks for an asset (after the first
 *     user interaction; never at game start-up).
 *   - One decoded AudioBuffer per asset, shared by every player that uses it.
 *   - Concurrent requests for the same asset share one fetch + decode.
 *   - Failures (missing file, network, unsupported codec, decode error) are
 *     reported once, cached as failures, and never throw into the game loop.
 *   - Bounded: at most `maxBuffers` decoded buffers are kept (least recently
 *     used are dropped), and `dispose()` releases everything.
 */
import { playableAsset, chooseDerivative } from './audioManifest.js';

export function createAudioLoader({
  getContext,
  fetchImpl = (url) => globalThis.fetch(url),
  canPlayType = defaultCanPlayType,
  maxBuffers = 4,
  log = (msg) => console.warn(msg),
} = {}) {
  const buffers = new Map(); // id -> { buffer, bytes, url, lastUsed }
  const pending = new Map(); // id -> Promise
  const failures = new Map(); // id -> reason
  const stats = { requests: 0, fetches: 0, cacheHits: 0, failures: 0, bytesFetched: 0, decodeMs: 0 };
  let disposed = false;
  let clock = 0;

  function evict() {
    while (buffers.size > maxBuffers) {
      let oldest = null;
      for (const [id, e] of buffers) if (!oldest || e.lastUsed < buffers.get(oldest).lastUsed) oldest = id;
      buffers.delete(oldest);
    }
  }

  /** Resolve to { buffer, asset, derivative } or null (with the reason recorded). */
  function load(id) {
    stats.requests += 1;
    if (disposed) return Promise.resolve(null);
    const hit = buffers.get(id);
    if (hit) {
      stats.cacheHits += 1;
      hit.lastUsed = ++clock;
      return Promise.resolve({ buffer: hit.buffer, asset: playableAsset(id), derivative: hit.derivative });
    }
    if (failures.has(id)) return Promise.resolve(null);
    if (pending.has(id)) return pending.get(id);
    const asset = playableAsset(id);
    if (!asset) return Promise.resolve(fail(id, 'asset not integrated (missing or licence pending)'));
    const derivative = chooseDerivative(asset, canPlayType);
    if (!derivative) return Promise.resolve(fail(id, 'no supported audio format'));
    const ctx = getContext();
    if (!ctx) return Promise.resolve(fail(id, 'Web Audio unavailable', { retry: true }));
    const p = (async () => {
      stats.fetches += 1;
      const res = await fetchImpl(derivative.url);
      if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'error'} for ${derivative.url}`);
      const data = await res.arrayBuffer();
      stats.bytesFetched += data.byteLength;
      const t0 = now();
      const buffer = await decode(ctx, data);
      stats.decodeMs += now() - t0;
      if (disposed) return null;
      buffers.set(id, { buffer, derivative, lastUsed: ++clock });
      evict();
      return { buffer, asset, derivative };
    })()
      .catch((err) => fail(id, String(err?.message || err)))
      .finally(() => pending.delete(id));
    pending.set(id, p);
    return p;
  }

  function fail(id, reason, { retry = false } = {}) {
    stats.failures += 1;
    if (!retry) failures.set(id, reason);
    log(`[audio] ${id}: ${reason}`);
    return null;
  }

  function dispose() {
    disposed = true;
    buffers.clear();
    pending.clear();
  }

  return {
    load,
    dispose,
    stats,
    failureOf: (id) => failures.get(id) ?? null,
    isLoaded: (id) => buffers.has(id),
    get bufferCount() { return buffers.size; },
  };
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function decode(ctx, data) {
  // Safari < 14.1 only has the callback form.
  return new Promise((resolve, reject) => {
    try {
      const r = ctx.decodeAudioData(data, resolve, reject);
      if (r && typeof r.then === 'function') r.then(resolve, reject);
    } catch (err) {
      reject(err);
    }
  });
}

let _probe = null;
function defaultCanPlayType(type) {
  if (typeof document === 'undefined') return '';
  if (!_probe) _probe = document.createElement('audio');
  return _probe.canPlayType(type);
}
