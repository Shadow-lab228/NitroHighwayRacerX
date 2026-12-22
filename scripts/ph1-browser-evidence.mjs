#!/usr/bin/env node
/**
 * NVDE PH.1 browser evidence capture (development tool, not a game dependency).
 *
 * Drives the real game (index.html) in Chromium through Playwright:
 *   - Legacy (default URL): records every network request and checks that no
 *     Rapier / NVDE file is fetched;
 *   - NVDE (?physics=nvde): drives the physical Aventador on the endless
 *     highway with the development autopilot (window.__nvdeGame), over a
 *     full-width ramp and one-sided ramps, records per-frame telemetry and
 *     takes screenshots.
 *
 *   npm run serve                                   # http://127.0.0.1:8125
 *   npm i --no-save playwright                      # tooling only
 *   CHROME_PATH=/path/to/chrome node scripts/ph1-browser-evidence.mjs [outDir]
 *
 * Headless software rendering (SwiftShader) is very slow; every number this
 * script writes is labelled with the browser, renderer and viewport used and
 * must not be quoted as real-device performance.
 */
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'docs/physics/ph1-evidence';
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
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
fs.mkdirSync(outDir, { recursive: true });

const log = { startedAt: new Date().toISOString(), viewport, base, scenarios: {}, notes: [] };
const save = () => fs.writeFileSync(path.join(outDir, 'evidence.json'), JSON.stringify(log, null, 2));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch(launchOpts);

async function newPage() {
  const page = await browser.newPage({ viewport });
  const consoleLog = [];
  const requests = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleLog.push(`${m.type()}: ${m.text()}`.slice(0, 300));
  });
  page.on('pageerror', (e) => consoleLog.push(`pageerror: ${e.message}`));
  page.on('request', (r) => requests.push(r.url()));
  return { page, consoleLog, requests };
}
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: 'jpeg', quality: 82, timeout: 300000 });

// ---- Legacy: unchanged default, zero physics downloads -------------------------
if (!only || only.includes('legacy')) {
  const { page, consoleLog, requests } = await newPage();
  say('legacy: loading');
  await page.goto(`${base}?physics=legacy&quality=LOW`, { waitUntil: 'load', timeout: 300000 });
  await page.waitForTimeout(8000);
  await page.evaluate(() => document.getElementById('startSoloBtn').click());
  await page.waitForTimeout(20000);
  const physicsRequests = requests.filter((u) => /rapier|\/src\/physics\/|\/src\/nvde\//.test(u));
  const state = await page.evaluate(() => ({ physics: window.__NHRX_PHYSICS__, stats: window.__NITRO_STATS__ }));
  await shot(page, '01_legacy_mode_racing');
  await page.close();
  // The production default URL (no ?physics) as well.
  const def = await newPage();
  await def.page.goto(base, { waitUntil: 'load', timeout: 300000 });
  await def.page.waitForTimeout(8000);
  const defPhysics = def.requests.filter((u) => /rapier|\/src\/physics\/|\/src\/nvde\//.test(u));
  const defMode = await def.page.evaluate(() => window.__NHRX_PHYSICS__);
  log.scenarios.legacy = {
    physicsRequests,
    defaultUrlPhysicsRequests: defPhysics,
    defaultUrlMode: defMode,
    totalRequests: requests.length,
    state,
    console: consoleLog.slice(0, 20),
  };
  await def.page.close();
  save();
  say('legacy: physics requests', physicsRequests.length, 'default url', defPhysics.length);
}

// ---- NVDE ------------------------------------------------------------------------
const { page, consoleLog, requests } = await newPage();
say('nvde: loading');
const t0 = Date.now();
await page.goto(`${base}?physics=nvde&quality=LOW&diag=1`, { waitUntil: 'load', timeout: 300000 });
await page.waitForFunction(() => window.__nvdeGame?.ready(), null, { timeout: 300000, polling: 500 });
log.nvdeLoadWallMs = Date.now() - t0;
log.nvdeRequests = requests.filter((u) => /rapier|\/src\/physics\/|\/src\/nvde\//.test(u));
await page.evaluate(() => document.getElementById('startSoloBtn').click());
await page.waitForFunction(() => window.__nvdeGame.state().phase === 'racing', null, { timeout: 120000, polling: 500 });
say('nvde: racing');

// Per-frame recorder inside the page.
await page.evaluate(() => {
  window.__rec = [];
  window.__recOn = false;
  function f() {
    if (window.__recOn) {
      const d = window.__nvdeGame.diagnostics();
      if (d) {
        const t = d.telemetry;
        window.__rec.push({
          sim: +t.simTime.toFixed(3),
          s: +d.state.carS.toFixed(2),
          u: +d.state.laneX.toFixed(3),
          h: +d.state.relY.toFixed(3),
          kmh: +d.state.speedKmh.toFixed(1),
          air: t.airborne,
          wheels: t.groundedWheels,
          onRamp: d.state.onRamp,
          pitch: +(t.pitch * 57.2958).toFixed(1),
          roll: +(t.roll * 57.2958).toFixed(1),
          yaw: +(t.yaw * 57.2958).toFixed(1),
          rollRate: +t.angularVelocity.z.toFixed(3),
          comp: Array.from(t.suspensionCompression).map((x) => +x.toFixed(3)),
          land: t.landingIntensity ? Math.round(t.landingIntensity) : 0,
        });
      }
    }
    requestAnimationFrame(f);
  }
  requestAnimationFrame(f);
});
const rec = async (on) => page.evaluate((v) => {
  window.__recOn = v;
  if (v) window.__rec = [];
  return v ? null : window.__rec;
}, on);

async function rampRun(name, { kind = 'launch', offset = 0, kmh = 110, approach = 160, shots = true }) {
  if (only && !only.includes(name)) return;
  say(`${name}: setting up`);
  const ch = await page.evaluate(() => window.__nvdeGame.challenges());
  const st = await page.evaluate(() => window.__nvdeGame.state());
  const ramp = ch.filter((c) => c.kind === kind && c.s > st.roadDistance + approach + 20).sort((a, b) => a.s - b.s)[0];
  if (!ramp) {
    log.notes.push(`${name}: no ${kind} ramp ahead`);
    return;
  }
  const lane = ramp.laneX + offset;
  const sStart = ramp.s - ramp.halfLen - approach;
  await page.evaluate(({ ahead, lane }) => window.__nvdeGame.teleport(ahead, lane), { ahead: sStart - st.roadDistance, lane });
  await page.evaluate(({ kmh, lane }) => window.__nvdeGame.setAutopilot({ targetKmh: kmh, lane }), { kmh, lane });
  await rec(true);
  // Hold the lane until 25 m before the ramp, then hands off (no steering) through the ramp.
  await page.waitForFunction((rs) => window.__nvdeGame.state().roadDistance > rs - 28, ramp.s - ramp.halfLen, { timeout: 900000, polling: 'raf' });
  await page.evaluate((kmh) => window.__nvdeGame.setAutopilot({ targetKmh: kmh, lane: null, steer: 0 }), kmh);
  const out = { ramp, lane, offset, targetKmh: kmh, shots: [] };
  if (shots) {
    await page.waitForFunction(() => window.__nvdeGame.diagnostics().state.onRamp, null, { timeout: 600000, polling: 'raf' }).catch(() => null);
    await shot(page, `${name}_a_on_ramp`);
    out.shots.push(`${name}_a_on_ramp.jpg`);
    const gotAir = await page.waitForFunction(() => window.__nvdeGame.diagnostics().telemetry.airborne, null, { timeout: 600000, polling: 'raf' }).then(() => true).catch(() => false);
    if (gotAir) {
      await shot(page, `${name}_b_airborne`);
      out.shots.push(`${name}_b_airborne.jpg`);
    }
  }
  // Let it play out: landing / settling.
  const sEnd = ramp.s + 140;
  await page.waitForFunction((se) => window.__nvdeGame.state().roadDistance > se || window.__nvdeGame.diagnostics().state.recoveries > 0, sEnd, { timeout: 900000, polling: 500 }).catch(() => null);
  if (shots) {
    await shot(page, `${name}_c_after`);
    out.shots.push(`${name}_c_after.jpg`);
  }
  const frames = await rec(false);
  out.frames = frames;
  const air = frames.filter((f) => f.air);
  out.summary = {
    frames: frames.length,
    maxAbsRollDeg: Math.max(0, ...frames.map((f) => Math.abs(f.roll))),
    maxPitchDeg: Math.max(...frames.map((f) => f.pitch)),
    minPitchDeg: Math.min(...frames.map((f) => f.pitch)),
    airborneFrames: air.length,
    maxHeightM: Math.max(...frames.map((f) => f.h)),
    peakLandingLoadN: Math.max(0, ...frames.map((f) => f.land)),
    recoveries: (await page.evaluate(() => window.__nvdeGame.diagnostics().state.recoveries)),
    rampTakeoffKmh: frames.find((f) => f.air)?.kmh ?? null,
  };
  log.scenarios[name] = out;
  save();
  say(`${name}: done`, JSON.stringify(out.summary));
  await page.evaluate(() => window.__nvdeGame.recover());
}

try {
  // Highway cruising with overlay, suspension under braking.
  if (!only || only.includes('cruise')) {
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 150, lane: -4.5 }));
    await page.waitForFunction(() => window.__nvdeGame.state().speedKmh > 140, null, { timeout: 900000, polling: 1000 });
    await page.evaluate(() => window.__nvdeGame.resetStats());
    await page.waitForTimeout(15000);
    await shot(page, '02_nvde_highway_overlay');
    log.scenarios.cruise = { diagnostics: await page.evaluate(() => window.__nvdeGame.report()) };
    await rec(true);
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 0, lane: -4.5, brake: true }));
    await page.waitForTimeout(2500);
    await shot(page, '03_nvde_braking_pitch');
    await page.waitForFunction(() => window.__nvdeGame.state().speedKmh < 5, null, { timeout: 900000, polling: 500 });
    log.scenarios.cruise.braking = await rec(false);
    save();
    say('cruise: done');
  }
  await rampRun('04_full_width_ramp', { kind: 'launch', offset: 0, kmh: 110 });
  await rampRun('05_one_sided_ramp_right', { kind: 'launch', offset: 3.0, kmh: 60 });
  await rampRun('06_one_sided_ramp_left', { kind: 'launch', offset: -3.0, kmh: 60 });
  await rampRun('07_one_sided_ramp_fast', { kind: 'launch', offset: 3.0, kmh: 150 });
  await rampRun('08_mega_ramp', { kind: 'mega', offset: 0, kmh: 130 });
  if (!only || only.includes('cockpit')) {
    await page.evaluate(() => window.__nvdeGame.setAutopilot({ targetKmh: 120, lane: 4.5 }));
    await page.evaluate(() => window.__nvdeGame.setCamera(2));
    await page.waitForTimeout(15000);
    await shot(page, '09_nvde_cockpit_camera');
    await page.evaluate(() => window.__nvdeGame.setCamera(0));
  }
  if (!only || only.includes('weather')) {
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await page.keyboard.press('t');
    await page.waitForTimeout(15000);
    await shot(page, '10_nvde_weather');
    log.scenarios.weather = { surface: await page.evaluate(() => window.__nvdeGame.diagnostics().highway.roadSurface) };
  }
} catch (e) {
  log.notes.push(`error: ${e.message}`);
  say('error', e.message);
}

log.finalDiagnostics = await page.evaluate(() => window.__nvdeGame.report()).catch(() => null);
log.environment = await page.evaluate(() => {
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2');
  const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    userAgent: navigator.userAgent,
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    hardwareConcurrency: navigator.hardwareConcurrency,
  };
});
log.console = consoleLog.slice(0, 40);
log.finishedAt = new Date().toISOString();
save();
await browser.close();
say('done');
