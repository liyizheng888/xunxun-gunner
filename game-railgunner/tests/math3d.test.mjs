import test from 'node:test';
import assert from 'node:assert/strict';
import { cameraBasis, createView, lookAt, project, wrapAngle, smoothAngle, screenRadius } from '../lib/math3d.js';

const view = createView(480, 352, 72);

test('a point straight ahead projects to the reticle centre', () => {
  const basis = cameraBasis(0, 0);
  const p = project([0, 0, 10], view, basis);
  assert.ok(p);
  assert.ok(Math.abs(p.x - view.cx) < 1e-9);
  assert.ok(Math.abs(p.y - view.cy) < 1e-9);
  assert.ok(Math.abs(p.z - 10) < 1e-9);
});

test('yaw moves the world the other way, pitch moves it down', () => {
  const basis = cameraBasis(0.3, 0);
  const p = project([0, 0, 10], view, basis);
  assert.ok(p.x < view.cx, 'turning right should push a forward point to the left');
  const up = project([0, 0, 10], view, cameraBasis(0, 0.2));
  assert.ok(up.y > view.cy, 'looking up should push a forward point down');
});

test('lean shifts the world laterally; roll rotates the screen plane', () => {
  const basis = cameraBasis(0, 0);
  const a = project([0, 0, 10], view, basis, 0.4);
  assert.ok(a.x < view.cx, 'strafe right = world slides left');
  const b = project([0, 1, 10], view, basis, 0, Math.PI / 2);
  assert.ok(b.x - view.cx > 10, 'a quarter roll moves an up-point to the side');
});

test('points behind the near plane are rejected', () => {
  const basis = cameraBasis(0, 0);
  assert.equal(project([0, 0, -1], view, basis), null);
  assert.equal(project([0, 0, 0.01], view, basis), null);
  assert.ok(project([0, 0, 0.2], view, basis));
});

test('lookAt points the camera at a target, and the target lands on the reticle', () => {
  for (const target of [[0, 0, 10], [3, 1, 8], [-4, -0.5, 12], [0, 2.5, 3]]) {
    const l = lookAt(target);
    const p = project(target, view, cameraBasis(l.yaw, l.pitch), 0, 0);
    assert.ok(p);
    assert.ok(Math.abs(p.x - view.cx) < 1e-6, `x for ${target}`);
    assert.ok(Math.abs(p.y - view.cy) < 1e-6, `y for ${target}`);
  }
});

test('projection stays finite across the full neck range', () => {
  for (let yaw = -1.25; yaw <= 1.25; yaw += 0.25) {
    for (let pitch = -0.95; pitch <= 0.95; pitch += 0.19) {
      for (const roll of [-1, 0, 1]) {
        for (const z of [0.2, 1, 5, 46]) {
          const p = project([1.5, 0.6, z], view, cameraBasis(yaw, pitch), 1.2, roll);
          if (!p) continue;
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.scale));
        }
      }
    }
  }
});

test('angle helpers wrap and smooth on the short path', () => {
  assert.ok(Math.abs(wrapAngle(Math.PI * 3) - Math.PI) < 1e-9);
  const s = smoothAngle(3.0, -3.0, 0.5);
  assert.ok(Math.abs(wrapAngle(s)) > 3.0, 'should cross via the short way, not through 0');
  assert.ok(Math.abs(screenRadius(0.5, 10) - 5) < 1e-9);
});
