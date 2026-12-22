/**
 * Lightweight performance statistics shared by the NVDE diagnostics and the
 * benchmark mode (PH.1H). Dependency-free and DOM-free at import time so it
 * runs in Node tests. Collecting a sample is O(1) and allocation-free; the
 * percentile sort only happens when a summary is requested (a few times a
 * second in the overlay, once at the end of a benchmark).
 */

/** Percentile p (0..1) of the first n values of a typed array (nearest rank). */
export function percentileOf(values, n, p) {
  if (!n) return 0;
  const a = Array.from(values.subarray(0, n)).sort((x, y) => x - y);
  return a[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
}

export function summarize(values, n) {
  if (!n) return { n: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0, min: 0 };
  const a = Array.from(values.subarray(0, n)).sort((x, y) => x - y);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i];
  const at = (p) => a[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
  return { n, mean: sum / n, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: a[n - 1], min: a[0] };
}

/**
 * Rolling window of samples (milliseconds). `window` samples are kept; the
 * lifetime count, sum and max are kept separately so averages over a whole
 * session are exact even when the window has wrapped.
 */
export function createSampleWindow(size = 3600) {
  const ring = new Float64Array(size);
  let count = 0;
  let lifetimeSum = 0;
  let lifetimeMax = 0;
  return {
    add(ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      ring[count % size] = ms;
      count += 1;
      lifetimeSum += ms;
      if (ms > lifetimeMax) lifetimeMax = ms;
    },
    reset() {
      count = 0;
      lifetimeSum = 0;
      lifetimeMax = 0;
    },
    get count() {
      return count;
    },
    summary() {
      const n = Math.min(count, size);
      return {
        ...summarize(ring, n),
        windowSamples: n,
        lifetimeSamples: count,
        lifetimeMean: count ? lifetimeSum / count : 0,
        lifetimeMax,
      };
    },
  };
}

/**
 * Unbounded recorder for a benchmark (all samples kept: a 90 s run at 60 Hz
 * is 5,400 numbers). Grows by doubling a Float64Array.
 */
export function createRecorder(initial = 8192) {
  let buf = new Float64Array(initial);
  let n = 0;
  return {
    add(ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      if (n === buf.length) {
        const next = new Float64Array(buf.length * 2);
        next.set(buf);
        buf = next;
      }
      buf[n++] = ms;
    },
    get count() {
      return n;
    },
    summary() {
      return summarize(buf, n);
    },
  };
}

/**
 * Frame statistics from rendered-frame intervals (ms). FPS figures are
 * derived from intervals, never from a smoothed counter.
 */
export function frameSummary(intervals) {
  const s = intervals.summary();
  const meanMs = s.lifetimeMean ?? s.mean;
  return {
    ...s,
    avgFps: meanMs > 0 ? 1000 / meanMs : 0,
    p50Fps: s.p50 > 0 ? 1000 / s.p50 : 0,
    // "1 % low": the frame rate of the slowest 1 % of frames.
    p99Fps: s.p99 > 0 ? 1000 / s.p99 : 0,
  };
}

/** True for software GL renderers whose frame times say nothing about real GPUs. */
export function isSoftwareRenderer(renderer) {
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(String(renderer || ''));
}

/**
 * Summary of resource loading from the Resource Timing API (browser only).
 * Reports counts, bytes (when the server allows Timing-Allow-Origin, always
 * for same-origin) and the time the last resource finished.
 */
export function resourceLoadingSummary(perf = globalThis.performance) {
  if (!perf || typeof perf.getEntriesByType !== 'function') return null;
  const nav = perf.getEntriesByType('navigation')[0] || null;
  const res = perf.getEntriesByType('resource');
  const groups = {};
  let lastEnd = 0;
  let bytes = 0;
  for (const r of res) {
    const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(r.name);
    const ext = m ? m[1].toLowerCase() : 'other';
    const g = (groups[ext] ||= { count: 0, transferBytes: 0, decodedBytes: 0 });
    g.count += 1;
    g.transferBytes += r.transferSize || 0;
    g.decodedBytes += r.decodedBodySize || 0;
    bytes += r.transferSize || 0;
    if (r.responseEnd > lastEnd) lastEnd = r.responseEnd;
  }
  return {
    resources: res.length,
    transferBytes: bytes,
    lastResourceEndMs: Math.round(lastEnd),
    domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
    loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
    byType: groups,
  };
}

/**
 * Non-personal browser and graphics capability facts for reports. No
 * identifiers: no user name, no saved settings, no fingerprinting entropy
 * beyond what a performance report needs (UA, GPU string, screen size).
 */
export function capabilityFacts(renderer = null, nav = globalThis.navigator, win = globalThis) {
  let gl = null;
  try {
    const ctx = renderer?.getContext?.();
    if (ctx) {
      const ext = ctx.getExtension('WEBGL_debug_renderer_info');
      gl = {
        webgl2: typeof WebGL2RenderingContext !== 'undefined' && ctx instanceof WebGL2RenderingContext,
        vendor: ext ? ctx.getParameter(ext.UNMASKED_VENDOR_WEBGL) : ctx.getParameter(ctx.VENDOR),
        renderer: ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ctx.getParameter(ctx.RENDERER),
        maxTextureSize: ctx.getParameter(ctx.MAX_TEXTURE_SIZE),
      };
    }
  } catch {
    gl = null;
  }
  return {
    userAgent: nav?.userAgent ?? null,
    platformHint: nav?.userAgentData?.platform ?? null,
    hardwareConcurrency: nav?.hardwareConcurrency ?? null,
    deviceMemoryGB: nav?.deviceMemory ?? null,
    touch: (nav?.maxTouchPoints ?? 0) > 0,
    screen: win?.screen ? { w: win.screen.width, h: win.screen.height, dpr: win.devicePixelRatio } : null,
    viewport: win?.innerWidth ? { w: win.innerWidth, h: win.innerHeight } : null,
    gl,
    softwareRenderer: isSoftwareRenderer(gl?.renderer),
    wasm: typeof WebAssembly === 'object',
    crossOriginIsolated: !!win?.crossOriginIsolated,
    timerResolutionMs: timerResolutionMs(),
  };
}

/**
 * Smallest non-zero step of performance.now(). Browsers coarsen it (about
 * 0.1 ms in Chromium without cross-origin isolation, 1 ms in Safari), so a
 * single physics step of ~0.1 ms can read as 0 or one tick: compare
 * physics-step percentiles across browsers with this in mind.
 */
export function timerResolutionMs(perf = globalThis.performance) {
  if (!perf?.now) return null;
  let best = Infinity;
  let last = perf.now();
  for (let i = 0; i < 20000 && best > 0.001; i++) {
    const t = perf.now();
    const d = t - last;
    if (d > 0 && d < best) best = d;
    last = t;
  }
  return Number.isFinite(best) ? +best.toFixed(4) : null;
}

/** Approximate JS heap (Chromium only; null elsewhere). */
export function heapMB(perf = globalThis.performance) {
  return perf?.memory ? perf.memory.usedJSHeapSize / 1048576 : null;
}
