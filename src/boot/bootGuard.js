/*
 * Boot guard (PH.1H). A classic, dependency-free script loaded in <head>
 * before any ES module, so it runs even on browsers that cannot run the game.
 *
 *  - Checks the capabilities the game needs before the module graph loads:
 *    WebGL 2 (three.js r165 has no WebGL 1 path), ES modules, import maps,
 *    and WebAssembly (only needed by ?physics=nvde).
 *  - Catches start-up errors (a module that fails to download or parse, an
 *    exception during boot) and shows an explanation with Reload / Legacy
 *    buttons instead of a black screen or an endless loading indicator.
 *  - Watchdog: if the game has not reported ready after BOOT_TIMEOUT_MS,
 *    shows a dismissible "still loading" notice with what is known so far.
 *  - Benchmark runs (?benchmark=1) get a seeded Math.random installed here,
 *    before any game module evaluates, so traffic and scenery are
 *    reproducible run to run (seed from ?seed=, default 1337).
 *
 * The guard never changes gameplay. It stops listening for errors once the
 * game calls window.__NHRX_BOOT__.markReady().
 */
(function (root) {
  'use strict';
  var BOOT_TIMEOUT_MS = 60000;

  /** Pure capability evaluation (exported for tests). */
  function evaluateCapabilities(caps, wantsPhysics) {
    var problems = [];
    if (!caps.modules) problems.push({ id: 'modules', fatal: true, text: 'This browser cannot run JavaScript modules. Please update it (Chrome, Edge, Firefox or Safari from 2021 or later).' });
    if (!caps.importMap) problems.push({ id: 'importmap', fatal: true, text: 'This browser does not support import maps, which the game needs to load its 3D engine. Safari 16.4 or later, Chrome or Edge 89 or later, or Firefox 108 or later are required.' });
    if (!caps.webgl2) problems.push({ id: 'webgl2', fatal: true, text: caps.webgl1 ? 'This browser or graphics driver only offers WebGL 1. The game needs WebGL 2. Turn on hardware acceleration, update the browser, or try another browser.' : 'WebGL 2 graphics could not be started. Turn on hardware acceleration in the browser settings, update the graphics driver or browser, or try another browser.' });
    if (wantsPhysics && !caps.wasm) problems.push({ id: 'wasm', fatal: true, text: 'WebAssembly is not available, so the experimental NVDE physics cannot run. Legacy physics still works.' });
    return problems;
  }

  /** Mulberry32: tiny, fast, good enough for reproducible gameplay randomness. */
  function seededRandom(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parseQuery(search) {
    var out = {};
    String(search || '').replace(/^\?/, '').split('&').forEach(function (kv) {
      if (!kv) return;
      var i = kv.indexOf('=');
      var k = decodeURIComponent(i < 0 ? kv : kv.slice(0, i));
      var v = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
      out[k] = v;
    });
    return out;
  }

  function detectCapabilities(doc, win) {
    var caps = { modules: false, importMap: false, webgl2: false, webgl1: false, wasm: false, renderer: null };
    try {
      caps.modules = 'noModule' in doc.createElement('script');
    } catch (e) { /* ignore */ }
    try {
      caps.importMap = !!(win.HTMLScriptElement && typeof win.HTMLScriptElement.supports === 'function' && win.HTMLScriptElement.supports('importmap'));
    } catch (e) { /* ignore */ }
    try {
      var c = doc.createElement('canvas');
      var gl2 = c.getContext('webgl2');
      caps.webgl2 = !!gl2;
      if (gl2) {
        var ext = gl2.getExtension('WEBGL_debug_renderer_info');
        caps.renderer = ext ? String(gl2.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl2.getParameter(gl2.RENDERER));
        caps.maxTextureSize = gl2.getParameter(gl2.MAX_TEXTURE_SIZE);
        var lose = gl2.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      } else {
        var c1 = doc.createElement('canvas');
        caps.webgl1 = !!(c1.getContext('webgl') || c1.getContext('experimental-webgl'));
      }
    } catch (e) { /* ignore */ }
    caps.wasm = typeof win.WebAssembly === 'object' && typeof win.WebAssembly.instantiate === 'function';
    return caps;
  }

  var api = {
    version: 1,
    ready: false,
    readyAtMs: null,
    caps: null,
    problems: [],
    errors: [],
    benchmarkSeed: null,
    evaluateCapabilities: evaluateCapabilities,
    seededRandom: seededRandom,
    parseQuery: parseQuery,
  };
  root.__NHRX_BOOT__ = api;

  // Running under Node tests: expose the pure functions only.
  if (typeof document === 'undefined') return;

  var query = parseQuery(root.location && root.location.search);
  var wantsNvde = String(query.physics || '').toLowerCase() === 'nvde';

  if (query.benchmark === '1') {
    var seed = /^\d{1,9}$/.test(query.seed || '') ? Number(query.seed) : 1337;
    api.benchmarkSeed = seed;
    Math.random = seededRandom(seed);
  }

  var overlay = null;
  function legacyUrl() {
    try {
      var u = new URL(root.location.href);
      u.searchParams.set('physics', 'legacy');
      u.searchParams.delete('benchmark');
      return u.toString();
    } catch (e) {
      return './?physics=legacy';
    }
  }

  function show(title, lines, opts) {
    opts = opts || {};
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () { show(title, lines, opts); });
      return;
    }
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'bootGuardOverlay';
      overlay.setAttribute('role', 'alert');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(2,6,23,0.94);color:#e2e8f0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif';
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = '';
    var box = document.createElement('div');
    box.style.cssText = 'max-width:560px;width:100%;background:#0f172a;border:1px solid #334155;border-radius:12px;padding:22px';
    var h = document.createElement('h2');
    h.textContent = title;
    h.style.cssText = 'margin:0 0 10px;font-size:20px;color:#f8fafc';
    box.appendChild(h);
    for (var i = 0; i < lines.length; i++) {
      var p = document.createElement('p');
      p.textContent = lines[i];
      p.style.cssText = 'margin:0 0 8px';
      box.appendChild(p);
    }
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:14px';
    function btn(label, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font:600 14px system-ui;cursor:pointer';
      b.addEventListener('click', onClick);
      row.appendChild(b);
      return b;
    }
    btn('Reload', function () { root.location.reload(); });
    if (wantsNvde || opts.offerLegacy) btn('Play with Legacy physics', function () { root.location.href = legacyUrl(); });
    if (opts.dismissible) btn('Keep waiting', function () { overlay.style.display = 'none'; });
    box.appendChild(row);
    var tech = [];
    if (api.caps) tech.push('WebGL2 ' + (api.caps.webgl2 ? 'yes' : 'no') + ' · import maps ' + (api.caps.importMap ? 'yes' : 'no') + ' · WebAssembly ' + (api.caps.wasm ? 'yes' : 'no'));
    if (api.errors.length) tech.push('First error: ' + api.errors[0]);
    if (tech.length) {
      var small = document.createElement('p');
      small.textContent = tech.join(' — ');
      small.style.cssText = 'margin:14px 0 0;font:12px/1.4 ui-monospace,Menlo,monospace;color:#94a3b8;word-break:break-word';
      box.appendChild(small);
    }
    overlay.appendChild(box);
    overlay.style.display = 'flex';
  }

  function record(msg) {
    if (api.errors.length < 20) api.errors.push(String(msg).slice(0, 300));
  }

  root.addEventListener('error', function (e) {
    if (api.ready) return;
    var t = e && e.target;
    if (t && t !== root && (t.tagName === 'SCRIPT' || t.tagName === 'LINK')) {
      record('failed to load ' + (t.src || t.href));
      // PeerJS is only used by multiplayer: solo play still works without it.
      if (/peerjs/i.test(t.src || '')) return;
      show('The game could not finish loading', ['A required file did not download (' + (t.src || t.href || 'unknown') + ').', 'Check the connection and reload. If it keeps happening, the deployment may be missing files.']);
      return;
    }
    record((e && e.message) || 'script error');
    show('The game hit an error while starting', ['Something went wrong before the menu appeared.', 'Reloading usually fixes a one-off network problem.']);
  }, true);
  root.addEventListener('unhandledrejection', function (e) {
    if (api.ready) return;
    var r = e && e.reason;
    var msg = (r && (r.message || r.toString())) || 'unhandled rejection';
    record(msg);
    // A failed dynamic import of the main module graph is fatal; other
    // promise rejections during boot are recorded but not shown.
    if (/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|MIME type/i.test(msg)) {
      show('The game could not finish loading', ['A game module failed to load: ' + msg]);
    }
  });

  function check() {
    api.caps = detectCapabilities(document, root);
    api.problems = evaluateCapabilities(api.caps, wantsNvde);
    var fatal = api.problems.filter(function (p) { return p.fatal; });
    if (fatal.length) {
      show(fatal.some(function (p) { return p.id === 'wasm'; }) && fatal.length === 1 ? 'Experimental physics is not supported here' : 'This browser cannot run Nitro Highway Racer X', fatal.map(function (p) { return p.text; }), { offerLegacy: fatal.length === 1 && fatal[0].id === 'wasm' });
    }
  }

  api.markReady = function () {
    if (api.ready) return;
    api.ready = true;
    api.readyAtMs = Math.round(root.performance ? root.performance.now() : 0);
    if (overlay && /still loading/i.test(overlay.textContent || '')) overlay.style.display = 'none';
  };
  /** Explicit failure from the game (e.g. NVDE physics failed to load). */
  api.fail = function (title, lines, opts) {
    record(title + ': ' + (lines && lines[0]));
    show(title, lines || [], opts || {});
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();
  setTimeout(function () {
    if (api.ready || (overlay && overlay.style.display !== 'none')) return;
    show('Still loading…', ['The game has not finished starting after ' + BOOT_TIMEOUT_MS / 1000 + ' seconds.', 'On a slow connection the 3D models can take a while. You can keep waiting or reload.'], { dismissible: true });
  }, BOOT_TIMEOUT_MS);
})(typeof window !== 'undefined' ? window : globalThis);
