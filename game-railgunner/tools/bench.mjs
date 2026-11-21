// Frame-cost benchmark: runs the real game + renderer on a counting canvas
// and reports JS time and canvas calls per frame for the busiest scenes.
//   node tools/bench.mjs [frames]
import { createGame, DEG } from '../lib/game-core.js';
import { draw } from '../lib/render.js';

const FRAMES = Number(process.argv[2] || 600);

function countingCtx() {
  const counts = {};
  const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
  const ctx = {
    counts,
    fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic',
  };
  for (const k of ['fillRect', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'arc', 'rect', 'fill', 'stroke', 'fillText', 'drawImage', 'save', 'restore', 'setLineDash']) {
    ctx[k] = () => bump(k);
  }
  ctx.measureText = (t) => { bump('measureText'); return { width: String(t).length * 6 }; };
  return ctx;
}

function busyGame() {
  const g = createGame({ seed: 7 });
  g.start();
  g.timeAlive = 9 * 30;
  g.spawnIn = 1e9;
  const kinds = ['drone', 'barrel', 'blocker', 'armor'];
  for (let i = 0; i < 16; i += 1) {
    const o = g.spawn({ kind: kinds[i % 4], a: (-28 + i * 3.7) * DEG, d: 4 + i * 1.6 });
    o.bornAt = -10;
  }
  return g;
}

function run(label, setup, opts) {
  const g = setup();
  const ctx = countingCtx();
  // warm up
  for (let i = 0; i < 60; i += 1) { g.update(1 / 30, { look: { yaw: Math.sin(i / 20) * 0.3, pitch: 0, roll: 0 } }); draw(ctx, g, opts); }
  for (const k of Object.keys(ctx.counts)) delete ctx.counts[k];
  const times = [];
  let updateMs = 0;
  for (let i = 0; i < FRAMES; i += 1) {
    const look = { yaw: Math.sin(i / 20) * 0.3, pitch: 0, roll: 0 };
    const t0 = performance.now();
    g.update(1 / 30, { look });
    const t1 = performance.now();
    draw(ctx, g, opts);
    times.push(performance.now() - t0);
    updateMs += t1 - t0;
    // keep the scene busy
    const alive = g.objects.filter((o) => o.alive).length;
    if (alive < 16) { const o = g.spawn({ kind: 'drone', a: (Math.random() - 0.5) * 50 * DEG, d: 20 }); o.bornAt = -10; }
    if (g.phase !== 'playing') { g.hearts = 5; g.phase = 'playing'; }
    if (g.pendingChoices > 0 && !g.choosing && label === 'level-up') { g.choosing = true; g.choice = { options: ['rapid', 'chain', 'vital'], index: 1, hover: 1, anchor: { yaw: 0, pitch: 0 } }; }
    if (label !== 'level-up' && g.choosing) { g.chooseSkill(0); }
  }
  times.sort((a, b) => a - b);
  const per = (k) => ((ctx.counts[k] || 0) / FRAMES).toFixed(0);
  const calls = Object.values(ctx.counts).reduce((a, b) => a + b, 0) / FRAMES;
  console.log(`${label.padEnd(14)} median ${times[FRAMES >> 1].toFixed(3)}ms  p95 ${times[Math.floor(FRAMES * 0.95)].toFixed(3)}ms  update ${(updateMs / FRAMES).toFixed(3)}ms  ` +
    `calls/frame ${calls.toFixed(0)} (stroke ${per('stroke')}, fill ${per('fill')}, fillRect ${per('fillRect')}, text ${per('fillText')}, lineTo ${per('lineTo')})`);
}

run('play lowFx', busyGame, { lowFx: true });
run('play q1', busyGame, { lowFx: true, quality: 1 });
run('play q0', busyGame, { lowFx: true, quality: 0 });
run('play+skills', () => { const g = busyGame(); g.skills = { rapid: 4, heavy: 1, splash: 3, chain: 3, slow: 3 }; return g; }, { lowFx: true });
run('level-up', () => { const g = busyGame(); g.update(1 / 30, {}); g.pendingChoices = 1; g.choosing = true; g.choice = { options: ['rapid', 'chain', 'vital'], index: 1, hover: 1, anchor: { yaw: 0, pitch: 0 } }; return g; }, { lowFx: true });
run('play fullFx', busyGame, { lowFx: false });


// home screen (not forced into a run)
{
  const g = createGame({ seed: 1 });
  const ctx = countingCtx();
  const items = ['start', 'board', 'account', 'medals', 'sens'].map((id) => ({ id, label: id, sub: '' }));
  const opts = { lowFx: true, medalCount: { unlocked: 3, total: 12 }, menu: { items, index: 0, hover: 0, anchor: { yaw: 0, pitch: 0 } }, boardPreview: { entries: [{ rank: 1, name: 'A', score: 1 }] } };
  for (let i = 0; i < 60; i += 1) { g.update(1 / 30, {}); draw(ctx, g, opts); }
  for (const k of Object.keys(ctx.counts)) delete ctx.counts[k];
  const times = [];
  for (let i = 0; i < FRAMES; i += 1) { const t0 = performance.now(); g.update(1 / 30, { look: { yaw: Math.sin(i / 30) * 0.2, pitch: 0, roll: 0 } }); draw(ctx, g, opts); times.push(performance.now() - t0); }
  times.sort((a, b) => a - b);
  const calls = Object.values(ctx.counts).reduce((a, b) => a + b, 0) / FRAMES;
  console.log(`${'home'.padEnd(14)} median ${times[FRAMES >> 1].toFixed(3)}ms  p95 ${times[Math.floor(FRAMES * 0.95)].toFixed(3)}ms  calls/frame ${calls.toFixed(0)}`);
}
