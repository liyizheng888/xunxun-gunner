// Headless balance check: a bot with human-like limits plays many runs.
//   node tools/balance.mjs [runs] [turnDegPerSec]
// The bot turns its head at a capped speed, reacts after a delay, has aim
// jitter, always chases the closest enemy, and pulses when 3+ enemies are
// inside pulse range or one is about to breach.

import { createGame, DEG, PULSE_R } from '../lib/game-core.js';

const RUNS = Number(process.argv[2] || 30);
const TURN = Number(process.argv[3] || 160) * DEG; // max head speed, rad/s
const REACT = 0.28; // seconds before the bot notices a new closest enemy
const NO_SKILLS = process.argv.includes('--no-skills'); // compare against the old rules
// skill preference: a sensible human order (damage/fire rate first, then safety)
const PREFER = ['rapid', 'heavy', 'splash', 'chain', 'vital', 'charger', 'wide', 'slow', 'magnet', 'regen', 'focus', 'supply'];
const DT = 1 / 30;

function play(seed) {
  const g = createGame({ seed, levelUps: !NO_SKILLS });
  g.start();
  let yaw = 0, pitch = 0, focus = null, focusSince = 0;
  let jitterT = 0, jx = 0, jy = 0;
  const rng = (() => { let a = seed * 9301 + 49297; return () => ((a = (a * 9301 + 49297) % 233280) / 233280); })();
  let pickAt = -1;
  while (g.phase === 'playing' && g.timeAlive < 900) {
    if (g.choosing) {
      // a person reads the cards for a moment, then picks by preference
      if (pickAt < 0) pickAt = g.t + 1.2;
      if (g.t >= pickAt) {
        const opts = g.choice.options;
        let best = 0;
        for (let i = 1; i < opts.length; i += 1) if (PREFER.indexOf(opts[i]) < PREFER.indexOf(opts[best])) best = i;
        g.chooseSkill(best);
        pickAt = -1;
      }
      g.update(DT, { look: { yaw, pitch, roll: 0 } });
      continue;
    }
    const alive = g.objects.filter((o) => o.alive);
    const closest = alive.sort((a, b) => a.d - b.d)[0] || null;
    if (closest && (!focus || !focus.alive || (closest.id !== focus.id && closest.d < focus.d - 3))) {
      if (g.t - focusSince > REACT) { focus = closest; focusSince = g.t; }
    }
    if (g.pulseReady && (alive.filter((o) => o.d < PULSE_R).length >= 3 || alive.some((o) => o.d < 4.5))) g.pulse();
    if (focus && focus.alive) {
      jitterT -= DT;
      if (jitterT <= 0) { jitterT = 0.25; jx = (rng() - 0.5) * 2.2 * DEG; jy = (rng() - 0.5) * 1.6 * DEG; }
      const wantYaw = focus.a + jx;
      const wantPitch = Math.atan2(focus.y, focus.d) + jy;
      const step = TURN * DT;
      // turn the way a person would: through the play arc, never through the empty rear
      yaw += Math.max(-step, Math.min(step, wantYaw - yaw));
      pitch += Math.max(-step, Math.min(step, wantPitch - pitch));
    }
    g.update(DT, { look: { yaw, pitch, roll: 0 } });
  }
  return { time: g.timeAlive, kills: g.kills, wave: g.level, heals: g.healsGained, pulses: g.pulses, score: g.score, xpLevel: g.xpLevel };
}

const results = Array.from({ length: RUNS }, (_, i) => play(1000 + i * 7));
const med = (k) => { const v = results.map((r) => r[k]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
const pct = (k, p) => { const v = results.map((r) => r[k]).sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(v.length * p))]; };
console.log(`runs=${RUNS} turn=${Math.round(TURN / DEG)}°/s`);
console.log(`survival s: p10 ${pct('time', 0.1).toFixed(0)}  median ${med('time').toFixed(0)}  p90 ${pct('time', 0.9).toFixed(0)}`);
console.log(`median kills ${med('kills')}  wave ${med('wave')}  heals ${med('heals')}  pulses ${med('pulses')}  score ${med('score')}  Lv ${med('xpLevel')} (p90 ${pct('xpLevel', 0.9)})`);
