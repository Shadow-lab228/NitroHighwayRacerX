/**
 * Physics-lab driver input: keyboard and on-screen touch buttons, with
 * smoothed digital steering. Development-only.
 */
export function createLabInput(root) {
  const keys = new Set();
  const touch = { left: false, right: false, gas: false, brake: false };
  const state = { throttle: 0, brake: 0, steer: 0 };
  const listeners = new Map();

  function on(key, fn) {
    listeners.set(key, fn);
  }

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    const fn = listeners.get(e.code) || listeners.get(e.key);
    if (fn) {
      fn(e);
      e.preventDefault();
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  // Touch controls (shown on coarse pointers).
  const pad = document.createElement('div');
  pad.id = 'nvde-touch';
  pad.innerHTML = `
    <div class="nv-touch-left"><button data-k="left">◀</button><button data-k="right">▶</button></div>
    <div class="nv-touch-right"><button data-k="brake">BRAKE</button><button data-k="gas">GAS</button></div>
    <div class="nv-touch-top"><button data-a="reset">RESET</button><button data-a="zone">ZONE</button><button data-a="cam">CAM</button></div>`;
  root.appendChild(pad);
  pad.querySelectorAll('button[data-k]').forEach((b) => {
    const k = b.dataset.k;
    const down = (e) => {
      touch[k] = true;
      b.classList.add('on');
      e.preventDefault();
    };
    const up = (e) => {
      touch[k] = false;
      b.classList.remove('on');
      e.preventDefault();
    };
    b.addEventListener('pointerdown', down);
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
  });
  pad.querySelectorAll('button[data-a]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      listeners.get(`touch:${b.dataset.a}`)?.(e);
      e.preventDefault();
    });
  });
  if (matchMedia('(pointer: coarse)').matches) pad.classList.add('visible');

  function update(dt) {
    const left = keys.has('KeyA') || keys.has('ArrowLeft') || touch.left;
    const right = keys.has('KeyD') || keys.has('ArrowRight') || touch.right;
    const gas = keys.has('KeyW') || keys.has('ArrowUp') || touch.gas;
    const brake = keys.has('KeyS') || keys.has('ArrowDown') || keys.has('Space') || touch.brake;
    const targetSteer = (right ? 1 : 0) - (left ? 1 : 0);
    // Digital steering is ramped so a key press is not an instant full lock.
    const rate = targetSteer === 0 ? 6 : 3.2;
    const d = targetSteer - state.steer;
    state.steer += Math.sign(d) * Math.min(Math.abs(d), rate * dt);
    state.throttle = gas ? 1 : 0;
    state.brake = brake ? 1 : 0;
    return state;
  }

  return { update, on, state };
}
