#!/usr/bin/env node
/**
 * PH.1H browser evidence (development tool, not a game dependency).
 *
 * Captures, in headless Chromium through Playwright: the boot guard's error
 * screen without WebGL, the NVDE load-failure screen, Legacy and NVDE
 * racing with the diagnostics overlay, the acceptance checklist, a ramp
 * scenario and short Legacy / NVDE benchmark runs with their result panels.
 *
 *   npm run serve                                   # or any static server
 *   npm i --no-save playwright-core                 # tooling only
 *   CHROME_PATH=/path/to/chrome GAME_URL=http://127.0.0.1:8125/ \
 *     node scripts/ph1h-browser-evidence.mjs [outDir] [only=a,b]
 *
 * Headless Chromium renders with SwiftShader (CPU): a frame takes seconds,
 * so every frame-rate figure here is labelled as not representative of real
 * hardware. Screenshots show what the game draws, not how fast.
 */
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'docs/physics/ph1h-evidence';
const only = process.argv[3] ? process.argv[3].split(',') : null;
const base = process.env.GAME_URL || 'http://127.0.0.1:8125/';
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
const exe = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const glArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const viewport = { width: Number(process.env.VW || 640), height: Number(process.env.VH || 360) };
fs.mkdirSync(outDir, { recursive: true });
const logPath = path.join(outDir, 'browser-evidence.json');
const log = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : { runs: {} };
log.base = base;
log.viewport = viewport;
log.note = 'headless Chromium with SwiftShader (software) rendering: frame rates are NOT real-device performance';
const save = () => fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const want = (k) => !only || only.includes(k);

async function withPage(args, fn) {
  const browser = await chromium.launch({ headless: true, ...exe, args });
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 300));
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 300)));
  try {
    return await fn(page, errors);
  } finally {
    await browser.close();
  }
}
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 80, timeout: 600000 });
const overlayText = (page) => page.evaluate(() => document.getElementById('bootGuardOverlay')?.innerText ?? null);

if (want('nowebgl')) {
  say('no WebGL');
  log.runs.noWebgl = await withPage(['--disable-webgl', '--disable-3d-apis'], async (page, errors) => {
    await page.goto(base, { waitUntil: 'load', timeout: 300000 });
    await page.waitForSelector('#bootGuardOverlay', { timeout: 60000 });
    await page.waitForTimeout(1500);
    await shot(page, '01_no_webgl_error_screen');
    return { overlay: await overlayText(page), boot: await page.evaluate(() => ({ caps: window.__NHRX_BOOT__?.caps, problems: window.__NHRX_BOOT__?.problems })), errors };
  });
  save();
}

if (want('nvdefail')) {
  say('NVDE load failure');
  log.runs.nvdeLoadFailure = await withPage(glArgs, async (page, errors) => {
    await page.route('**/vendor/rapier3d-compat@0.21.0/**', (r) => r.abort());
    await page.goto(`${base}?physics=nvde&quality=LOW`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForSelector('#bootGuardOverlay', { timeout: 180000 });
    await page.waitForTimeout(1500);
    await shot(page, '02_nvde_load_failure_screen');
    return { overlay: await overlayText(page), errors };
  });
  save();
}

if (want('legacy')) {
  say('Legacy racing');
  log.runs.legacy = await withPage(glArgs, async (page, errors) => {
    await page.goto(`${base}?physics=legacy&quality=LOW`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForTimeout(6000);
    await shot(page, '03_home_hub_legacy');
    await page.evaluate(() => document.getElementById('startSoloBtn').click());
    await page.waitForTimeout(25000);
    await page.evaluate(() => document.querySelector('#physicsModePanel button')?.click());
    await page.waitForTimeout(3000);
    await shot(page, '04_legacy_racing_with_mode_panel');
    return { physics: await page.evaluate(() => window.__NHRX_PHYSICS__), errors };
  });
  save();
}

if (want('nvde')) {
  say('NVDE racing + diagnostics + checklist');
  log.runs.nvde = await withPage(glArgs, async (page, errors) => {
    await page.goto(`${base}?physics=nvde&quality=LOW&diag=1`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForFunction(() => window.__nvdeGame?.ready(), null, { timeout: 300000 });
    await page.evaluate(() => document.getElementById('startSoloBtn').click());
    await page.waitForFunction(() => window.__nvdeGame.state().phase === 'racing', null, { timeout: 300000 });
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 140, lane: 0 }));
    await page.waitForTimeout(60000);
    await shot(page, '05_nvde_racing_diagnostics');
    const diagText = await page.evaluate(() => document.getElementById('nvdeDiagnostics')?.innerText ?? null);
    const diag = await page.evaluate(() => window.__nvdeGame.report());
    await page.evaluate(() => {
      document.querySelector('#physicsModePanel button')?.click();
      [...document.querySelectorAll('#physicsModePanel button')].find((b) => /Acceptance/.test(b.textContent))?.click();
    });
    await page.waitForSelector('#acceptanceChecklist', { timeout: 120000 });
    await page.waitForTimeout(4000);
    await shot(page, '06_acceptance_checklist');
    const checklist = await page.evaluate(() => document.querySelector('#acceptanceChecklist p:nth-of-type(2)')?.innerText ?? null);
    return { diagText, frame: diag?.frame, step: diag?.timing?.step, counts: diag?.counts, checklist, errors };
  });
  save();
}

for (const mode of ['legacy', 'nvde']) {
  if (!want(`bench-${mode}`)) continue;
  say(`benchmark ${mode}`);
  log.runs[`benchmark_${mode}`] = await withPage(glArgs, async (page, errors) => {
    await page.goto(`${base}?physics=${mode}&benchmark=1&benchDuration=10&quality=LOW`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForFunction(() => window.__NHRX_BENCH__?.result, null, { timeout: 5400000, polling: 5000 });
    await page.waitForTimeout(2000);
    await shot(page, `07_benchmark_result_${mode}`);
    const r = await page.evaluate(() => window.__NHRX_BENCH__.result);
    fs.writeFileSync(path.join(outDir, `benchmark-${mode}-headless.json`), JSON.stringify(r, null, 2));
    return { endedEarly: r.endedEarly, rendered: r.rendered, simulation: r.simulation, crashes: r.crashes?.count, validity: r.measurementValidity, errors };
  });
  save();
}

if (want('scenario')) {
  say('scenario ramp-left 60');
  log.runs.scenario = await withPage(glArgs, async (page, errors) => {
    await page.goto(`${base}?physics=nvde&quality=LOW&scenario=ramp-left&speed=60`, { waitUntil: 'load', timeout: 300000 });
    await page.waitForFunction(() => window.__nvdeGame?.ready(), null, { timeout: 300000 });
    await page.evaluate(() => document.getElementById('startSoloBtn').click());
    await page.waitForFunction(() => window.__nvdeGame.state().playerRelY > 1.2, null, { timeout: 3600000, polling: 3000 });
    await shot(page, '08_scenario_left_wheels_on_ramp');
    await page.waitForFunction(() => !!window.__NHRX_SCENARIO__, null, { timeout: 5400000, polling: 5000 });
    await shot(page, '09_scenario_result');
    return { result: await page.evaluate(() => window.__NHRX_SCENARIO__), errors };
  });
  save();
}
log.finishedAt = new Date().toISOString();
save();
say('done');
