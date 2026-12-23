/**
 * NVDE diagnostics overlay and downloadable JSON report (PH.1, extended in PH.1H).
 *
 * Shows measured values only. The report contains technical measurements
 * and non-personal environment facts (user agent, screen size, renderer
 * strings); no player name, no identifiers, no saved settings.
 */
function fmt(n, d = 2) {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}

const RAD2DEG = 180 / Math.PI;
/** Whole numbers above 10 FPS, one decimal below (slow devices read as 0 otherwise). */
const fmtFps = (n) => fmt(n, Number.isFinite(n) && n < 10 ? 1 : 0);

/**
 * Warnings derived from measurements (PH.1H). Thresholds follow the
 * commission's budgets: 16.67 ms frames on desktop, 1-2 ms physics steps.
 */
export function deriveWarnings(d, extra = {}) {
  const w = [];
  if (!d) return w;
  if (extra.softwareRenderer) w.push('software renderer: FPS not representative');
  if ((extra.droppedSteps || 0) > 0) w.push(`${extra.droppedSteps} simulation steps dropped (frames slower than 5 steps)`);
  if ((extra.slowMotionLostSec || 0) > 0.5) w.push(`${extra.slowMotionLostSec.toFixed(1)} s of slow motion (frames over 50 ms)`);
  if (d.timing?.step?.p99 > 2) w.push(`physics step p99 ${d.timing.step.p99.toFixed(2)} ms > 2 ms budget`);
  if (d.frame?.n > 60 && d.frame.p95 > 33.4) w.push(`frame p95 ${d.frame.p95.toFixed(1)} ms (< 30 FPS)`);
  if ((d.nanRecoveries || 0) > 0) w.push(`${d.nanRecoveries} invalid-state recoveries`);
  if ((extra.qualityChanges || 0) > 0) w.push(`graphics quality changed ${extra.qualityChanges}× by the governor`);
  return w;
}

export function createNvdeDiagnostics(root = document.body) {
  const el = document.createElement('div');
  el.id = 'nvdeDiagnostics';
  el.setAttribute('aria-live', 'off');
  el.style.cssText = [
    'position:fixed', 'left:10px', 'top:10px', 'z-index:1000', 'max-width:330px', 'max-height:calc(100vh - 70px)', 'overflow:auto',
    'font:11px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace', 'color:#e2e8f0',
    'background:rgba(2,6,23,0.78)', 'border:1px solid rgba(56,189,248,0.45)', 'border-radius:8px',
    'padding:8px 10px', 'pointer-events:auto', 'display:none', 'white-space:pre',
  ].join(';');
  const body = document.createElement('div');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Download JSON report';
  btn.style.cssText = 'margin-top:6px;font:11px system-ui;padding:3px 8px;border-radius:5px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;cursor:pointer';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy JSON';
  copyBtn.style.cssText = btn.style.cssText + ';margin-left:6px';
  copyBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!reportFn) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(reportFn(), null, 2));
      copyBtn.textContent = 'Copied';
    } catch {
      copyBtn.textContent = 'Copy blocked';
    }
    setTimeout(() => (copyBtn.textContent = 'Copy JSON'), 2000);
  });
  el.append(body, btn, copyBtn);
  root.appendChild(el);

  let visible = false;
  let lastText = 0;
  let reportFn = null;

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!reportFn) return;
    const json = JSON.stringify(reportFn(), null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `nvde-ph1h-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 0);
  });

  function setVisible(v) {
    visible = !!v;
    el.style.display = visible ? 'block' : 'none';
  }

  function setReport(fn) {
    reportFn = fn;
  }

  /** d = nvdeGame.diagnostics(), extra = { fps, droppedSec, warnings[] } */
  function update(nowMs, d, extra = {}) {
    if (!visible || !d || nowMs - lastText < 200) return;
    lastText = nowMs;
    const s = d.state;
    const t = d.telemetry;
    const c = d.counts;
    const st = d.timing.step;
    const fr = d.frame;
    const comp = Array.from(t.suspensionCompression).map((x) => fmt(x, 2)).join(' ');
    const v = t.linearVelocity;
    const w = t.angularVelocity;
    const warn = [...(extra.warnings || []), ...deriveWarnings(d, extra)].filter(Boolean);
    body.textContent = [
      `NVDE ${d.physicsVersion} · ${d.rulesetId}`,
      `FPS now ${fmtFps(extra.fps)} · avg ${fmtFps(fr.avgFps)} (60 s) · run avg ${fmtFps(fr.lifetimeAvgFps)}`,
      `frame ms p50 ${fmt(fr.p50, 1)} p95 ${fmt(fr.p95, 1)} p99 ${fmt(fr.p99, 1)} max ${fmt(fr.max, 1)}`,
      `physics step ms p50 ${fmt(st.p50, 3)} p95 ${fmt(st.p95, 3)} p99 ${fmt(st.p99, 3)} max ${fmt(st.max, 3)}`,
      `streaming ms mean ${fmt(d.timing.streaming.mean, 3)} · dropped ${extra.droppedSteps ?? 0} steps (${fmt(extra.droppedSec, 2)} s)`,
      `quality ${extra.quality ?? '—'} · governor ${extra.governor ?? '—'} · timer ${extra.timerMs ?? '—'} ms · ${extra.renderer ?? 'renderer unknown'}`,
      `load: page ${fmt(extra.pageLoadSec, 1)} s · ${extra.resources ?? '—'} files ${fmt(extra.transferMB, 1)} MB · physics ready ${fmt((d.load.loadMs ?? NaN) / 1000, 2)} s`,
      `speed ${fmt(Math.abs(s.speedKmh), 1)} km/h · ground ${fmt(s.groundSpeedMs * 3.6, 1)} km/h`,
      `distance ${fmt(s.distanceM / 1000, 3)} km (road s ${fmt(s.carS, 1)} m)`,
      `wheels grounded ${t.groundedWheels}/4 · susp ${comp}`,
      `pitch ${fmt(t.pitch * RAD2DEG, 1)}° yaw ${fmt(t.yaw * RAD2DEG, 1)}° roll ${fmt(t.roll * RAD2DEG, 1)}°`,
      `v m/s ${fmt(v.x, 1)} ${fmt(v.y, 1)} ${fmt(v.z, 1)}`,
      `ω rad/s p ${fmt(w.x, 2)} y ${fmt(w.y, 2)} r ${fmt(w.z, 2)}`,
      `air ${t.airborne ? 'YES' : 'no'} ${fmt(t.airTimeSec, 2)} s · longest ${fmt(s.longestAirSec, 2)} s`,
      `colliders ${c.colliders} (road segs ${c.roadSegments}, obstacles ${c.obstacleColliders})`,
      `bodies ${c.bodies} active ${c.activeBodies} · traffic phys ${c.trafficBodiesActive}/${c.trafficPool}`,
      `origin s ${fmt(d.highway.sOrigin, 0)} m · rebases ${d.highway.rebases} · surface ${d.highway.roadSurface}`,
      `heap ${fmt(d.heapMB, 1)} MB · wasm ${fmt(d.wasmMB, 1)} MB · Rapier init ${fmt(d.load.rapierTotalMs, 0)} ms`,
      `recoveries ${s.recoveries} (auto ${s.autoRecoveries}) · NaN ${d.nanRecoveries}`,
      d.controls?.cruiseAssist ? 'assist: cruise throttle (no pedal pressed)' : 'assist: none',
      ...dynamicsLines(d.dynamics),
      warn.length ? `⚠ ${warn.join(' · ')}` : 'warnings: none',
    ].join('\n');
  }

  return { el, update, setVisible, setReport, get visible() { return visible; } };
}

/** PH.2 handling, steering, tyre and per-wheel suspension lines. */
export function dynamicsLines(dy) {
  if (!dy) return [];
  const h = dy.handling || {};
  const st = dy.steering || {};
  const k = (n) => (Math.abs(n) >= 1000 ? `${fmt(n / 1000, 1)}k` : `${Math.round(n)}`);
  const lines = [
    `profile ${String(h.profile || '—').toUpperCase()} · steering ${st.mode} · wheels ${h.wheelModel}`,
    `throttle req ${fmt(dy.throttleRequest, 2)} · brake ${fmt(dy.brakeRequest, 2)} · long accel ${fmt(dy.longitudinalAccelG, 2)} g · limiter ${fmt(dy.limiter, 2)} · traction ${k(dy.availableTractionN ?? 0)} N`,
    `steer in ${fmt(st.input, 2)} → req ${st.request == null ? '—' : fmt(st.request, 2)} → wheel ${fmt(st.wheelAngleDeg, 2)}° (lock ${fmt(st.lockDeg, 2)}°${st.assistCapped ? ', assist cap' : ''})`,
  ];
  for (const w of dy.wheels || []) {
    lines.push(`${w.id} ${w.contact.padEnd(5)} ${fmt(w.travelFromStaticMm, 0)} mm · spr ${k(w.springN)} dmp ${k(w.damperN)} bump ${k(w.bumpStopN)} arb ${k(w.antiRollN)} · load ${k(w.loadN)} · μ use ${fmt(w.frictionUse, 2)} · slip ${fmt(w.slipAngleDeg, 1)}°`);
  }
  return lines;
}

/** Non-personal environment facts for the JSON report. */
export function environmentFacts(renderer) {
  let gpu = null;
  try {
    const gl = renderer?.getContext?.();
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? { vendor: gl.getParameter(ext.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) } : null;
  } catch {
    gpu = null;
  }
  return {
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    deviceMemoryGB: navigator.deviceMemory ?? null,
    screen: { w: screen.width, h: screen.height, dpr: window.devicePixelRatio },
    viewport: { w: window.innerWidth, h: window.innerHeight },
    gpu,
  };
}
