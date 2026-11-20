// Renders the leaderboard screen with mock rows (real renderer + recorder).
import fs from 'node:fs';
import { createGame } from '../lib/game-core.js';
import { draw } from '../lib/render.js';
import { RecordingContext } from './recorder.mjs';

const game = createGame({ seed: 5 });
game.phase = 'ready';
game.dist = 640;
game.t = 1.2;

const board = {
  modeLabel: '无尽模式',
  loading: false,
  signedIn: true,
  online: true,
  me: { rank: 3, score: 3240, dist: 912, total: 47 },
  message: '已登录 Rokid 账号',
  entries: [
    { rank: 1, name: '夜航星', score: 5120, dist: 1288 },
    { rank: 2, name: '一只猫', score: 4380, dist: 1104 },
    { rank: 3, name: '我', score: 3240, dist: 912, self: true },
    { rank: 4, name: '阿远', score: 2980, dist: 858 },
    { rank: 5, name: 'Momo', score: 2610, dist: 790 },
    { rank: 6, name: '老张', score: 2100, dist: 702 },
    { rank: 7, name: '小满', score: 1860, dist: 655 },
  ],
};

const recorder = new RecordingContext();
draw(recorder, game, { board });
fs.writeFileSync(new URL('../output/scene-board.json', import.meta.url), JSON.stringify({
  width: game.view.width, height: game.view.height, phase: 'ready', ops: recorder.ops,
}));
console.log(`board scene: ${recorder.ops.length} ops`);
