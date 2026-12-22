#!/usr/bin/env node
/**
 * PH.1H startup lifecycle and compatibility audit (development tool, not a
 * game dependency).
 *
 * Drives the real game in Chromium through Playwright and records, per mode:
 *   - every network request with status and Content-Type (failed requests,
 *     4xx/5xx, wrong MIME for .js/.mjs/.wasm/.glb/.json/.mp3);
 *   - console errors / warnings and uncaught page errors;
 *   - timings for: first lobby frame, NVDE physics ready, race start;
 *   - the lifecycle Home Hub -> Garage -> start -> restart -> back to the
 *     Home Hub, and (NVDE) the switch link to the other mode.
 *
 *   npm run serve                                   # http://127.0.0.1:8125
 *   npm i --no-save playwright-core                 # tooling only
 *   CHROME_PATH=/path/to/chrome node scripts/ph1h-startup-audit.mjs [out.json]
 *
 * Timings from a headless software-rendered browser are NOT real-device
 * performance; the output records the renderer string so nobody can mistake
 * them for it.
 */
import fs from 'node:fs';

const out = process.argv[2] || 'docs/physics/ph1h-evidence/startup-audit.json';
const base = process.env.GAME_URL || 'http://127.0.0.1:8125/';
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
const launchOpts = { headless: true };
if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
if (process.env.CHROME_ARGS) launchOpts.args = JSON.parse(process.env.CHROME_ARGS);
const viewport = { width: Number(process.env.VW || 960), height: Number(process.env.VH || 540) };
const shotDir = process.env.SHOT_DIR || null;
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const EXPECTED_MIME = [
  [/\.(m?js)(\?|$)/, /javascript/],
  [/\.wasm(\?|$)/, /application\/wasm/],
  [/\.json(\?|$)/, /json/],
  [/\.glb(\?|$)/, /(gltf-binary|octet-stream)/],
  [/\.mp3(\?|$)/, /audio\/mpeg/],
  [/\.css(\?|$)/, /text\/css/],
];

const browser = await chromium.launch(launchOpts);
// Re-running a subset (ONLY=...) keeps the other runs already in the file.
let previous = {};
try {
  previous = JSON.parse(fs.readFileSync(out, 'utf8')).runs || {};
} catch {
  previous = {};
}
const report = { startedAt: new Date().toISOString(), base, viewport, browser: browser.version(), runs: { ...previous } };

async function audit(name, query, steps) {
  say(`${name}: ${query}`);
  const page = await browser.newPage({ viewport });
  const r = { url: query, console: [], pageErrors: [], failed: [], badStatus: [], badMime: [], requests: 0, physicsRequests: [], timings: {}, lifecycle: [] };
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') r.console.push(`${m.type()}: ${m.text()}`.slice(0, 300));
  });
  page.on('pageerror', (e) => r.pageErrors.push(String(e.message).slice(0, 300)));
  page.on('requestfailed', (q) => r.failed.push(`${q.url()} ${q.failure()?.errorText || ''}`));
  page.on('response', (resp) => {
    const u = resp.url();
    if (!u.startsWith(base)) return;
    r.requests += 1;
    if (/rapier|\/src\/physics\/|\/src\/nvde\//.test(u)) r.physicsRequests.push(u.slice(base.length));
    if (resp.status() >= 400) r.badStatus.push(`${resp.status()} ${u.slice(base.length)}`);
    const ct = resp.headers()['content-type'] || '';
    for (const [re, want] of EXPECTED_MIME) if (re.test(u) && !want.test(ct)) r.badMime.push(`${u.slice(base.length)} -> ${ct}`);
  });
  const t0 = Date.now();
  const mark = (k) => {
    r.timings[k] = Date.now() - t0;
    say(`${name}: ${k} @ ${r.timings[k]} ms`);
  };
  const vis = (id) => page.evaluate((i) => {
    const e = document.getElementById(i);
    return !!e && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
  }, id);
  const waitVis = async (id, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await vis(id).catch(() => false)) return true;
      await page.waitForTimeout(500);
    }
    return false;
  };
  const step = (label, ok, extra = {}) => {
    r.lifecycle.push({ step: label, ok: !!ok, atMs: Date.now() - t0, ...extra });
    say(`${name}: ${ok ? 'ok  ' : 'FAIL'} ${label}`);
  };
  try {
    await page.goto(base + query, { waitUntil: 'load', timeout: 300000 });
    mark('load');
    r.capabilities = await page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl2 = c.getContext('webgl2');
      let renderer = null;
      if (gl2) {
        const ext = gl2.getExtension('WEBGL_debug_renderer_info');
        renderer = ext ? gl2.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl2.getParameter(gl2.RENDERER);
      }
      return {
        webgl2: !!gl2,
        renderer,
        importMap: typeof HTMLScriptElement.supports === 'function' ? HTMLScriptElement.supports('importmap') : null,
        wasm: typeof WebAssembly === 'object',
      };
    });
    await steps({ page, vis, waitVis, step, mark, r });
  } catch (e) {
    step(`exception: ${String(e.message).slice(0, 200)}`, false);
  }
  r.bootGuard = await page.evaluate(() => {
    const b = window.__NHRX_BOOT__;
    return b ? { ready: b.ready, readyAtMs: b.readyAtMs, caps: b.caps, problems: b.problems, errors: b.errors, overlayShown: !!document.getElementById('bootGuardOverlay') && document.getElementById('bootGuardOverlay').style.display !== 'none' } : null;
  }).catch(() => null);
  await page.close();
  report.runs[name] = r;
  fs.mkdirSync(out.replace(/\/[^/]+$/, ''), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
}

const shot = async (page, n) => {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: `${shotDir}/${n}.jpg`, type: 'jpeg', quality: 80, timeout: 300000 });
};

async function lifecycle({ page, vis, waitVis, step, mark }, nvde) {
  step('home hub visible', await waitVis('lobbyOverlay', 120000));
  mark('hub');
  await shot(page, `${nvde ? 'nvde' : 'legacy'}_00_home_hub`);
  await page.evaluate(() => document.querySelector('#mainNav [data-screen="garage"]').click());
  step('garage opens', await waitVis('screenGarage', 30000));
  await page.waitForFunction(() => document.querySelectorAll('#carList > *').length > 0, null, { timeout: 60000 }).then(() => step('car list populated', true), () => step('car list populated', false));
  if (nvde) {
    const ready = await page.waitForFunction(() => window.__nvdeGame?.ready(), null, { timeout: 180000 }).then(() => true, () => false);
    step('NVDE physics ready', ready);
    mark('physicsReady');
  }
  await page.evaluate(() => document.getElementById('startSoloBtn').click());
  step('race HUD shown', await waitVis('hud', 120000));
  mark('raceStart');
  if (nvde) {
    const running = await page.waitForFunction(() => window.__nvdeGame?.state().phase === 'racing', null, { timeout: 180000 }).then(() => true, () => false);
    step('NVDE race running', running);
    const d = await page.evaluate(() => window.__nvdeGame.diagnostics());
    step('Rapier load and init measured', Number.isFinite(d?.load?.rapierTotalMs), { rapierTotalMs: d?.load?.rapierTotalMs, nvdeLoadMs: d?.load?.loadMs });
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 120, lane: 0 }));
    await page.waitForTimeout(15000);
    const s = await page.evaluate(() => window.__nvdeGame.state());
    step('NVDE car moves', s.speedKmh > 5, { speedKmh: s.speedKmh });
    await shot(page, 'nvde_01_racing');
    await page.evaluate(() => window.__nvdeGame.endRun());
  } else {
    await page.waitForTimeout(15000);
    await shot(page, 'legacy_01_racing');
    // Legacy has no end-run button: pause (Q) and use the pause menu's garage button.
    await page.keyboard.press('q');
    await page.waitForTimeout(1500);
  }
  if (nvde) {
    step('game-over screen', await waitVis('gameOver', 60000));
    await page.evaluate(() => document.getElementById('restartRaceBtn').click());
    const again = await page.waitForFunction(() => window.__nvdeGame?.state().phase === 'racing', null, { timeout: 180000 }).then(() => true, () => false);
    step('restart starts a new run', again);
    await page.evaluate(() => window.__nvdeGame.endRun());
    await waitVis('gameOver', 60000);
    await page.evaluate(() => document.getElementById('backToGarageBtn').click());
  } else {
    const paused = await vis('pauseOverlay');
    step('pause menu', paused);
    if (paused) await page.evaluate(() => document.getElementById('pauseGarageBtn').click());
  }
  step('back to the Home Hub / garage', await waitVis('lobbyOverlay', 60000));
  if (nvde) {
    const href = await page.evaluate(() => document.querySelector('[data-nvde-switch]')?.dataset.nvdeSwitch || null);
    step('switch-mode link present', !!href, { href });
  }
}

const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
if (!only || only.includes('default')) {
  await audit('default', '', async ({ step, waitVis, r }) => {
    step('home hub visible', await waitVis('lobbyOverlay', 120000));
    step('no physics download on the default URL', r.physicsRequests.length === 0, { physicsRequests: r.physicsRequests.length });
  });
}
if (!only || only.includes('legacy')) await audit('legacy', '?physics=legacy&quality=LOW', (ctx) => lifecycle(ctx, false));
if (!only || only.includes('nvde')) await audit('nvde', '?physics=nvde&quality=LOW&diag=1', (ctx) => lifecycle(ctx, true));
if (!only || only.includes('badmode')) {
  await audit('invalid-mode', '?physics=banana&weather=99&quality=ZZZ&car=../../x', async ({ step, waitVis, page, r }) => {
    step('home hub visible', await waitVis('lobbyOverlay', 120000));
    const m = await page.evaluate(() => window.__NHRX_PHYSICS__);
    step('unknown physics value falls back to legacy', m?.mode === 'legacy', { mode: m?.mode });
    step('no physics download', r.physicsRequests.length === 0);
  });
}
report.finishedAt = new Date().toISOString();
fs.writeFileSync(out, JSON.stringify(report, null, 2));
await browser.close();
say('done', out);
