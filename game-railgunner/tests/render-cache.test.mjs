// The ruins background is drawn into a script Canvas and shifted for small
// head turns; it must redraw for larger turns, roll and detail changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { draw, ruinStats } from '../lib/render.js';
import { createGame } from '../lib/game-core.js';

function fakeCtx(log) {
  return new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { if (log && k === 'drawImage') log.push(a); }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
}
class FakeCanvas {
  constructor(w, h) { this.width = w; this.height = h; FakeCanvas.made += 1; }
  getContext() { return fakeCtx(null); }
}
FakeCanvas.made = 0;

function scene() {
  const game = createGame({ seed: 3 });
  game.start();
  return game;
}

test('ruins are redrawn only when the shift grows too large', () => {
  const game = scene();
  const blits = [];
  const ctx = fakeCtx(blits);
  const opts = { quality: 0, lowFx: true, Canvas: FakeCanvas };
  const d0 = ruinStats.draws, b0 = ruinStats.blits;
  draw(ctx, game, opts);
  assert.equal(ruinStats.draws - d0, 1, 'first frame draws the cache');
  game.yaw += 0.004; // ~1.4 px
  draw(ctx, game, opts);
  draw(ctx, game, opts);
  assert.equal(ruinStats.draws - d0, 1, 'small turn reuses it');
  assert.equal(ruinStats.blits - b0, 2);
  const last = blits[blits.length - 1];
  assert.ok(last[5] < -24 && last[5] > -24 - 6, 'shifted left when turning right: ' + last[5]);
  game.yaw += 0.1; // ~30 px
  draw(ctx, game, opts);
  assert.equal(ruinStats.draws - d0, 2, 'large turn redraws');
  game.roll += 0.1;
  draw(ctx, game, opts);
  assert.equal(ruinStats.draws - d0, 3, 'roll redraws');
});

test('without a script Canvas, or at high detail, ruins draw live', () => {
  const game = scene();
  const d0 = ruinStats.draws, b0 = ruinStats.blits;
  draw(fakeCtx(null), game, { quality: 0, lowFx: true });
  draw(fakeCtx(null), game, { quality: 2, lowFx: true, Canvas: FakeCanvas });
  assert.equal(ruinStats.draws - d0, 0);
  assert.equal(ruinStats.blits - b0, 0);
});
