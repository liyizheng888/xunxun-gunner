// Simulated playthrough recorder.
// Runs a deterministic bot through the real game + renderer and emits
//   output/frames.jsonl.gz  (one [frameIndex, ops[]] per line, palette-encoded)
//   output/meta.json        (palette, fps, size, stats, audio event timeline)
// The Python tool turns these into PNG frames + a soundtrack + MP4.
//
// Segments: home → first-play sensitivity test → tutorial → front-line defence → result → medal wall.

import fs from 'node:fs';
import zlib from 'node:zlib';
import { createGame } from '../lib/game-core.js';
import { draw } from '../lib/render.js';
import { clamp } from '../lib/math3d.js';
import { DEG, PULSE_R } from '../lib/game-core.js';
import { createTutorial } from '../lib/tutorial.js';
import { createSensitivity } from '../lib/sensitivity.js';
import { loadSpritesMeta } from './sprites-meta.mjs';
import { emptyLifetime, evaluate, medalSummary, mergeLifetime } from '../lib/achievements.js';

const FPS = 30;
const DT = 1 / FPS;
const DRY = process.env.DRY === '1';
const STYLE = process.env.STYLE || 'wire';
const DEMO_SECONDS = Number(process.env.DEMO_SECONDS ?? 0);
const START_WAVE = Number(process.env.START_WAVE ?? 1);
const MAX_SECONDS = Number(process.env.MAX_SECONDS ?? 600);
const TUTORIAL_SECONDS = 6;
const TITLE_SECONDS = 3;
const INTRO_SECONDS = 0;
const OVER_SECONDS = 5;
const MEDALS_SECONDS = 3;
// pretend the player already owns two medals, so the clip shows both old and new.
const PRE_UNLOCKED = ['first_run', 'kills_20'];
const TUNE = {
  turn: Number(process.env.TURN_DEG ?? 60) * DEG, // bot head speed
  react: Number(process.env.REACT ?? 0.45),          // seconds to switch target
};

class CompactRecorder {
  constructor(view) {
    this.view = view;
    this.palette = [];
    this.map = new Map();
    this.ops = [];
    this.path = [];
    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.lineWidth = 1;
    this.globalAlpha = 1;
    this.font = '10px sans-serif';
    this.textAlign = 'left';
    this.__recorder = true;
  }
  pal(color) {
    let i = this.map.get(color);
    if (i === undefined) {
      i = this.palette.length;
      this.palette.push(color);
      this.map.set(color, i);
    }
    return i;
  }
  get alpha() { return Math.round(clamp(this.globalAlpha, 0, 1) * 100); }
  set fillStyle(v) { this._fill = v; }
  get fillStyle() { return this._fill; }
  set strokeStyle(v) { this._stroke = v; }
  get strokeStyle() { return this._stroke; }
  fillRect(x, y, w, h) {
    this.ops.push([0, Math.round(x), Math.round(y), Math.round(w), Math.round(h), this.pal(this.fillStyle), this.alpha]);
  }
  // subpaths: moveTo starts one, closePath closes it (open lines stay open)
  beginPath() { this.subs = []; this.path = null; }
  _cur() { if (!this.path) { this.path = { pts: [], closed: false }; (this.subs ||= []).push(this.path); } return this.path.pts; }
  moveTo(x, y) { this.path = null; this._cur().push(Math.round(x), Math.round(y)); }
  lineTo(x, y) { this._cur().push(Math.round(x), Math.round(y)); }
  closePath() { if (this.path) { this.path.closed = true; const [x, y] = this.path.pts; this.path = null; if (x !== undefined) this.moveTo(x, y); } }
  rect(x, y, w, h) {
    this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath();
  }
  arc(x, y, r, a0, a1) {
    const steps = Math.max(8, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 20)));
    for (let i = 0; i <= steps; i += 1) {
      const a = a0 + (a1 - a0) * (i / steps);
      this._cur().push(Math.round(x + Math.cos(a) * r), Math.round(y + Math.sin(a) * r));
    }
  }
  drawImage(image, x, y, w, h, alpha = 1) {
    this.ops.push([4, image?.id || '', Math.round(x), Math.round(y), Math.round(w), Math.round(h), Math.round(clamp(alpha, 0, 1) * 100)]);
  }
  fillText(text, x, y) {
    const m = /(\d+(?:\.\d+)?)px/.exec(this.font || '');
    const size = Math.max(8, Math.round(m ? Number(m[1]) : 10));
    const align = this.textAlign === 'center' ? 1 : this.textAlign === 'right' ? 2 : 0;
    this.ops.push([3, String(text), Math.round(x), Math.round(y), size, this.pal(this.fillStyle), this.alpha, align]);
  }
  fill() {
    for (const sp of this.subs || []) if (sp.pts.length >= 6) this.ops.push([1, this.pal(this.fillStyle), this.alpha, sp.pts]);
  }
  stroke() {
    const lw = Math.max(1, Math.round(this.lineWidth));
    for (const sp of this.subs || []) if (sp.pts.length >= 4) this.ops.push([2, this.pal(this.strokeStyle), this.alpha, lw, sp.pts, sp.closed ? 1 : 0]);
  }
}

// ------------------------------------------------------------------ bot ----

// Human-limited bot: capped head speed, reaction delay, slight aim wobble,
// chases the closest enemy, pulses when 3+ enemies are in range or one is
// about to reach the ring. It turns through the play arc, never the empty rear.
const PREFER = ['rapid', 'heavy', 'splash', 'chain', 'vital', 'charger', 'wide', 'slow', 'magnet', 'regen', 'focus', 'supply'];
function makeBot(game) {
  let yaw = 0, pitch = 0, focus = null, focusAt = -1, t = 0, cardsAt = -1, lastMove = 0;
  function step() {
    t += DT;
    if (game.choosing) {
      // read the cards, swipe to the preferred one, tap
      if (cardsAt < 0) { cardsAt = t; lastMove = t; }
      const opts = game.choice.options;
      let want = 0;
      for (let i = 1; i < opts.length; i += 1) if (PREFER.indexOf(opts[i]) < PREFER.indexOf(opts[want])) want = i;
      if (t - cardsAt > 0.9 && game.choice.index !== want && t - lastMove > 0.45) {
        game.moveChoice(want > game.choice.index ? 1 : -1); lastMove = t;
      } else if (t - cardsAt > 1.6 && game.choice.index === want && t - lastMove > 0.5) {
        game.chooseSkill(); tapAt = frameIndex; cardsAt = -1;
      }
      return { look: { yaw, pitch, roll: 0 } };
    }
    const alive = game.objects.filter((o) => o.alive).sort((a, b) => a.d - b.d);
    const closest = alive[0] || null;
    if (closest && (!focus || !focus.alive || (closest !== focus && closest.d < focus.d - 3))) {
      if (game.t - focusAt > TUNE.react) { focus = closest; focusAt = game.t; }
    }
    if (game.pulseReady && (alive.filter((o) => o.d < PULSE_R).length >= 3 || alive.some((o) => o.d < 4.5))) { game.pulse(); tapAt = frameIndex; }
    let wantYaw = Math.sin(t * 0.8) * 0.6;
    let wantPitch = 0.02;
    if (focus && focus.alive) {
      wantYaw = focus.a + Math.sin(t * 5.3) * 0.015;
      wantPitch = Math.atan2(focus.y, focus.d) + Math.sin(t * 4.1) * 0.012;
    }
    const s = TUNE.turn * DT;
    yaw += clamp(wantYaw - yaw, -s, s);
    pitch += clamp(wantPitch - pitch, -s, s);
    return { look: { yaw, pitch, roll: 0.04 * Math.sin(t * 0.7) } };
  }
  return { step };
}

// --------------------------------------------------------------- record ----

const view = createGame({ seed: 1 }).view;
const game = createGame(DEMO_SECONDS > 0 ? { seed: 20261120, timeLimit: DEMO_SECONDS } : { seed: 20261120 });
const recorder = new CompactRecorder(view);
const SPRITES = loadSpritesMeta();
let tapAt = -999;
const bot = makeBot(game);
const audio = [];
const lines = [];
let frameIndex = 0;

function audioEvent(type, extra = {}) {
  audio.push({ type, time: Number((frameIndex / FPS).toFixed(3)), ...extra });
}

// game events -> the sound names tools/video.py already synthesises
function captureEvents() {
  for (const e of game.drainEvents()) {
    if (e.type === 'shot') audioEvent('shot');
    else if (e.type === 'kill') audioEvent('kill', { pitch: e.kind === 'armor' ? 1.25 : 1 });
    else if (e.type === 'boom') audioEvent('boom');
    else if (e.type === 'hurt') audioEvent('hurt');
    else if (e.type === 'combo') audioEvent('combo', { combo: e.combo });
    else if (e.type === 'heal' || e.type === 'healBonus') audioEvent('pickup');
    else if (e.type === 'pulse') audioEvent('overdrive');
    else if (e.type === 'level') audioEvent('level', { level: e.level });
    else if (e.type === 'over') audioEvent('over');
  }
}

function recordFrame(options) {
  if (!DRY) {
    recorder.ops = [];
    draw(recorder, game, { style: STYLE, sprites: SPRITES, ...(options || {}) });
    if (frameIndex - tapAt < 18) {
      recorder.globalAlpha = 1 - (frameIndex - tapAt) / 18;
      recorder.fillStyle = '#40ff5e'; recorder.font = '14px sans-serif'; recorder.textAlign = 'left';
      recorder.textAlign = 'center'; recorder.fillText('● 轻拍镜腿', view.width / 2, view.height - 66);
      recorder.globalAlpha = 1;
    }
    lines.push(JSON.stringify([frameIndex, recorder.ops]));
  }
  frameIndex += 1;
}

// ---- 1) home screen (first play): the monster showcase cycles, then a tap
const HOME_SECONDS = 8.5;
for (let i = 0; i < Math.round(HOME_SECONDS * FPS); i += 1) {
  game.update(DT, {}); // home keeps animating
  if (i === Math.round((HOME_SECONDS - 0.5) * FPS)) tapAt = frameIndex;
  recordFrame({ firstRun: true, status: '机器人模拟试玩', medalCount: { unlocked: PRE_UNLOCKED.length, total: 12 } });
}

// ---- 2) first-play sensitivity test, driven by a smooth simulated head
const cal = createSensitivity();
let head = { yaw: 0, pitch: 0 };
const ease = (from, to, k) => from + (to - from) * (1 - (1 - k) * (1 - k));
const moveHead = (to, sec, holdSec) => {
  const from = { ...head };
  const n = Math.round(sec * FPS);
  for (let i = 0; i < n; i += 1) {
    const k = (i + 1) / n;
    head = { yaw: ease(from.yaw, to.yaw, k), pitch: ease(from.pitch, to.pitch, k) };
    cal.update({ pose: head, dt: DT }); game.update(DT, {});
    recordFrame({ sensitivity: cal });
  }
  for (let i = 0; i < Math.round(holdSec * FPS) && cal.state.active; i += 1) {
    cal.update({ pose: head, dt: DT }); game.update(DT, {});
    recordFrame({ sensitivity: cal });
  }
};
for (let i = 0; i < 20; i += 1) { cal.update({ pose: head, dt: DT }); game.update(DT, {}); recordFrame({ sensitivity: cal }); }
moveHead({ yaw: -24 * DEG, pitch: 0 }, 0.9, 1.1);  // comfortable reach left
moveHead({ yaw: 26 * DEG, pitch: 0 }, 1.2, 1.1);   // and right
while (cal.state.active) {
  const st = cal.step();
  const g = cal.state.baseGain;
  const pg = 1 + (g - 1) * 0.5;
  const to = { yaw: st.axis === 'yaw' ? st.angle / g : 0, pitch: st.axis === 'pitch' ? st.angle / pg : 0 };
  // a little overshoot, then settle, like a person
  moveHead({ yaw: to.yaw * 1.12, pitch: to.pitch * 1.12 }, 0.5, 0);
  moveHead(to, 0.25, 0.5);
}
for (let i = 0; i < Math.round(2.2 * FPS); i += 1) {
  if (i === Math.round(1.8 * FPS)) tapAt = frameIndex;
  game.update(DT, {}); recordFrame({ sensitivity: cal });
}
const SENS = { yaw: cal.state.result.yaw, pitch: cal.state.result.pitch };

// ---- 2b) tutorial (real state machine)
const tutorial = createTutorial();
for (let i = 0; i < Math.round(TUTORIAL_SECONDS * FPS); i += 1) {
  const tt = i / FPS;
  const yaw = tt < 2 ? -0.4 * Math.sin(Math.min(1, tt / 1.5) * Math.PI / 2) : tt < 4 ? -0.4 + 0.8 * Math.min(1, (tt - 2) / 1.5) : 0.4 * (1 - Math.min(1, (tt - 4) / 0.8));
  tutorial.update({ yaw });
  if (i === Math.round(5 * FPS)) { tapAt = frameIndex; tutorial.update({ yaw, tap: true }); }
  game.update(DT, {});
  recordFrame({ tutorial: tutorial.state, status: '首次上手' });
}
tutorial.skip();

// ---- 3) play: start a few waves in (tutorial-driven)
game.start();
game.timeAlive = (START_WAVE - 1) * 30;
game.drainEvents();
for (let i = 0; i < Math.round(INTRO_SECONDS * FPS); i += 1) {
  const tt = i / FPS;
  game.update(DT, { look: { yaw: Math.sin(tt * 1.2) * 1.1, pitch: 0.02, roll: 0 } });
  captureEvents();
  recordFrame();
}
const playStart = frameIndex;
while (frameIndex - playStart < MAX_SECONDS * FPS && game.phase !== 'over') {
  const input = bot.step();
  input.headYaw = input.look.yaw / SENS.yaw; // the real neck turn behind the view
  game.update(DT, input);
  captureEvents();
  recordFrame();
}

// ---- 4) result + achievements
const run = {
  score: game.score,
  kills: game.kills,
  comboMax: game.comboMax,
  level: game.level,
  time: game.timeAlive,
  pulses: game.pulses,
  heals: game.healsGained,
  hitsTaken: game.breaches,
};
const life = mergeLifetime(emptyLifetime(), run);
const fresh = evaluate(run, life, PRE_UNLOCKED);
const medalIds = [...PRE_UNLOCKED, ...fresh.map((m) => m.id)];
const medalNames = fresh.map((m) => m.name);
if (medalIds.length) audioEvent('medal');
for (let i = 0; i < Math.round(OVER_SECONDS * FPS); i += 1) {
  game.update(DT, { look: { yaw: 0, pitch: 0, roll: 0 } });
  recordFrame({ rankText: '本地成绩 · 登录后上榜', newMedals: medalNames.slice(0, 3) });
}

// ---- 5) medal wall
const medalView = medalSummary(medalIds);
for (let i = 0; i < Math.round(MEDALS_SECONDS * FPS); i += 1) recordFrame({ medals: medalView });

const stats = {
  frames: frameIndex,
  fps: FPS,
  seconds: Number((frameIndex / FPS).toFixed(2)),
  phase: game.phase,
  score: game.score,
  kills: game.kills,
  comboMax: game.comboMax,
  wave: game.level,
  held: Math.round(game.timeAlive),
  heals: game.healsGained,
  pulses: game.pulses,
  hearts: game.hearts,
  newMedals: medalNames,
};

if (!DRY) {
  const payload = Buffer.from(lines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(new URL('../output/frames.jsonl.gz', import.meta.url), zlib.gzipSync(payload, { level: 6 }));
  fs.writeFileSync(new URL('../output/meta.json', import.meta.url), JSON.stringify({
    width: view.width, height: view.height, fps: FPS, palette: recorder.palette, stats, audio,
  }, null, 2));
  console.log(`recorded ${stats.frames} frames (${stats.seconds}s), ${(payload.length / 1048576).toFixed(1)} MB raw`);
}
console.log(JSON.stringify(stats));
