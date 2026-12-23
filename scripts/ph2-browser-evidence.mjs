#!/usr/bin/env node
/**
 * PH.2 browser evidence (development tool, not a game dependency).
 *
 * Headless Chromium (Playwright) against a static server of this branch:
 * Legacy with the A/B/C/D comparison panel, each NVDE handling profile
 * accelerating with the PH.2 diagnostics overlay, braking (suspension dive),
 * a smooth full-width ramp, a one-sided hit on a flared ramp, the kerb, and
 * the audio settings with the soundtrack actually decoded and playing.
 *
 *   npm run serve
 *   CHROME_PATH=/path/to/chrome GAME_URL=http://127.0.0.1:8125/ \
 *     node scripts/ph2-browser-evidence.mjs [outDir] [only=a,b]
 *
 * SwiftShader (CPU) rendering: a frame takes seconds; screenshots show what
 * the game draws and the numbers it measures, never real-device speed.
 */
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'docs/physics/ph2-evidence';
const only = process.argv[3] ? process.argv[3].split(',') : null;
const base = process.env.GAME_URL || 'http://127.0.0.1:8125/';
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  ({ chromium } = await import('playwright-core'));
}
const exe = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const glArgs = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'];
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

async function withPage(fn) {
  const browser = await chromium.launch({ headless: true, ...exe, args: glArgs });
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 300)));
  try {
    return await fn(page, errors);
  } finally {
    await browser.close();
  }
}
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 80, timeout: 900000 });
const simTime = (page) => page.evaluate(() => window.__nvdeGame?.diagnostics()?.state?.simTime ?? 0);
async function waitSim(page, sec, timeout = 3600000) {
  const t0 = await simTime(page);
  await page.waitForFunction((t) => (window.__nvdeGame?.diagnostics()?.state?.simTime ?? 0) >= t, t0 + sec, { timeout, polling: 2000 });
}
const dyn = (page) => page.evaluate(() => {
  const d = window.__nvdeGame.diagnostics();
  return { speedKmh: +d.state.speedKmh.toFixed(1), simTime: +d.state.simTime.toFixed(2), dynamics: d.dynamics, pitchDeg: +(d.telemetry.pitch * 57.2958).toFixed(2), rollDeg: +(d.telemetry.roll * 57.2958).toFixed(2) };
});
async function startNvde(page, query) {
  await page.goto(`${base}?physics=nvde&quality=LOW&diag=1&${query}`, { waitUntil: 'load', timeout: 600000 });
  await page.waitForFunction(() => window.__nvdeGame?.ready(), null, { timeout: 600000 });
  await page.evaluate(() => document.getElementById('startSoloBtn').click());
  await page.waitForFunction(() => window.__nvdeGame.state().phase === 'racing', null, { timeout: 900000, polling: 2000 });
}

if (want('legacy')) {
  say('Legacy with the comparison panel');
  log.runs.legacyPanel = await withPage(async (page, errors) => {
    await page.goto(`${base}?physics=legacy&quality=LOW`, { waitUntil: 'load', timeout: 600000 });
    await page.waitForTimeout(3000);
    await page.evaluate(() => document.getElementById('startSoloBtn').click());
    await page.waitForTimeout(8000);
    await page.evaluate(() => document.querySelector('#physicsModePanel button')?.click());
    await page.waitForTimeout(1500);
    await shot(page, '01_legacy_with_profile_panel');
    const buttons = await page.evaluate(() => [...document.querySelectorAll('#physicsModePanel button')].map((b) => b.textContent));
    return { physics: await page.evaluate(() => window.__NHRX_PHYSICS__), buttons, errors };
  });
  save();
}

for (const id of ['authentic', 'sport', 'nitrox']) {
  if (!want(id)) continue;
  say(`NVDE ${id}: acceleration with diagnostics`);
  log.runs[`accel_${id}`] = await withPage(async (page, errors) => {
    await startNvde(page, `handling=${id}`);
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 400, lane: 0 }));
    const samples = [];
    for (const t of [1, 2, 4]) {
      await waitSim(page, t === 1 ? 1 : t / 2);
      samples.push(await dyn(page));
    }
    await shot(page, `02_${id}_accelerating_diagnostics`);
    // Hard braking: suspension dive on the overlay.
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 0, lane: 0, brake: true }));
    await waitSim(page, 0.5);
    const braking = await dyn(page);
    if (id === 'authentic') await shot(page, '03_authentic_braking_suspension_dive');
    const panel = await page.evaluate(() => document.querySelector('#physicsModePanel button')?.textContent ?? null);
    const overlay = await page.evaluate(() => document.getElementById('nvdeDiagnostics')?.innerText ?? null);
    return { panelLabel: panel, samples, braking, overlay, errors };
  });
  save();
}

const scenarios = [
  ['ramp_full_smooth', 'handling=authentic&ramps=smooth&scenario=ramp-full&speed=100', '04_ramp_full_width_smooth'],
  ['ramp_left_flared', 'handling=authentic&ramps=flared&scenario=ramp-left&speed=40', '05_ramp_one_sided_flared'],
  ['ramp_left_classic', 'handling=authentic&ramps=classic&scenario=ramp-left&speed=40', '06_ramp_one_sided_classic'],
  ['kerb', 'handling=authentic&scenario=kerb&speed=60', '07_kerb_traversal'],
];
for (const [key, q, name] of scenarios) {
  if (!want(key)) continue;
  say(`scenario ${key}`);
  log.runs[key] = await withPage(async (page, errors) => {
    await startNvde(page, q);
    const mid = key.startsWith('ramp')
      ? page.waitForFunction(() => window.__nvdeGame.state().playerRelY > 1.0, null, { timeout: 5400000, polling: 3000 }).then(async () => { await shot(page, `${name}_mid`); return dyn(page); }).catch(() => null)
      : null;
    await page.waitForFunction(() => !!window.__NHRX_SCENARIO__, null, { timeout: 7200000, polling: 5000 });
    const midState = mid ? await mid : null;
    await shot(page, name);
    return { result: await page.evaluate(() => window.__NHRX_SCENARIO__), mid: midState, errors };
  });
  save();
}

if (want('audio')) {
  say('audio settings + soundtrack decode/playback');
  log.runs.audio = await withPage(async (page, errors) => {
    await page.goto(`${base}?physics=nvde&quality=LOW`, { waitUntil: 'load', timeout: 600000 });
    await page.waitForTimeout(3000);
    await page.mouse.click(10, 10); // first interaction: unlocks Web Audio and starts the soundtrack
    await page.waitForFunction(() => window.__NHRX_AUDIO__?.music.state === 'playing' || window.__NHRX_AUDIO__?.music.state === 'error', null, { timeout: 300000, polling: 500 });
    await page.evaluate(() => {
      const tab = [...document.querySelectorAll('button, [data-tab]')].find((b) => /settings/i.test(b.textContent || '') || b.dataset?.tab === 'settings');
      tab?.click();
    });
    await page.waitForTimeout(2500);
    await shot(page, '08_audio_settings');
    const st = await page.evaluate(() => {
      const a = window.__NHRX_AUDIO__;
      return {
        music: { state: a.music.state, error: a.music.error, scene: a.music.scene, targetGain: a.music.targetGain, voices: a.music.voices, position: a.music.position },
        loader: { ...a.loader.stats, musicLoaded: a.loader.isLoaded('music.nitrox-racing'), startupFailure: a.loader.failureOf('startup.lamborghini') },
        startup: { ...a.startupAudio.stats },
        statusText: document.getElementById('audioAssetStatus')?.textContent ?? null,
        audioRequests: performance.getEntriesByType('resource').filter((e) => /assets\/audio\//.test(e.name)).map((e) => ({ name: e.name.replace(location.origin, ''), transferSize: e.transferSize, decodedBodySize: e.decodedBodySize })),
      };
    });
    // Start a race: soundtrack moves to the race level; the start-up recording is not installed (licence pending).
    await page.evaluate(() => document.getElementById('startSoloBtn')?.click());
    await page.waitForTimeout(6000);
    const race = await page.evaluate(() => ({ scene: window.__NHRX_AUDIO__.music.scene, targetGain: window.__NHRX_AUDIO__.music.targetGain, startup: { ...window.__NHRX_AUDIO__.startupAudio.stats } }));
    return { ...st, race, errors };
  });
  save();
}

say('done');
