/**
 * Lazy loader for the vendored Rapier 3D build (compat flavour: the WASM is
 * inlined as base64 inside one ES module, so it works without a bundler and
 * without a separate .wasm request).
 *
 * Nothing in the default game imports this module. Only the physics lab
 * (physics-lab.html) and the node:test suites load Rapier, so the normal
 * game never downloads the physics dependency.
 *
 * The same relative URL resolves in browsers (http) and in Node (file://).
 */

export const RAPIER_VERSION = '0.21.0';
export const RAPIER_MODULE_URL = new URL(
  `../../vendor/rapier3d-compat@${RAPIER_VERSION}/rapier.mjs`,
  import.meta.url
).href;

let loadPromise = null;
let loadStats = null;
let wasmMemory = null;

/**
 * Rapier's JS API does not expose its WebAssembly.Memory. To report real
 * WASM memory (overlay, leak tests) the loader briefly wraps
 * WebAssembly.instantiate while Rapier initialises and keeps a reference to
 * the instance's exported memory. The wrapper is removed straight after.
 */
function captureWasmMemory(result) {
  const instance = result?.instance ?? result;
  const exports = instance?.exports;
  if (!exports) return;
  for (const v of Object.values(exports)) {
    if (v instanceof WebAssembly.Memory) {
      wasmMemory = v;
      return;
    }
  }
}

/**
 * Import and initialise Rapier once; later calls reuse the same instance.
 * Resolves to { RAPIER, stats } where stats records the measured costs.
 */
export function loadRapier({ moduleUrl = RAPIER_MODULE_URL } = {}) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    const t0 = performance.now();
    const mod = await import(/* @vite-ignore */ moduleUrl);
    const tImported = performance.now();
    const RAPIER = mod.default ?? mod;
    const origInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = async function (...args) {
      const result = await origInstantiate.apply(WebAssembly, args);
      captureWasmMemory(result);
      return result;
    };
    try {
      await RAPIER.init();
    } finally {
      WebAssembly.instantiate = origInstantiate;
    }
    const tReady = performance.now();
    loadStats = {
      version: typeof RAPIER.version === 'function' ? RAPIER.version() : RAPIER_VERSION,
      importMs: tImported - t0,
      initMs: tReady - tImported,
      totalMs: tReady - t0,
    };
    return { RAPIER, stats: loadStats };
  })();
  loadPromise.catch(() => {
    loadPromise = null;
  });
  return loadPromise;
}

export function getRapierLoadStats() {
  return loadStats;
}

/** Current size of Rapier's WebAssembly linear memory in bytes, or null if unknown. */
export function getWasmMemoryBytes() {
  return wasmMemory ? wasmMemory.buffer.byteLength : null;
}
