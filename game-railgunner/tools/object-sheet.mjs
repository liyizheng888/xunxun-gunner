// Renders one clean frame containing every gameplay object, for the legend
// sheet. Uses the real renderer with HUD disabled.

import fs from 'node:fs';
import { createGame } from '../lib/game-core.js';
import { createView } from '../lib/math3d.js';
import { draw } from '../lib/render.js';
import { RecordingContext } from './recorder.mjs';

const view = createView(480, 352, 55);
const game = createGame({ seed: 1, view });

game.phase = 'playing';
game.dist = 520;
game.level = 3;
game.speed = 10.7;
game.spawnIn = 1e9;
game.autoCooldown = 1e9;
game.score = 0;
game.best = 0;
game.shield = 3;
game.yaw = 0;
game.pitch = 0;
game.roll = 0;
game.lean = 0;
game.objects = [];

export const OBJECTS = [
  { kind: 'drone', x: -3.2, y: 0.35 },
  { kind: 'armor', x: -1.6, y: 0.55 },
  { kind: 'barrel', x: 0, y: 0.0 },
  { kind: 'blocker', x: 1.6, y: 0.35 },
  { kind: 'pickup', x: 3.2, y: -0.1 },
];
const Z = 7;
for (const def of OBJECTS) game.spawn({ kind: def.kind, x: def.x, y: def.y, z: Z });
game.update(0.001, { look: { yaw: 0, pitch: 0, roll: 0 } });

const recorder = new RecordingContext();
draw(recorder, game, { hud: false, style: process.env.STYLE || undefined });

const outPath = process.env.OUT || '../output/scene-objects.json';
const out = process.env.OUT ? new URL(`file://${process.cwd()}/${outPath}`) : new URL(outPath, import.meta.url);
fs.writeFileSync(out, JSON.stringify({
  width: view.width,
  height: view.height,
  phase: 'playing',
  ops: recorder.ops,
  meta: { objects: OBJECTS, z: Z, fovY: view.fovY, focal: view.focal },
}));
console.log(`wrote scene-objects.json (${recorder.ops.length} ops)`);
