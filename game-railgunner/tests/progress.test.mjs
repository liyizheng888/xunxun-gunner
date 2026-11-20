import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorial, TUTORIAL_STEPS } from '../lib/tutorial.js';
import {
  MEDALS, emptyLifetime, evaluate, medalSummary, mergeLifetime,
} from '../lib/achievements.js';

test('tutorial needs a real look left, a look right and a temple tap', () => {
  const t = createTutorial();
  assert.equal(t.state.active, true);
  t.update({ yaw: -0.15 });
  assert.equal(t.state.index, 0, 'a tiny turn is not enough');
  t.update({ yaw: -0.35 });
  assert.equal(t.state.index, 1, 'left step done with a comfortable ~20° turn');
  t.update({ yaw: 0.2 });
  assert.equal(t.state.index, 1, 'a tiny turn right is not enough');
  t.update({ yaw: 0.35 });
  assert.equal(t.state.index, 2, 'right step done');
  t.update({ tap: true });
  assert.equal(t.state.active, false);
  assert.equal(t.state.done, true);
  assert.equal(t.state.skipped, false);
  assert.equal(t.progress, 1);
  assert.equal(TUTORIAL_STEPS.length, 3);
});

test('tutorial can be skipped and is idempotent afterwards', () => {
  const t = createTutorial();
  t.skip();
  assert.equal(t.state.done, true);
  assert.equal(t.state.skipped, true);
  t.update({ yaw: 1, tap: true });
  assert.equal(t.state.done, true);
});

test('medal catalogue is well formed', () => {
  const ids = new Set();
  for (const m of MEDALS) {
    assert.ok(m.id && !ids.has(m.id), `unique id ${m.id}`);
    ids.add(m.id);
    assert.ok(['gold', 'silver', 'bronze'].includes(m.tier));
    assert.ok(m.name.length <= 6 && m.desc.length <= 14);
  }
  assert.ok(MEDALS.length >= 10);
});

test('lifetime accumulates runs, kills and bests', () => {
  let life = emptyLifetime();
  life = mergeLifetime(life, { score: 1000, kills: 10, comboMax: 12, time: 40, pulses: 1 });
  life = mergeLifetime(life, { score: 800, kills: 5, comboMax: 20, time: 60, pulses: 2 });
  assert.equal(life.runs, 2);
  assert.equal(life.kills, 15);
  assert.equal(life.bestScore, 1000);
  assert.equal(life.bestCombo, 20);
  assert.equal(life.pulses, 3);
  assert.equal(life.timePlayed, 100);
});

const RUN = {
  score: 5200, kills: 52, comboMax: 41, level: 5, time: 95,
  pulses: 3, heals: 2, hitsTaken: 0,
};

test('a great run unlocks the matching medals, never duplicates', () => {
  const life = mergeLifetime(emptyLifetime(), RUN);
  const fresh = evaluate(RUN, life, []);
  const ids = fresh.map((m) => m.id).sort();
  for (const expected of ['first_run', 'kills_20', 'kills_50', 'combo_20', 'combo_40',
    'survive_90', 'score_5000', 'pulse_3', 'flawless_20', 'heal_2', 'level_5']) {
    assert.ok(ids.includes(expected), `missing ${expected}`);
  }
  const again = evaluate(RUN, life, ids);
  assert.equal(again.length, 0, 'no double awards');
});

test('weak runs do not unlock advanced medals', () => {
  const run = { score: 120, kills: 3, comboMax: 4, level: 1, time: 12, pulses: 0, heals: 0, hitsTaken: 2 };
  const life = mergeLifetime(emptyLifetime(), run);
  const ids = evaluate(run, life, []).map((m) => m.id);
  assert.deepEqual(ids, ['first_run']);
});

test('medal summary reports owned items', () => {
  const summary = medalSummary(['first_run', 'combo_20']);
  assert.equal(summary.total, MEDALS.length);
  assert.equal(summary.unlocked, 2);
  assert.equal(summary.items.filter((m) => m.unlocked).length, 2);
});
