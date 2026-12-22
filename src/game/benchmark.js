/**
 * PH.1H reproducible benchmark mode (development only).
 *
 *   /?physics=nvde&benchmark=1        NVDE Experimental
 *   /?physics=legacy&benchmark=1      Legacy, same driving profile
 *   optional: &seed=1337 &benchDuration=70 &governor=1 &quality=LOW
 *
 * The page's Math.random is seeded before any module runs (src/boot/
 * bootGuard.js), the race starts by itself and a scripted driver presses the
 * game's own keys (the same input path a player uses) through a fixed
 * profile on simulated time: normal driving, high speed with nitro, a
 * steering slalom, hard braking, then the next ramp. Measured:
 *
 *   rendered    intervals between requestAnimationFrame callbacks (FPS,
 *               frame-time percentiles): depends on the GPU and display.
 *   frameWork   main-thread CPU time of each frame callback (simulation +
 *               scene update + render submission).
 *   simulation  CPU time of every fixed 1/60 s simulation step, measured
 *               the same way in both modes (Legacy stepSimulation or the
 *               NVDE step incl. Rapier): independent of the GPU.
 *
 * A benchmark run never submits or saves a score: it ends by returning to
 * the menu, never through the race-finish path, and the caller disables
 * best-score writes while it is active. The graphics quality is locked
 * unless &governor=1, and any change is reported.
 */
import { createRecorder, frameSummary, summarize, isSoftwareRenderer } from './perfStats.js';

export const BENCHMARK_VERSION = 'ph1h-bench-1';
export const DEFAULT_DURATION_SEC = 70;

/** Driving profile on simulated seconds since the race started. */
export const PROFILE = Object.freeze([
  { name: 'normal-driving', from: 0, to: 0.17, input: 'throttle' },
  { name: 'high-speed-nitro', from: 0.17, to: 0.34, input: 'nitro' },
  { name: 'steering-slalom', from: 0.34, to: 0.51, input: 'slalom' },
  { name: 'braking', from: 0.51, to: 0.6, input: 'brake' },
  { name: 'ramp-approach', from: 0.6, to: 1.0, input: 'ramp' },
]);

export function phaseAt(t, duration) {
  const f = duration > 0 ? t / duration : 1;
  for (const p of PROFILE) if (f >= p.from && f < p.to) return p;
  return null;
}

/** Parse benchmark options from a query string. Returns null when not a benchmark. */
export function parseBenchmarkOptions(search = '') {
  let p;
  try {
    p = new URLSearchParams(search);
  } catch {
    return null;
  }
  if (p.get('benchmark') !== '1') return null;
  const seed = /^\d{1,9}$/.test(p.get('seed') || '') ? Number(p.get('seed')) : 1337;
  const d = Number(p.get('benchDuration'));
  const durationSec = Number.isFinite(d) && d >= 10 && d <= 600 ? d : DEFAULT_DURATION_SEC;
  return { seed, durationSec, governor: p.get('governor') === '1' };
}

/**
 * Key presses for one simulation step of the profile. Pure: the same
 * inputs produce the same presses (tests rely on it).
 * state: { speedKmh, laneX, rampLaneX (or null) }
 */
export function profileKeys(phase, tSec, state) {
  const k = { accel: false, brake: false, left: false, right: false, nitro: false };
  if (!phase) return k;
  const steerTo = (target) => {
    const err = target - (state.laneX || 0);
    if (err > 0.5) k.right = true;
    else if (err < -0.5) k.left = true;
  };
  switch (phase.input) {
    case 'throttle':
      k.accel = true;
      steerTo(0);
      break;
    case 'nitro':
      k.accel = true;
      k.nitro = true;
      steerTo(0);
      break;
    case 'slalom': {
      // Lane-change style slalom at about 180 km/h: a 0.35 s steering pulse
      // every 1.2 s, alternating sides, then back towards the centre.
      const v = state.speedKmh || 0;
      k.accel = v < 180;
      const cyc = tSec % 2.4;
      // Brake down to the slalom speed only between steering pulses.
      k.brake = v > 200 && cyc >= 0.35 && (cyc < 1.2 || cyc >= 1.55);
      if (cyc < 0.35) k.left = true;
      else if (cyc >= 1.2 && cyc < 1.55) k.right = true;
      else steerTo(0);
      break;
    }
    case 'brake':
      k.brake = true;
      steerTo(0);
      break;
    case 'ramp':
      k.accel = true;
      if (state.rampLaneX != null) steerTo(state.rampLaneX);
      else steerTo(0);
      break;
    default:
      break;
  }
  return k;
}

const KEYMAP = { accel: 'ArrowUp', brake: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', nitro: 'Space' };

/**
 * host: {
 *   mode, rulesetId, keys,            // the game's live key map
 *   startRace(), stopRun(reason),    // start a solo race; leave it without saving
 *   phase(), simTimeSec(), clockState(),
 *   driveState() -> { speedKmh, laneX, rampLaneX },
 *   quality() -> preset id, governorState(),
 *   extra() -> mode-specific counters (NVDE: rebases, colliders, bodies...),
 *   environment() -> capabilityFacts, heapMB()
 * }
 */
export function createBenchmark(host, opts, doc = globalThis.document) {
  const frames = createRecorder();
  const work = createRecorder();
  const steps = createRecorder();
  const phaseStats = new Map();
  const qualityLog = [];
  const extremes = { maxColliders: 0, maxBodies: 0, maxActiveBodies: 0, maxTraffic: 0 };
  const heap = { start: null, end: null, max: 0 };
  let state = 'waiting'; // waiting -> running -> done
  let raceT0 = null;
  let lastQuality = null;
  let result = null;
  let endedEarly = null;
  let startedAtMs = 0;
  let lastPhase = null;
  const crashes = [];

  function setKeys(k) {
    for (const [name, code] of Object.entries(KEYMAP)) host.keys[code] = !!k[name];
  }

  function phaseBucket(name) {
    let b = phaseStats.get(name);
    if (!b) {
      b = { frames: createRecorder(512), steps: createRecorder(1024), startSimSec: null, endSimSec: null };
      phaseStats.set(name, b);
    }
    return b;
  }

  function begin() {
    state = 'starting';
    startedAtMs = performance.now();
    heap.start = host.heapMB();
    lastQuality = host.quality();
    host.startRace();
  }

  /** Called by the game before each fixed simulation step. */
  function beforeStep() {
    if (state !== 'running' && state !== 'starting') return;
    if (host.phase() !== 'racing') return;
    if (state === 'starting') {
      state = 'running';
      raceT0 = host.simTimeSec();
    }
    const t = host.simTimeSec() - raceT0;
    if (t >= opts.durationSec) {
      finish(null);
      return;
    }
    const ph = phaseAt(t, opts.durationSec);
    if (ph && ph !== lastPhase) {
      phaseBucket(ph.name).startSimSec = +t.toFixed(3);
      if (lastPhase) phaseBucket(lastPhase.name).endSimSec = +t.toFixed(3);
      lastPhase = ph;
    }
    setKeys(profileKeys(ph, t, host.driveState()));
  }

  /** Called after each fixed step with its CPU cost in ms. */
  function afterStep(ms) {
    if (state !== 'running') return;
    steps.add(ms);
    if (lastPhase) phaseBucket(lastPhase.name).steps.add(ms);
  }

  /** Called once per rendered frame: interval since the previous frame and main-thread work. */
  function onFrame(intervalMs, workMs) {
    if (state === 'waiting') return;
    if (state === 'starting') {
      // A crash or menu during start-up: nothing to measure yet.
      return;
    }
    if (state !== 'running') return;
    if (host.phase() === 'gameover' || host.phase() === 'lobby') {
      finish(`run ended by the game (${host.phase()})`);
      return;
    }
    frames.add(intervalMs);
    work.add(workMs);
    if (lastPhase) phaseBucket(lastPhase.name).frames.add(intervalMs);
    const q = host.quality();
    if (q !== lastQuality) {
      qualityLog.push({ simSec: +(host.simTimeSec() - raceT0).toFixed(2), from: lastQuality, to: q });
      lastQuality = q;
    }
    const x = host.extra?.();
    if (x) {
      if (x.colliders > extremes.maxColliders) extremes.maxColliders = x.colliders;
      if (x.bodies > extremes.maxBodies) extremes.maxBodies = x.bodies;
      if (x.activeBodies > extremes.maxActiveBodies) extremes.maxActiveBodies = x.activeBodies;
      if (x.trafficBodiesActive > extremes.maxTraffic) extremes.maxTraffic = x.trafficBodiesActive;
    }
    const h = host.heapMB();
    if (h != null && h > heap.max) heap.max = h;
  }

  function finish(reason) {
    if (state === 'done') return;
    if (lastPhase) phaseBucket(lastPhase.name).endSimSec = +(host.simTimeSec() - (raceT0 ?? 0)).toFixed(3);
    state = 'done';
    endedEarly = reason;
    setKeys({});
    heap.end = host.heapMB();
    result = buildResult();
    host.stopRun(reason);
    if (doc) showResults(doc, result);
    globalThis.__NHRX_BENCH__ = { state, result };
    try {
      console.info('[NHRX benchmark]', JSON.stringify(result));
    } catch {
      /* ignore */
    }
  }

  function buildResult() {
    const env = host.environment();
    const clock = host.clockState();
    const sim = steps.summary();
    const fr = frameSummary({ summary: () => frames.summary() });
    const soft = env?.softwareRenderer ?? isSoftwareRenderer(env?.gl?.renderer);
    const phases = [];
    for (const p of PROFILE) {
      const b = phaseStats.get(p.name);
      if (!b) continue;
      const f = b.frames.summary();
      const s = b.steps.summary();
      phases.push({ name: p.name, startSimSec: b.startSimSec, endSimSec: b.endSimSec, frames: f.n, avgFps: f.mean > 0 ? +(1000 / f.mean).toFixed(1) : 0, frameP95Ms: +f.p95.toFixed(2), simStepP95Ms: +s.p95.toFixed(4) });
    }
    const round = (o, d = 3) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? +v.toFixed(d) : v]));
    return {
      kind: 'nhrx-benchmark',
      version: BENCHMARK_VERSION,
      createdAt: new Date().toISOString(),
      mode: host.mode,
      rulesetId: host.rulesetId,
      conditions: {
        seed: opts.seed,
        durationSimSec: opts.durationSec,
        simulatedSec: raceT0 != null ? +(host.simTimeSec() - raceT0).toFixed(2) : 0,
        wallSec: +((performance.now() - startedAtMs) / 1000).toFixed(1),
        qualityAtStart: qualityLog.length ? qualityLog[0].from : lastQuality,
        qualityAtEnd: lastQuality,
        governor: opts.governor ? 'auto (allowed to change quality)' : 'locked for the benchmark',
        profile: PROFILE.map((p) => p.name),
        ...host.conditions?.(),
      },
      environment: env,
      measurementValidity: soft
        ? 'SOFTWARE RENDERER: rendered-frame numbers do not represent real hardware. Simulation-step CPU numbers are still meaningful only for this machine.'
        : 'hardware renderer reported',
      rendered: { ...round(fr, 2), note: 'intervals between requestAnimationFrame callbacks' },
      frameWork: { ...round(work.summary(), 3), note: 'main-thread CPU time inside the frame callback (simulation + scene + render submission)' },
      simulation: {
        ...round(sim, 4),
        stepsMeasured: sim.n,
        droppedSec: clock?.droppedSec ?? null,
        droppedSteps: clock ? Math.round((clock.droppedSec || 0) * (clock.stepHz || 60)) : null,
        simulatedPerWallSecond: raceT0 != null && startedAtMs ? +((host.simTimeSec() - raceT0) / Math.max(0.001, (performance.now() - startedAtMs) / 1000)).toFixed(3) : null,
        note: 'CPU time of each fixed 1/60 s simulation step (all steps of the run, not a window)',
      },
      phases,
      qualityChanges: qualityLog,
      governorState: host.governorState?.() ?? null,
      extremes,
      modeCounters: host.extra?.() ?? null,
      heapMB: { start: heap.start, end: heap.end, max: heap.max || null },
      endedEarly,
      crashes: { count: crashes.length, list: crashes, note: host.mode === 'legacy' ? 'Legacy crashes would end a normal run; the benchmark counts them and continues' : 'NVDE collisions are physical and never end a run' },
      competitive: { leaderboardSubmitted: false, scoreSaved: false, note: 'benchmark runs are never eligible and never saved' },
    };
  }

  function showResults(d, r) {
    const el = d.createElement('div');
    el.id = 'benchmarkResults';
    el.setAttribute('role', 'dialog');
    el.style.cssText = 'position:fixed;inset:auto 10px 10px 10px;max-width:560px;margin:0 auto;z-index:100001;background:#0f172a;color:#e2e8f0;border:1px solid #38bdf8;border-radius:10px;padding:14px;font:13px/1.45 system-ui,sans-serif;max-height:70vh;overflow:auto';
    const f = (n, dd = 1) => (Number.isFinite(n) ? n.toFixed(dd) : '—');
    const lines = [
      `Benchmark · ${r.mode} · seed ${r.conditions.seed} · ${r.conditions.simulatedSec} s simulated`,
      r.endedEarly ? `Ended early: ${r.endedEarly}` : 'Completed the full profile',
      `Rendered: avg ${f(r.rendered.avgFps)} FPS · frame p50 ${f(r.rendered.p50, 1)} ms · p95 ${f(r.rendered.p95, 1)} ms · p99 ${f(r.rendered.p99, 1)} ms`,
      `Simulation step (CPU): p50 ${f(r.simulation.p50, 3)} ms · p95 ${f(r.simulation.p95, 3)} ms · p99 ${f(r.simulation.p99, 3)} ms · max ${f(r.simulation.max, 3)} ms`,
      `Slow motion lost: ${r.conditions.slowMotionLostSec ?? 0} s · dropped simulation: ${r.simulation.droppedSteps ?? '—'} steps · quality ${r.conditions.qualityAtStart} → ${r.conditions.qualityAtEnd} (${r.qualityChanges.length} changes)`,
      r.measurementValidity,
      'No score was saved or submitted.',
    ];
    for (const t of lines) {
      const p = d.createElement('p');
      p.style.margin = '0 0 6px';
      p.textContent = t;
      el.appendChild(p);
    }
    const json = JSON.stringify(r, null, 2);
    const row = d.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px';
    const mk = (label, fn) => {
      const b = d.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'min-height:40px;padding:6px 12px;border-radius:7px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font:600 13px system-ui;cursor:pointer';
      b.addEventListener('click', fn);
      row.appendChild(b);
      return b;
    };
    mk('Download JSON', () => downloadJson(d, json, `nhrx-benchmark-${r.mode}-${r.createdAt.replace(/[:.]/g, '-')}.json`));
    const copy = mk('Copy JSON', async () => {
      try {
        await navigator.clipboard.writeText(json);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Copy blocked: use Download';
      }
    });
    mk('Run again', () => globalThis.location.reload());
    mk('Close', () => el.remove());
    el.appendChild(row);
    d.body.appendChild(el);
  }

  /** Legacy benchmark: a crash the game would end the run on (counted, run continues). */
  function noteCrash(label) {
    if (state === 'running' && crashes.length < 100) crashes.push({ simSec: +(host.simTimeSec() - raceT0).toFixed(2), what: String(label).slice(0, 40) });
  }

  return {
    noteCrash,
    get state() {
      return state;
    },
    get result() {
      return result;
    },
    begin,
    beforeStep,
    afterStep,
    onFrame,
    finish,
  };
}

/** Save JSON through a Blob link (works in browsers that allow downloads). */
export function downloadJson(d, json, name) {
  const blob = new Blob([json], { type: 'application/json' });
  const a = d.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  d.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 0);
}

export { summarize };
