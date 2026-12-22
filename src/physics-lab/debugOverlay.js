/**
 * NVDE development overlay (physics lab only; never loaded by the game).
 * Shows frame/physics timing, body counts, chassis motion and every wheel's
 * contact, compression, load and surface. Refreshes at ~10 Hz so the DOM
 * work does not distort the timings it reports.
 */
import { unsupportedTelemetryFields } from '../physics/telemetry.js';

const DEG = 180 / Math.PI;

function fmt(v, d = 2) {
  return Number.isFinite(v) ? v.toFixed(d) : '—';
}

function vec(v, d = 2) {
  return `${fmt(v.x, d)}, ${fmt(v.y, d)}, ${fmt(v.z, d)}`;
}

export function createDebugOverlay(root) {
  const el = document.createElement('div');
  el.id = 'nvde-overlay';
  el.innerHTML = `
    <div class="nv-title">NVDE · PH.0 physics lab <span class="nv-dev">DEV ONLY</span></div>
    <div class="nv-grid" id="nv-perf"></div>
    <div class="nv-sep"></div>
    <div class="nv-grid" id="nv-motion"></div>
    <div class="nv-sep"></div>
    <div id="nv-wheels"></div>
    <div class="nv-sep"></div>
    <div class="nv-small" id="nv-landing"></div>
    <div class="nv-small" id="nv-unsupported"></div>
  `;
  root.appendChild(el);
  const perf = el.querySelector('#nv-perf');
  const motion = el.querySelector('#nv-motion');
  const wheels = el.querySelector('#nv-wheels');
  const landing = el.querySelector('#nv-landing');
  el.querySelector('#nv-unsupported').textContent = `Not simulated in PH.0: ${unsupportedTelemetryFields().join(', ')}`;

  let lastUpdate = 0;
  let visible = true;

  function row(label, value) {
    return `<span>${label}</span><b>${value}</b>`;
  }

  function update(now, s) {
    if (!visible || now - lastUpdate < 100) return;
    lastUpdate = now;
    const t = s.telemetry;
    perf.innerHTML = [
      row('FPS', fmt(s.fps, 0)),
      row('Frame ms', `${fmt(s.frameMs, 1)} (p95 ${fmt(s.frameP95, 1)})`),
      row('Physics step ms', `${fmt(s.stepMs, 3)} avg · ${fmt(s.stepP95, 3)} p95 · ${fmt(s.stepMax, 2)} max`),
      row('Steps / frame', `${s.stepsLastFrame} (dropped ${fmt(s.droppedSec, 2)} s)`),
      row('Bodies / active / colliders', `${s.counts.bodies} / ${s.counts.activeBodies} / ${s.counts.colliders}`),
      row('JS heap', s.heapMB != null ? `${fmt(s.heapMB, 1)} MB` : 'n/a in this browser'),
      row('Rapier WASM memory', s.wasmMB != null ? `${fmt(s.wasmMB, 1)} MB` : 'n/a'),
      row('Rapier load', s.rapierLoad ? `${fmt(s.rapierLoad.totalMs, 0)} ms (v${s.rapierLoad.version})` : '—'),
      row('Quality', s.quality),
    ].join('');
    motion.innerHTML = [
      row('Speed', `${fmt(t.speedKmh, 1)} km/h (${fmt(t.speedMs, 2)} m/s)`),
      row('Lin vel m/s', vec(t.linearVelocity)),
      row('Ang vel rad/s (pitch,yaw,roll)', vec(t.angularVelocity)),
      row('Pitch / yaw / roll °', `${fmt(t.pitch * DEG, 1)} / ${fmt(t.yaw * DEG, 1)} / ${fmt(t.roll * DEG, 1)}`),
      row('Grounded wheels', `${t.groundedWheels}${t.airborne ? ` · AIRBORNE ${fmt(t.airTimeSec, 2)} s` : ''}`),
      row('Throttle / brake / steer', `${fmt(t.throttle, 2)} / ${fmt(t.brake, 2)} / ${fmt(t.steerAngle * DEG, 1)}°${t.reversing ? ' · REV' : ''}`),
      row('Collision force', `${fmt(t.collisionIntensity / 1000, 1)} kN`),
      row('Zone', s.zoneName),
    ].join('');
    const ids = ['FL', 'FR', 'RL', 'RR'];
    wheels.innerHTML = ids.map((id, i) => {
      const c = t.suspensionCompression[i];
      const contact = t.wheelInContact[i];
      return `<div class="nv-wheel ${contact ? 'on' : 'off'}">
        <span class="nv-wid">${id}</span>
        <span class="nv-bar"><i style="width:${Math.round(c * 100)}%"></i></span>
        <span>${contact ? 'CONTACT' : 'air'}</span>
        <span>${fmt(t.wheelLoadN[i] / 1000, 2)} kN</span>
        <span>slip ${fmt(t.wheelSlipAngle[i] * DEG, 1)}°</span>
        <span>${t.wheelSurface[i] ?? '—'}</span>
      </div>`;
    }).join('');
    const td = s.touchdown;
    landing.textContent = td && td.order.length
      ? `Last touchdown: ${td.order.join(' → ')} over ${fmt(td.spreadSec * 1000, 0)} ms after ${fmt(td.airTimeSec, 2)} s air, peak wheel load ${fmt(td.peakLoadN / 1000, 1)} kN`
      : 'Last touchdown: none yet';
  }

  function setVisible(v) {
    visible = v;
    el.style.display = v ? '' : 'none';
  }

  return {
    update,
    setVisible,
    get visible() {
      return visible;
    },
  };
}
