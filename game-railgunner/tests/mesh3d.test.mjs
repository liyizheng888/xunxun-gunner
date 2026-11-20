import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMesh, rotateX, rotateY, MESH_KINDS } from '../lib/mesh3d.js';

const LAYERS = ['edges', 'accent', 'faint'];
const total = (m) => LAYERS.reduce((n, k) => n + m[k].length, 0);

test('every monster builds valid layered geometry at any time, hp and distance', () => {
  for (const kind of MESH_KINDS) {
    for (const t of [0, 0.5, 3.2, 40]) for (const lod of [0, 1]) for (const hp of [1, 2, 3]) {
      const mesh = buildMesh(kind, t, 1.3, { hp, maxHp: 3, urgency: t % 1, lod });
      assert.ok(mesh, `${kind} should build`);
      assert.ok(mesh.verts.length >= 6, `${kind} needs vertices`);
      assert.ok(mesh.edges.length >= 9, `${kind} needs a silhouette`);
      for (const v of mesh.verts) {
        assert.ok(v.length === 3 && v.every(Number.isFinite), `${kind} vertex finite`);
        assert.ok(v.every((c) => Math.abs(c) < 1), `${kind} stays in local unit space`);
      }
      for (const layer of LAYERS) for (const [a, b] of mesh[layer]) {
        assert.ok(a >= 0 && b < mesh.verts.length && a !== b, `${kind} ${layer} indices valid`);
      }
      for (const f of mesh.faces) assert.ok(f.length >= 3 && f.every((i) => i >= 0 && i < mesh.verts.length));
      for (const c of mesh.cores) assert.ok(c.i >= 0 && c.i < mesh.verts.length && c.r > 0);
      assert.ok(mesh.cores.length >= 1, `${kind} has a glowing core`);
      assert.ok(Number.isFinite(mesh.yaw) && Number.isFinite(mesh.pitch));
    }
  }
});

test('monsters stay inside a line budget, and far ones are cheaper', () => {
  for (const kind of MESH_KINDS) {
    const full = buildMesh(kind, 1, 0, { lod: 0 });
    const far = buildMesh(kind, 1, 0, { lod: 1 });
    // 14 monsters x ~110 segments, batched into one stroke per layer
    assert.ok(total(full) <= 110, `${kind} has ${total(full)} segments`);
    assert.ok(total(far) < total(full), `${kind} level of detail drops segments`);
  }
});

test('damage shows on the model: bulwark loses plates, strider loses dorsal plates', () => {
  const shield = (hp) => buildMesh('blocker', 1, 0, { hp, maxHp: 2 }).faces.length;
  assert.ok(shield(1) < shield(2));
  const plates = (hp) => buildMesh('armor', 1, 0, { hp, maxHp: 3 }).accent.length;
  assert.ok(plates(1) < plates(2) && plates(2) < plates(3));
});

test('the volatile core throbs faster as it gets closer', () => {
  const far = buildMesh('barrel', 1, 0, { urgency: 0 }).cores[0].pulse;
  const near = buildMesh('barrel', 1, 0, { urgency: 1 }).cores[0].pulse;
  assert.ok(near > far * 2);
});

test('rotation helpers preserve vector length', () => {
  const v = [0.2, -0.4, 0.6];
  for (const fn of [rotateX, rotateY]) {
    const r = fn(v, 0.83);
    const len = (p) => Math.hypot(p[0], p[1], p[2]);
    assert.ok(Math.abs(len(r) - len(v)) < 1e-12);
  }
});
