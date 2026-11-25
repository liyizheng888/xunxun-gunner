// Runs the real game + real renderer headlessly and dumps draw commands to
// JSON, so tools/render_preview.py can produce a screenshot without a canvas.
//
//   node tools/snapshot.mjs <scene>      scene = title | play | monsters | side | pulse | over | tutorial
//   python3 tools/render_preview.py output/scene-<scene>.json output/<scene>.png

import fs from 'node:fs';
import { createGame, DEG } from '../lib/game-core.js';
import { draw } from '../lib/render.js';
import { createTutorial } from '../lib/tutorial.js';
import { createSensitivity } from '../lib/sensitivity.js';
import { RecordingContext } from './recorder.mjs';

const scene = process.argv[2] || 'play';
const game = createGame({ seed: 11 });
const opts = { lowFx: process.env.LOW_FX === '1' };
game.best = 4020;

const settle = (look, frames = 4) => {
  for (let i = 0; i < frames; i += 1) game.update(1 / 30, { look });
};

if (scene === 'title' || scene === 'home' || scene === 'home-first') {
  game.phase = 'ready';
  if (scene === 'home-first') game.best = 0;
  opts.menu = {
    items: [
      { id: 'start', label: '开始游戏', sub: '' },
      { id: 'medals', label: '勋章', sub: '5 / 12' },
      { id: 'sens', label: '灵敏度', sub: '1.32×' },
    ],
    index: Number(process.env.MENU ?? 0),
  };
} else if (scene.startsWith('sens')) {
  game.phase = 'ready';
  const cal = createSensitivity();
  const hold = (yaw, pitch, sec) => { for (let t = 0; t < sec; t += 1 / 30) cal.update({ pose: { yaw, pitch }, dt: 1 / 30 }); };
  if (scene === 'sens-reach') {
    hold(-24 * DEG, 0, 1.2);         // left reach done
    hold(19 * DEG, 0, 0.45);         // holding on the right
  } else if (scene === 'sens-aim') {
    hold(-24 * DEG, 0, 1.2); hold(26 * DEG, 0, 1.2);
    hold(-0.36 / cal.state.baseGain, 0, 0.12); // closing in on the first target
  } else if (scene === 'sens-done') {
    hold(-24 * DEG, 0, 1.2); hold(26 * DEG, 0, 1.2);
    while (cal.state.active) {
      const s = cal.step();
      const g = cal.state.baseGain;
      const pg = 1 + (g - 1) * 0.5;
      hold(s.axis === 'yaw' ? s.angle / g : 0, s.axis === 'pitch' ? s.angle / pg : 0, 0.5);
    }
  }
  game.t = 2.3;
  opts.sensitivity = cal;
} else if (scene === 'tutorial') {
  game.phase = 'ready';
  const t = createTutorial();
  t.update({ yaw: -0.8 });
  opts.tutorial = t.state;
} else {
  game.start();
  game.spawnIn = 1e9;
  game.timeAlive = 3 * 30 + 27;
  game.level = 4;
  game.score = 2860;
  game.kills = 38;
  game.nextHealAt = 45;
  game.combo = 7;
  game.comboMax = 19;
  game.hearts = 3;
  game.charge = 0.55;
  const put = (kind, deg, d, extra = {}) => { const o = game.spawn({ kind, a: deg * DEG, d, ...extra }); o.bornAt = -10; return o; };
  if (scene === 'monsters') {
    // close-up line-up of the four monsters
    put('drone', -15, 8.5, { y: 0.55 });
    put('barrel', -5, 8.2, { y: -0.4 });
    put('blocker', 5, 8.6);
    put('armor', 16, 8.8);
    game.charge = 0.3;
    game.combo = 0;
  } else {
    put('drone', -9, 15, { y: 1.1 });
    put('drone', 21, 22, { y: 1.4 });
    put('armor', 7, 10.5);
    put('barrel', 17, 17);
    put('blocker', -22, 8);
    put('armor', 27, 24, { hp: 2 });
    put('drone', -26, 27, { y: 1.5 });
    put('blocker', 2, 25, { hp: 1 });
  }
  game.xpLevel = 6; game.xpNext = 47; game.xp = 29;
  game.skills = { rapid: 2, magnet: 1, splash: 1 };
  if (scene === 'play') {
    settle({ yaw: 4 * DEG, pitch: -0.1, roll: 0.05 });
  } else if (scene === 'levelup') {
    settle({ yaw: 4 * DEG, pitch: -0.1, roll: 0.05 });
    game.skills = { rapid: 2, magnet: 1, splash: 1 };
    game.xpLevel = 7; game.xp = 0; game.xpNext = 60;
    game.pendingChoices = 1;
    game.choosing = true;
    // cards hang where the player was looking; now aiming at the right one
    game.choice = { options: ['rapid', 'chain', 'vital'], index: 1, hover: 1, anchor: { yaw: game.yaw, pitch: game.pitch } };
    game.update(0, { look: { yaw: game.yaw + (Number(process.env.PICK ?? 1) - 1) * 20 * DEG, pitch: game.pitch, roll: 0 } });
    game.t += 0.3;
  } else if (scene === 'pause') {
    settle({ yaw: 4 * DEG, pitch: -0.1, roll: 0.05 });
    opts.paused = true;
    opts.optionMenu = { kind: 'pause', items: [{ id: 'continue', label: '继续' }, { id: 'home', label: '返回主页' }], index: 0 };
  } else if (scene === 'monsters') {
    for (let i = 0; i < 5; i += 1) { game.autoCooldown = 99; game.update(1 / 30, { look: { yaw: 0, pitch: -0.05, roll: 0 } }); }
    for (const o of game.objects) o.d += 0.6; // undo the few frames of walking
  } else if (scene === 'side') {
    // looking far off to the right: edge arrows + the "回正" comfort hint
    for (let i = 0; i < 60; i += 1) game.update(1 / 30, { look: { yaw: 48 * DEG, pitch: -0.08, roll: 0 } });
  } else if (scene === 'pulse') {
    game.charge = 1;
    game.pulseReady = true;
    settle({ yaw: -10 * DEG, pitch: -0.15, roll: 0 }, 2);
    game.pulse();
    settle({ yaw: -10 * DEG, pitch: -0.15, roll: 0 }, 7);
  } else if (scene === 'over') {
    game.healsGained = 2;
    game.pulses = 3;
    game.phase = 'over';
    opts.newMedals = ['清道夫', '脉冲守卫'];
    if (process.env.MENU_OPEN) opts.optionMenu = { kind: 'over', items: [{ id: 'continue', label: '再来一局' }, { id: 'home', label: '返回主页' }], index: 0 };
  }
}

const recorder = new RecordingContext();
draw(recorder, game, opts);
const out = new URL(`../output/scene-${scene}.json`, import.meta.url);
fs.mkdirSync(new URL('../output/', import.meta.url), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ width: game.view.width, height: game.view.height, phase: game.phase, ops: recorder.ops }));
console.log(`wrote ${out.pathname} (${recorder.ops.length} ops) phase=${game.phase}`);
