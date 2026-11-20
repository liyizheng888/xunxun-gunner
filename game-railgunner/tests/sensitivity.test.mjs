import test from 'node:test';
import assert from 'node:assert/strict';
import { createSensitivity, DEFAULT_SENS, SENS_MIN, SENS_MAX, SENSITIVITY_STEPS } from '../lib/sensitivity.js';

const DEG = Math.PI / 180;
const DT = 1 / 30;

/** Hold a raw head pose for `sec` seconds. */
function hold(cal, yaw, pitch, sec) {
  for (let t = 0; t < sec; t += DT) cal.update({ pose: { yaw, pitch }, dt: DT });
}

/** Move the pointer onto an aim target (pointer = raw × base gain). */
function aim(cal, sec = 0.6) {
  const s = cal.step();
  const g = cal.state.baseGain;
  const pg = 1 + (g - 1) * 0.5;
  const raw = s.axis === 'yaw' ? s.angle / g : s.angle / Math.max(SENS_MIN, Math.min(1.5, pg));
  hold(cal, s.axis === 'yaw' ? raw : 0, s.axis === 'pitch' ? raw : 0, sec);
}

function runWithReach(reachDeg) {
  const cal = createSensitivity();
  hold(cal, -reachDeg * DEG, 0, 1.2);
  hold(cal, reachDeg * DEG, 0, 1.2);
  while (cal.state.active) aim(cal);
  return cal.state.result;
}

test('six short steps: two comfortable-reach holds, then four aim targets', () => {
  assert.equal(SENSITIVITY_STEPS.length, 6);
  assert.deepEqual(SENSITIVITY_STEPS.map((s) => s.kind), ['reach', 'reach', 'aim', 'aim', 'aim', 'aim']);
});

test('a small comfortable reach gives a higher gain, a wide reach stays near 1×', () => {
  const small = runWithReach(20);
  const mid = runWithReach(28);
  const wide = runWithReach(45);
  assert.ok(small.yaw > mid.yaw && mid.yaw > wide.yaw, `${small.yaw} > ${mid.yaw} > ${wide.yaw}`);
  assert.ok(small.yaw >= 1.6, `20° reach -> ${small.yaw}`);
  assert.ok(wide.yaw <= 1.0, `45° reach -> ${wide.yaw}`);
  assert.equal(small.reachLeft, 20);
  assert.equal(small.reachRight, 20);
});

test('with the measured gain, the battlefield edge is within the comfortable reach', () => {
  for (const reach of [18, 22, 28, 35]) {
    const r = runWithReach(reach);
    assert.ok(r.edgeTurn <= reach + 2, `reach ${reach}° -> edge needs ${r.edgeTurn}°`);
  }
});

test('reach only counts once the head is held still on the asked side', () => {
  const cal = createSensitivity();
  hold(cal, 20 * DEG, 0, 2); // wrong side
  assert.equal(cal.state.index, 0);
  for (let i = 0; i < 60; i += 1) cal.update({ pose: { yaw: (-10 - (i % 2) * 6) * DEG, pitch: 0 }, dt: DT }); // jittering
  assert.equal(cal.state.index, 0, 'not still');
  hold(cal, -25 * DEG, 0, 0.5);
  assert.equal(cal.state.index, 0, 'not held long enough');
  hold(cal, -25 * DEG, 0, 0.5);
  assert.equal(cal.state.index, 1);
});

test('no head data never advances the test', () => {
  const cal = createSensitivity();
  for (let i = 0; i < 200; i += 1) cal.update({ dt: DT });
  assert.equal(cal.state.index, 0);
  assert.equal(cal.state.active, true);
});

test('overshooting the aim targets lowers the gain', () => {
  const clean = runWithReach(25);
  const cal = createSensitivity();
  hold(cal, -25 * DEG, 0, 1.2);
  hold(cal, 25 * DEG, 0, 1.2);
  while (cal.state.active) {
    const s = cal.step();
    const g = cal.state.baseGain;
    if (s.axis === 'yaw') hold(cal, (s.angle * 1.6) / g, 0, 0.3); // swing past it first
    aim(cal);
  }
  assert.ok(cal.state.result.yaw < clean.yaw, `${cal.state.result.yaw} < ${clean.yaw}`);
});

test('gains are always clamped, and skipping without data keeps the defaults', () => {
  for (const reach of [9, 80]) {
    const r = runWithReach(reach);
    assert.ok(r.yaw >= SENS_MIN && r.yaw <= SENS_MAX);
    assert.ok(r.pitch >= SENS_MIN && r.pitch <= 1.5);
  }
  const cal = createSensitivity();
  cal.skip();
  assert.equal(cal.state.skipped, true);
  assert.equal(cal.state.result.yaw, DEFAULT_SENS.yaw);
  assert.equal(cal.state.result.pitch, DEFAULT_SENS.pitch);
});

test('skipping after the reach steps still uses the measured reach', () => {
  const cal = createSensitivity();
  hold(cal, -20 * DEG, 0, 1.2);
  hold(cal, 20 * DEG, 0, 1.2);
  cal.skip();
  assert.ok(cal.state.result.yaw > 1.5);
});
