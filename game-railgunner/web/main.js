// Desktop harness for the front-line defence mode: mouse drag or A/D/W/S = head
// yaw/pitch, click / Space = temple tap (start, pulse). Runs the exact
// game-core + renderer used on the glasses. Not a substitute for the device.

import { createGame } from '../lib/game-core.js';
import { draw } from '../lib/render.js';
import { createSensitivity, DEFAULT_SENS } from '../lib/sensitivity.js';

const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');
const game = createGame({ seed: (Date.now() >>> 0) || 7 });

const look = { yaw: 0, pitch: 0, roll: 0 };
const keys = new Set();
let dragging = false;
let lastX = 0;
let lastY = 0;
let lastFrame = performance.now();

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// first tap runs the sensitivity test (mouse/keys stand in for the head)
let sens = null;
let gain = null;
function tap() {
  if (sens) {
    if (sens.state.done) { gain = { yaw: sens.state.result.yaw, pitch: sens.state.result.pitch }; sens = null; look.yaw = 0; look.pitch = 0; game.start(); }
    return;
  }
  if (game.phase === 'ready' && !gain) { sens = createSensitivity(); look.yaw = 0; look.pitch = 0; return; }
  if (game.phase === 'ready') game.start();
  else if (game.phase === 'over') game.restart();
  else game.pulse();
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture?.(e.pointerId);
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  look.yaw = clamp(look.yaw + (e.clientX - lastX) * 0.004, -Math.PI + 0.02, Math.PI - 0.02);
  look.pitch = clamp(look.pitch - (e.clientY - lastY) * 0.003, -0.95, 0.95);
  lastX = e.clientX;
  lastY = e.clientY;
});
const endDrag = () => { dragging = false; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', endDrag);
canvas.addEventListener('click', () => tap());

window.addEventListener('keydown', (e) => {
  keys.add(e.key.toLowerCase());
  if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); tap(); }
  if (e.key.toLowerCase() === 'r') game.restart();
  if (e.key.toLowerCase() === 't' && game.phase !== 'playing') { sens = createSensitivity(); look.yaw = 0; look.pitch = 0; }
  if (e.key.toLowerCase() === 'x' && sens) { sens.skip(); }
  if (e.key.toLowerCase() === 'c') { look.yaw = 0; look.pitch = 0; }
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

function frame(now) {
  const dt = clamp((now - lastFrame) / 1000, 0, 0.1);
  lastFrame = now;
  const turn = 2.2 * dt; // ~125°/s, roughly a brisk head turn
  if (keys.has('a') || keys.has('arrowleft')) look.yaw = clamp(look.yaw - turn, -Math.PI + 0.02, Math.PI - 0.02);
  if (keys.has('d') || keys.has('arrowright')) look.yaw = clamp(look.yaw + turn, -Math.PI + 0.02, Math.PI - 0.02);
  if (keys.has('w') || keys.has('arrowup')) look.pitch = clamp(look.pitch + turn * 0.6, -0.95, 0.95);
  if (keys.has('s') || keys.has('arrowdown')) look.pitch = clamp(look.pitch - turn * 0.6, -0.95, 0.95);
  if (sens) {
    sens.update({ pose: look, dt });
    game.update(dt, {});
    draw(ctx, game, { sensitivity: sens });
  } else {
    const g = gain || DEFAULT_SENS;
    game.update(dt, { look: { yaw: look.yaw * g.yaw, pitch: look.pitch * g.pitch, roll: 0 }, headYaw: look.yaw });
    draw(ctx, game, { status: '电脑模拟 · 非真机', firstRun: !gain, sens: gain, medalCount: { unlocked: 0, total: 12 } });
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
