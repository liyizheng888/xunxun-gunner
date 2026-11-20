import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidQuaternion,
  multiplyQuaternions,
  quaternionFromAxisAngle,
  relativePose,
  rotateVectorByQuaternion,
} from '../lib/pose.js';

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const Y = quaternionFromAxisAngle([0, 1, 0], 0); // identity
const mount = quaternionFromAxisAngle([1, 0, 0], rad(90)); // glasses lying on a desk

function pose(yawDeg, pitchDeg, rollDeg, initialTilt = { yaw: 0, pitch: 0, roll: 0 }) {
  const q = multiplyQuaternions(
    quaternionFromAxisAngle([0, 0, 1], -rad(yawDeg)),
    multiplyQuaternions(
      mount,
      multiplyQuaternions(
        quaternionFromAxisAngle([1, 0, 0], rad(pitchDeg)),
        quaternionFromAxisAngle([0, 0, 1], rad(rollDeg)),
      ),
    ),
  );
  const b = multiplyQuaternions(
    quaternionFromAxisAngle([0, 0, 1], -rad(initialTilt.yaw)),
    multiplyQuaternions(
      mount,
      multiplyQuaternions(
        quaternionFromAxisAngle([1, 0, 0], rad(initialTilt.pitch)),
        quaternionFromAxisAngle([0, 0, 1], rad(initialTilt.roll)),
      ),
    ),
  );
  return { q, b };
}

test('quaternion helpers are sane', () => {
  assert.equal(isValidQuaternion([0, 0, 0, 1]), true);
  assert.equal(isValidQuaternion([0, 0, 0, 0]), false);
  assert.equal(isValidQuaternion(null), false);
  const v = rotateVectorByQuaternion([0, 0, -1], quaternionFromAxisAngle([0, 1, 0], -Math.PI / 2));
  assert.ok(Math.abs(v[0] - 1) < 1e-9, '90deg yaw turns forward to +x');
  assert.ok(Math.abs(v[2]) < 1e-9);
  assert.equal(multiplyQuaternions([0, 0, 0, 1], [0, 0, 0, 1]).join(','), '0,0,0,1');
});

test('relative pose recovers yaw and pitch from a neutral calibration', () => {
  const base = pose(0, 0, 0).q;
  const right = relativePose(base, pose(30, 0, 0).q);
  assert.ok(Math.abs(deg(right.yaw) - 30) < 1e-6, `yaw=${deg(right.yaw)}`);
  const up = relativePose(base, pose(0, 15, 0).q);
  assert.ok(Math.abs(deg(up.pitch) - 15) < 1e-6, `pitch=${deg(up.pitch)}`);
});

test('a tilted calibration does not leak horizontal turns into pitch', () => {
  const tilt = { yaw: 0, pitch: 15, roll: 12 };
  const base = pose(0, 15, 12).q;
  const turned = relativePose(base, pose(40, 15, 12).q);
  assert.ok(Math.abs(deg(turned.yaw) - 40) < 1e-6);
  assert.ok(Math.abs(deg(turned.pitch)) < 1e-6, 'yaw must not become nod');
  assert.ok(Math.abs(deg(turned.roll)) < 1e-6);
});

test('roll is reported around the forward axis', () => {
  const base = pose(0, 0, 0).q;
  const tilted = relativePose(base, pose(0, 0, 25).q);
  assert.ok(Math.abs(deg(tilted.roll) - 25) < 1e-6, `roll=${deg(tilted.roll)}`);
});

test('looking straight up keeps the last valid heading instead of producing NaN', () => {
  const base = pose(0, 0, 0).q;
  const straightUp = quaternionFromAxisAngle([0, 0, 1], Math.PI / 2);
  const r = relativePose(base, straightUp, 0.42);
  assert.equal(r.yaw, 0.42);
  assert.ok(Number.isFinite(r.pitch));
  assert.ok(Number.isFinite(r.roll));
});
