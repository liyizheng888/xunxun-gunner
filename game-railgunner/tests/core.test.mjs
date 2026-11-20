import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, KINDS, DEG, ARC_MAX, DEFENSE_R, PULSE_R, START_HEARTS, MAX_HEARTS, arcForLevel,
} from '../lib/game-core.js';

const fresh = () => {
  const g = createGame({ seed: 7, levelUps: false });
  g.start();
  g.spawnIn = 1e9; // tests spawn their own enemies
  return g;
};
const tick = (g, n, dt = 0.016, input = {}) => {
  for (let i = 0; i < n; i += 1) g.update(dt, input);
};
const aimAt = (g, o) => g.setLook({ yaw: o.a, pitch: Math.atan2(o.y, o.d), roll: 0 });

test('a new run starts with three hearts, no score and an empty pulse', () => {
  const g = createGame({ seed: 1 });
  assert.equal(g.phase, 'ready');
  g.start();
  assert.equal(g.phase, 'playing');
  assert.equal(g.hearts, START_HEARTS);
  assert.equal(g.score, 0);
  assert.equal(g.pulseReady, false);
});

test('auto-fire only shoots when an enemy is under the reticle', () => {
  const g = fresh();
  g.setLook({ yaw: 0, pitch: 0 });
  tick(g, 20);
  assert.equal(g.shots, 0);
  const drone = g.spawn({ kind: 'drone', a: 0, d: 20, y: 0 });
  tick(g, 3);
  assert.equal(drone.alive, false);
  assert.equal(g.kills, 1);
  assert.ok(g.score >= KINDS.drone.score);
});

test('enemies at the edges of the comfortable arc can be aimed at and killed', () => {
  for (const deg of [-30, -15, 15, 30]) {
    const g = fresh();
    const o = g.spawn({ kind: 'drone', a: deg * DEG, d: 18, y: 0.4 });
    aimAt(g, o);
    tick(g, 6, 0.016, { look: { yaw: o.a, pitch: Math.atan2(o.y, o.d), roll: 0 } });
    assert.equal(o.alive, false, `enemy at ${deg}° should die when aimed at`);
  }
});

test('looking the other way never hits', () => {
  const g = fresh();
  const o = g.spawn({ kind: 'armor', a: 100 * DEG, d: 18 });
  g.setLook({ yaw: -100 * DEG, pitch: 0 });
  tick(g, 40);
  assert.equal(o.alive, true);
  assert.equal(g.hits, 0);
});

test('every kind walks inward and costs a heart when it reaches the ring', () => {
  for (const kind of Object.keys(KINDS)) {
    const g = fresh();
    g.setLook({ yaw: Math.PI, pitch: 0.9 }); // looking away
    const o = g.spawn({ kind, a: 40 * DEG, d: DEFENSE_R + 0.2 });
    tick(g, 20, 0.05);
    assert.equal(o.alive, false, `${kind} should be gone`);
    assert.equal(g.hearts, START_HEARTS - 1, `${kind} should cost one heart`);
    assert.equal(g.combo, 0);
  }
});

test('hearts at zero end the run and keep the best score', () => {
  const g = fresh();
  g.hearts = 1;
  g.score = 420;
  g.setLook({ yaw: Math.PI, pitch: 0.9 });
  g.spawn({ kind: 'blocker', a: 0, d: DEFENSE_R + 0.1 });
  tick(g, 10, 0.05);
  assert.equal(g.phase, 'over');
  assert.equal(g.hearts, 0);
  assert.ok(g.best >= 420);
});

test('kill milestones give hearts back on a widening schedule', () => {
  const g = fresh();
  g.hearts = 2;
  const killMany = (n) => {
    for (let i = 0; i < n; i += 1) {
      const o = g.spawn({ kind: 'drone', a: 0, d: 15, y: 0 });
      g.setLook({ yaw: 0, pitch: 0 });
      tick(g, 14);
      assert.equal(o.alive, false);
    }
  };
  killMany(19);
  assert.equal(g.hearts, 2, 'no heal before 20 kills');
  killMany(1);
  assert.equal(g.hearts, 3, 'first heart back at 20 kills');
  assert.equal(g.nextHealAt, 45);
  killMany(25);
  assert.equal(g.hearts, 4, 'second at 45 kills');
  assert.equal(g.nextHealAt, 75);
});

test('a milestone at full hearts pays score instead', () => {
  const g = fresh();
  g.hearts = MAX_HEARTS;
  g.kills = 19;
  const o = g.spawn({ kind: 'drone', a: 0, d: 15, y: 0 });
  g.setLook({ yaw: 0, pitch: 0 });
  const before = g.score;
  tick(g, 14);
  assert.equal(o.alive, false);
  assert.equal(g.hearts, MAX_HEARTS);
  assert.ok(g.score - before >= 200);
});

test('the pulse charges from kills and clears every nearby enemy in all directions', () => {
  const g = fresh();
  assert.equal(g.pulse(), false, 'cannot fire empty');
  g.charge = 0.99;
  const o = g.spawn({ kind: 'drone', a: 0, d: 15, y: 0 });
  g.setLook({ yaw: 0, pitch: 0 });
  tick(g, 14);
  assert.equal(o.alive, false);
  assert.equal(g.pulseReady, true);
  assert.ok(g.drainEvents().some((e) => e.type === 'pulseReady'));

  const near = [-120, -60, 0, 70, 125].map((deg) => g.spawn({ kind: 'armor', a: deg * DEG, d: PULSE_R - 1 }));
  const mid = g.spawn({ kind: 'armor', a: 30 * DEG, d: PULSE_R + 4, hp: 3 });
  const far = g.spawn({ kind: 'armor', a: -30 * DEG, d: 28, hp: 3 });
  g.setLook({ yaw: 0, pitch: 0.9 });
  assert.equal(g.pulse(), true);
  for (const n of near) assert.equal(n.alive, false);
  assert.equal(mid.hp, 1, 'mid ring takes damage');
  assert.equal(far.hp, 3, 'far enemies are untouched');
  assert.equal(g.charge, 0);
  assert.equal(g.pulseReady, false);
  assert.equal(g.pulse(), false);
});

test('barrels chain-kill neighbours', () => {
  const g = fresh();
  const barrel = g.spawn({ kind: 'barrel', a: 0, d: 12, y: 0 });
  const a = g.spawn({ kind: 'drone', a: 5 * DEG, d: 12.5, y: 0.3 });
  const b = g.spawn({ kind: 'blocker', a: -6 * DEG, d: 11.5 });
  g.setLook({ yaw: 0, pitch: 0 });
  tick(g, 3);
  assert.equal(barrel.alive, false);
  assert.equal(a.alive, false);
  assert.equal(b.alive, false);
  assert.ok(g.kills >= 3);
});

test('the spawn arc widens from ±16° to ±30° and never leaves the comfortable range', () => {
  assert.equal(Math.round(ARC_MAX / DEG), 30, 'comfortable head turn is about 30°');
  assert.equal(Math.round(arcForLevel(1) / DEG), 16);
  assert.equal(Math.round(arcForLevel(2) / DEG), 23);
  assert.equal(arcForLevel(3), ARC_MAX);
  assert.equal(arcForLevel(12), ARC_MAX);
  for (const level of [1, 3, 6]) {
    const g = createGame({ seed: level * 11 });
    g.start();
    g.timeAlive = (level - 1) * 30;
    for (let i = 0; i < 1500; i += 1) {
      g.update(0.05, { look: { yaw: 0, pitch: 0.95, roll: 0 } }); // never shoot
      if (g.phase !== 'playing') { g.start(); g.timeAlive = (level - 1) * 30; }
      for (const o of g.objects) assert.ok(Math.abs(o.a) <= ARC_MAX + 1e-9, 'stays inside the comfortable arc');
    }
  }
});

test('an enemy closing in out of view raises one warning', () => {
  const g = fresh();
  g.setLook({ yaw: 0, pitch: 0.95 });
  g.spawn({ kind: 'armor', a: 110 * DEG, d: 9.5 });
  tick(g, 40, 0.05);
  const warns = g.drainEvents().filter((e) => e.type === 'warn');
  assert.equal(warns.length, 1);
  assert.equal(warns[0].side, 1);
});

test('yaw follows the head all the way round, so the world never sticks', () => {
  const g = fresh();
  g.setLook({ yaw: 170 * DEG, pitch: 0 });
  assert.ok(Math.abs(g.yaw - 170 * DEG) < 1e-9);
  g.setLook({ yaw: -179 * DEG, pitch: 0 });
  assert.ok(Math.abs(g.yaw + 179 * DEG) < 1e-9);
  g.setLook({ yaw: 190 * DEG, pitch: 0 });
  assert.ok(Math.abs(g.yaw + 170 * DEG) < 1e-9, 'wrapped, not clamped');
});

test('same seed, same run; long frames are clamped', () => {
  const run = (seed) => {
    const g = createGame({ seed });
    g.start();
    for (let i = 0; i < 400; i += 1) g.update(1 / 30, { look: { yaw: 0.4, pitch: 0, roll: 0 } });
    return g.objects.map((o) => `${o.kind}:${o.a.toFixed(3)}:${o.d.toFixed(2)}`).join('|');
  };
  assert.equal(run(42), run(42));
  const g = fresh();
  const o = g.spawn({ kind: 'armor', a: 0, d: 20, hp: 99 });
  g.setLook({ yaw: 2, pitch: 0.9 });
  g.update(5, {});
  assert.ok(o.d >= 20 - KINDS.armor.speed * 0.1 - 1e-9);
});

test('turn directions go through the play arc, never through the empty rear', () => {
  const g = fresh();
  const o = g.spawn({ kind: 'armor', a: -118 * DEG, d: 20 });
  g.setLook({ yaw: 100 * DEG, pitch: 0 });
  assert.ok(g.turnAngle(o) < 0, 'turn left across the front, not right through the back');
  assert.ok(Math.abs(g.turnAngle(o) + 218 * DEG) < 1e-9);
  assert.ok(g.relativeAngle(o) > 0, 'the wrapped angle alone would point the wrong way');
});

test('restart clears the run and keeps the best', () => {
  const g = fresh();
  g.score = 900; g.phase = 'over'; g.best = 900;
  g.restart();
  assert.equal(g.phase, 'playing');
  assert.equal(g.score, 0);
  assert.equal(g.best, 900);
  assert.equal(g.hearts, START_HEARTS);
  assert.equal(g.objects.length, 0);
});

test('the whole battlefield fits in the view when looking straight ahead', () => {
  const g = fresh();
  const halfH = Math.atan((g.view.width / 2) / g.view.focal);
  assert.ok(halfH > ARC_MAX, `view half-width ${(halfH / DEG).toFixed(1)}° covers the ±30° arc`);
});

test('looking far to one side for a while raises the neck hint, looking back clears it', () => {
  const g = fresh();
  tick(g, 20, 0.05, { look: { yaw: 50 * DEG, pitch: 0, roll: 0 } });
  assert.equal(g.neckHint(), false, 'not straight away');
  tick(g, 20, 0.05, { look: { yaw: 50 * DEG, pitch: 0, roll: 0 } });
  assert.equal(g.neckHint(), true);
  tick(g, 1, 0.05, { look: { yaw: 10 * DEG, pitch: 0, roll: 0 } });
  assert.equal(g.neckHint(), false);
});

test('the neck hint follows the real head angle, not the gain-scaled view', () => {
  const g = fresh();
  // high sensitivity: view at 50° but the head only turned 28°
  tick(g, 60, 0.05, { look: { yaw: 50 * DEG, pitch: 0, roll: 0 }, headYaw: 28 * DEG });
  assert.equal(g.neckHint(), false);
});

// ------------------------------------------------------------- XP & skills

import { MAX_XP_LEVEL, XP_BY_KIND, xpToNext, rollOptions, SKILLS } from '../lib/skills.js';

const leveled = () => {
  const g = createGame({ seed: 3 });
  g.start();
  g.spawnIn = 1e9;
  return g;
};
const shootOne = (g, kind = 'drone') => {
  const o = g.spawn({ kind, a: 0, d: 12, y: 0, hp: 1 });
  g.setLook({ yaw: 0, pitch: 0 });
  for (let i = 0; i < 20 && o.alive && !g.choosing; i += 1) g.update(0.05, { look: { yaw: 0, pitch: 0, roll: 0 } });
  return o;
};

test('the XP needed rises every level and stops at the Lv 20 cap', () => {
  let prev = 0;
  for (let l = 1; l < MAX_XP_LEVEL; l += 1) {
    assert.ok(xpToNext(l) > prev, `Lv ${l} needs more than Lv ${l - 1}`);
    prev = xpToNext(l);
  }
  assert.equal(xpToNext(MAX_XP_LEVEL), Infinity);
  assert.ok(XP_BY_KIND.armor > XP_BY_KIND.drone, 'tougher monsters give more XP');
});

test('a level-up freezes the run and offers three distinct skills', () => {
  const g = leveled();
  while (!g.choosing) shootOne(g);
  assert.equal(g.xpLevel, 2);
  assert.equal(g.choice.options.length, 3);
  assert.equal(new Set(g.choice.options).size, 3);
  const o = g.spawn({ kind: 'drone', a: 0, d: 10 });
  const t = g.timeAlive;
  tick(g, 30, 0.05, { look: { yaw: 0, pitch: 0, roll: 0 } });
  assert.equal(o.d, 10, 'enemies do not move while choosing');
  assert.equal(g.timeAlive, t, 'the run clock waits');
  assert.ok(g.drainEvents().some((e) => e.type === 'levelup'));
});

test('choosing a skill applies it, resumes, and grants a moment of safety', () => {
  const g = leveled();
  while (!g.choosing) shootOne(g);
  g.choice.options = ['rapid', 'magnet', 'wide'];
  g.moveChoice(1);
  assert.equal(g.choice.index, 2);
  g.moveChoice(1);
  assert.equal(g.choice.index, 0, 'wraps');
  assert.equal(g.chooseSkill(), 'rapid');
  assert.equal(g.skills.rapid, 1);
  assert.equal(g.choosing, false);
  assert.ok(g.invuln >= 1);
});

test('skills change the numbers they promise', () => {
  const g = leveled();
  const base = g.assistPx();
  g.skills.magnet = 2;
  assert.equal(g.assistPx(), base + 10);
  const r0 = g.pulseRadius();
  g.skills.wide = 1;
  assert.ok(g.pulseRadius() > r0);
  // vital raises the heart cap and heals
  while (!g.choosing) shootOne(g);
  g.hearts = 5;
  g.choice.options = ['vital', 'rapid', 'slow'];
  g.chooseSkill(0);
  assert.equal(g.maxHearts, 6);
  assert.equal(g.hearts, 6);
});

test('several levels at once queue one choice after another', () => {
  const g = leveled();
  const o = g.spawn({ kind: 'armor', a: 0, d: 12, y: 0, hp: 1 });
  g.xp = g.xpNext * 0 + 40; // enough for more than one level with the next kill
  g.setLook({ yaw: 0, pitch: 0 });
  for (let i = 0; i < 20 && o.alive; i += 1) g.update(0.05, { look: { yaw: 0, pitch: 0, roll: 0 } });
  assert.ok(g.xpLevel >= 3, `reached Lv ${g.xpLevel}`);
  const queued = g.pendingChoices;
  assert.ok(queued >= 2);
  g.chooseSkill(0);
  assert.equal(g.choosing, true, 'the next choice opens straight away');
  assert.equal(g.pendingChoices, queued - 1);
});

test('options never offer a maxed skill, and supply fills in when needed', () => {
  const ranks = Object.fromEntries(SKILLS.map((s) => [s.id, s.max]));
  ranks.rapid = 0;
  const rng = () => 0.5;
  const opts = rollOptions(rng, ranks, 3);
  assert.deepEqual(opts.sort(), ['rapid', 'supply', 'supply'].sort());
});

test('at the level cap XP turns into score', () => {
  const g = leveled();
  g.xpLevel = MAX_XP_LEVEL; g.xpNext = Infinity;
  const s0 = g.score;
  shootOne(g);
  assert.equal(g.xpLevel, MAX_XP_LEVEL);
  assert.equal(g.choosing, false);
  assert.ok(g.score > s0 + 5);
});
