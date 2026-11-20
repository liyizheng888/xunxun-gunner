// Sprite metadata for the headless tools: id + PNG dimensions, keyed like the
// renderer expects (game kind + medal_<achievementId>).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const SPRITE_DIR = path.join(ROOT, 'assets/sprites');
const MEDALS = ['first_run', 'kills_20', 'kills_50', 'combo_20', 'combo_40', 'survive_90',
  'score_5000', 'overdrive_3', 'flawless_20', 'accuracy_90', 'level_5', 'runs_20'];
const KIND_MAP = {
  drone: 'enemy_drone',
  armor: 'enemy_armor',
  barrel: 'enemy_barrel',
  blocker: 'enemy_blocker',
  boss: 'boss_mothership',
  pickup: 'pickup_shield',
  pickup_score: 'pickup_score',
};

function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.length < 24 || b.toString('ascii', 1, 4) !== 'PNG') return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

export function loadSpritesMeta() {
  const out = {};
  for (const [kind, id] of Object.entries(KIND_MAP)) {
    const file = path.join(SPRITE_DIR, `${id}.png`);
    if (!fs.existsSync(file)) continue;
    const size = pngSize(file);
    if (!size) continue;
    out[kind] = { id, w: size.w, h: size.h };
  }
  for (const medal of MEDALS) {
    const id = `medal_${medal}`;
    const file = path.join(SPRITE_DIR, `${id}.png`);
    if (!fs.existsSync(file)) continue;
    const size = pngSize(file);
    if (size) out[id] = { id, w: size.w, h: size.h };
  }
  return out;
}
