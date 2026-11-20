// Curated combat frame (no explosion clutter) for A/B style comparisons.
// STYLE=flat|wire  OUT=output/scene-combat-*.json

import fs from 'node:fs';
import { createGame } from '../lib/game-core.js';
import { createView } from '../lib/math3d.js';
import { draw } from '../lib/render.js';
import { RecordingContext } from './recorder.mjs';
import { loadSpritesMeta } from './sprites-meta.mjs';

const view = createView(480, 352, 55);
const game = createGame({ seed: 3, view });

game.phase = 'playing';
game.dist = 640;
game.level = 3;
game.speed = 10.7;
game.spawnIn = 1e9;
game.autoCooldown = 1e9;
game.score = 1860;
game.best = 4020;
game.shield = 4;
game.combo = 6;
game.yaw = 0.04;
game.pitch = 0.02;
game.roll = 0.02;
game.lean = 0.05;
game.objects = [];

game.spawn({ kind: 'barrel', x: -1.3, y: 0.0, z: 6.6 });
game.spawn({ kind: 'drone', x: -2.7, y: 0.5, z: 8.2 });
game.spawn({ kind: 'armor', x: 0.5, y: 0.2, z: 9.4 });
game.spawn({ kind: 'pickup', x: 2.3, y: -0.1, z: 7.6 });
game.spawn({ kind: 'blocker', x: 3.1, y: -0.1, z: 11.5 });
game.update(0.001, { look: { yaw: game.yaw, pitch: game.pitch, roll: 0.02 } });
if (process.env.OVERDRIVE === '1') {
  game.overdrive = 1;
  game.update(0.016, { look: { yaw: game.yaw, pitch: game.pitch, roll: 0.02 } });
  game.activateOverdrive(8);
  game.effects.push({ type: 'combo', x: 0, y: 0, z: 0, text: '连击 25', life: 0.8, maxLife: 0.8 });
  game.update(0.016, { look: { yaw: game.yaw, pitch: game.pitch, roll: 0.02 } });
}

const recorder = new RecordingContext();
draw(recorder, game, { style: process.env.STYLE || undefined, sprites: loadSpritesMeta() });

const outPath = process.env.OUT || '../output/scene-combat.json';
const out = process.env.OUT ? new URL(`file://${process.cwd()}/${outPath}`) : new URL(outPath, import.meta.url);
fs.writeFileSync(out, JSON.stringify({
  width: view.width, height: view.height, phase: 'playing', ops: recorder.ops,
}));
console.log(`wrote combat scene (${recorder.ops.length} ops)`);
