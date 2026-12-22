#!/usr/bin/env node
/**
 * NVDE PH.0 browser evidence capture (development tool, not a game dependency).
 *
 * Drives physics-lab.html in a real Chromium through Playwright, using the
 * lab's own automation hook (window.__nvdeLab), and saves screenshots plus a
 * JSON log of telemetry and timing.
 *
 *   npm run serve                                  # http://127.0.0.1:8125
 *   npm i --no-save playwright                     # tooling only
 *   CHROME_PATH=/path/to/chrome node scripts/physics-browser-evidence.mjs [outDir]
 *
 * The browser, GPU and CPU used are written into the JSON so results are
 * never quoted without their conditions.
 */
import fs from 'node:fs';
import path from 'node:path';

const outDir = process.argv[2] || 'docs/physics/evidence';
const base = process.env.LAB_URL || 'http://127.0.0.1:8125/physics-lab.html';
const { chromium } = await import('playwright');
const launchOpts = { headless: true };
if (process.env.CHROME_PATH) launchOpts.executablePath = process.env.CHROME_PATH;
if (process.env.CHROME_ARGS) launchOpts.args = JSON.parse(process.env.CHROME_ARGS);
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const consoleLog = [];
page.on('console', (m) => consoleLog.push(`${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => consoleLog.push(`pageerror: ${e.message}`));
const log = { startedAt: new Date().toISOString(), scenarios: {} };

async function open(query) {
  await page.goto(`${base}?${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__nvdeLab?.ready, null, { timeout: 180000 });
  await page.waitForTimeout(1500);
}
const lab = (fn, arg) => page.evaluate(fn, arg);
const shot = (name) => page.screenshot({ path: path.join(outDir, `${name}.png`) });
// Resolves with the telemetry captured in the same frame the condition held
// (screenshots follow a few frames later on slow software-rendered GPUs).
async function waitTelemetry(predicateSrc, timeout = 60000) {
  const handle = await page.waitForFunction(
    new Function(`const t = window.__nvdeLab.telemetry(); return (${predicateSrc}) ? { t, td: window.__nvdeLab.touchdown() } : false;`),
    null,
    { timeout, polling: 'raf' }
  );
  return handle.jsonValue();
}
async function sample() {
  return lab(() => ({ t: window.__nvdeLab.telemetry(), td: window.__nvdeLab.touchdown() }));
}

// Environment facts.
await open('zone=straight&quality=LOW');
log.environment = await lab(() => {
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2');
  const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory ?? null,
    webgl2: !!gl,
    gpuRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER),
  };
});

const from = Number(process.env.FROM_SCENARIO || 1);
if (from <= 1) {
// 1. Normal driving.
await lab(() => { window.__nvdeLab.setCamera('chase'); window.__nvdeLab.setAutopilot({ targetKmh: 100 }); });
log.scenarios.normalDriving = await waitTelemetry('t.speedKmh > 95 && t.position.z < -60');
await shot('01_normal_driving');

// 2. Independent wheel suspension on uneven terrain.
await lab(() => { window.__nvdeLab.teleport('6'); window.__nvdeLab.setCamera('side'); window.__nvdeLab.setDebug({ rays: true, contacts: true }); window.__nvdeLab.setAutopilot({ targetKmh: 45 }); });
log.scenarios.terrain = await waitTelemetry('t.position.z < -40 && Math.max(...t.suspensionCompression) - Math.min(...t.suspensionCompression) > 0.2');
await shot('02_terrain_independent_wheels');

// 3. Symmetric (full-width) ramp launch.
await lab(() => { window.__nvdeLab.teleport('3'); window.__nvdeLab.setCamera('side'); window.__nvdeLab.setAutopilot({ targetKmh: 110 }); });
log.scenarios.fullRampAir = await waitTelemetry('t.airborne && t.position.z < -72');
await shot('03_full_ramp_airborne');
await waitTelemetry('!t.airborne && t.position.z < -100');
await page.waitForTimeout(400);
log.scenarios.fullRampLanding = await sample();

// 4. Right-wheel ramp at moderate speed: tilt, no roll-over.
await lab(() => { window.__nvdeLab.teleport('4'); window.__nvdeLab.setCamera('front'); window.__nvdeLab.setAutopilot({ targetKmh: 60 }); });
log.scenarios.rightRamp60 = await waitTelemetry('t.roll > 0.35');
await shot('04_right_ramp_tilt_60kmh');

// 5. Left-wheel ramp at moderate speed: mirror image.
await lab(() => { window.__nvdeLab.teleport('5'); window.__nvdeLab.setCamera('front'); window.__nvdeLab.setAutopilot({ targetKmh: 60 }); });
log.scenarios.leftRamp60 = await waitTelemetry('t.roll < -0.35');
await shot('05_left_ramp_tilt_60kmh');

// 6. Right-wheel ramp at 120 km/h: airborne roll emerging from the one-sided impulse.
await lab(() => { window.__nvdeLab.teleport('4'); window.__nvdeLab.setCamera('front'); window.__nvdeLab.setAutopilot({ targetKmh: 120 }); });
const rollFrames = [];
rollFrames.push((await waitTelemetry('t.groundedWheels === 0 && t.roll > 0.6')).t);
await shot('06a_right_ramp_120_roll_early');
rollFrames.push((await waitTelemetry('t.roll > 1.5 || t.roll < -2.5')).t);
await shot('06b_right_ramp_120_roll_mid');
await lab(() => window.__nvdeLab.setAutopilot({ targetKmh: 0 }));
await page.waitForTimeout(2500);
await shot('06c_right_ramp_120_after');
rollFrames.push((await sample()).t);
log.scenarios.rightRamp120 = rollFrames.map((t) => ({ roll: t.roll, pitch: t.pitch, yaw: t.yaw, airborne: t.airborne, chassisContact: t.chassisContact, angularVelocity: t.angularVelocity, groundedWheels: t.groundedWheels, speedKmh: t.speedKmh }));

} // scenarios 1-6
// 7. Uneven landing: right ramp at 95 km/h lands on one side first.
// Brief airborne phases can fall between two slow (software-rendered) frames,
// so wait on the lab's wheel-based touchdown record instead of the flag.
const touchedDownAfter = (t0, n) =>
  page.waitForFunction(([a, b]) => {
    const td = window.__nvdeLab.touchdown();
    return td.firstTime > a && td.order.length >= b;
  }, [t0, n], { timeout: 60000, polling: 'raf' });
await lab(() => { window.__nvdeLab.teleport('4'); window.__nvdeLab.setCamera('side'); window.__nvdeLab.setAutopilot({ targetKmh: 95 }); });
let t0 = await lab(() => window.__nvdeLab.telemetry().simTime);
await touchedDownAfter(t0 + 1, 1);
log.scenarios.unevenLandingTouch = await sample();
await shot('07_uneven_landing');
await page.waitForTimeout(1200);
log.scenarios.unevenLanding = await sample();

// 8. Drop landing (suspension compression) with collider debug view.
// The deck ends at z = -30 m; wait until the car has dropped off it and is back on the ground.
await lab(() => { window.__nvdeLab.teleport('9'); window.__nvdeLab.setCamera('side'); window.__nvdeLab.setDebug({ colliders: true }); window.__nvdeLab.setAutopilot({ targetKmh: 60 }); });
log.scenarios.dropLanding = await waitTelemetry('t.position.z < -33 && t.position.y < 0.3 && t.groundedWheels >= 2');
await shot('08_drop_landing_colliders');
await page.waitForTimeout(800);
log.scenarios.dropLandingAfter = await sample();
await lab(() => window.__nvdeLab.setDebug({ colliders: false }));

// 9. Barrier collision.
await lab(() => { window.__nvdeLab.teleport('8'); window.__nvdeLab.setCamera('chase'); window.__nvdeLab.resetStats(); window.__nvdeLab.setAutopilot({ targetKmh: 50 }); });
await waitTelemetry('t.position.z < -116 && Math.abs(t.speedKmh) < 3');
await page.waitForTimeout(500);
await shot('09_barrier');
log.scenarios.barrier = { ...(await sample()), peakCollisionN: await lab(() => window.__nvdeLab.stats().peakCollisionN) };

if (!process.env.SKIP_TIMING) {
// 10. Timing: 30 s of scripted driving in the lab at the current quality, plus the render-free benchmark.
for (const quality of ['LOW', 'HIGH']) {
  await open(`zone=rampFull&quality=${quality}&nooverlay`);
  await lab(() => { window.__nvdeLab.resetStats(); window.__nvdeLab.setAutopilot({ targetKmh: 110 }); });
  await page.waitForTimeout(30000);
  log[`labTiming_${quality}`] = await lab(() => window.__nvdeLab.stats());
}
log.benchPhysics = await lab(() => window.__nvdeLab.benchPhysics());
log.benchPhysicsTraffic40 = await lab(() => window.__nvdeLab.benchPhysics({ extraDynamicBodies: 40 }));
} // timing

fs.writeFileSync(path.join(outDir, 'evidence.json'), JSON.stringify(log, null, 2));
await page.close(); // free the CPU before measuring a cold start

// 11. Lab start-up cost and transferred bytes for the physics dependency.
const page2 = await browser.newPage();
const sizes = [];
page2.on('requestfinished', async (r) => {
  const s = await r.sizes().catch(() => null);
  sizes.push({ url: r.url(), bodyBytes: s?.responseBodySize ?? null, headerBytes: s?.responseHeadersSize ?? null });
});
await page2.goto(`${base}?zone=straight&quality=LOW`, { waitUntil: 'load', timeout: 180000 });
await page2.waitForFunction(() => window.__nvdeLab?.ready, null, { timeout: 180000 });
log.labStartup = await page2.evaluate(() => window.__nvdeLab.stats().rapierLoad);
log.physicsRequests = sizes.filter((s) => /rapier|\/src\/physics\//.test(s.url));
await page2.close();

// 12. Default game isolation: the game page must not request Rapier or NVDE modules.
const page3 = await browser.newPage();
const gameReqs = [];
page3.on('request', (r) => gameReqs.push(r.url()));
await page3.goto(base.replace('physics-lab.html', 'index.html'), { waitUntil: 'load', timeout: 180000 });
await page3.waitForTimeout(8000);
log.defaultGame = {
  requests: gameReqs.length,
  physicsRequests: gameReqs.filter((u) => /rapier|\/src\/physics|physics-lab/.test(u)),
};
await page3.screenshot({ path: path.join(outDir, '10_default_game_unchanged.png') });

log.console = consoleLog.filter((l) => !/AudioContext/.test(l)).slice(0, 60);
log.finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outDir, 'evidence.json'), JSON.stringify(log, null, 2));
await browser.close();
console.log(`Evidence written to ${outDir}`);
