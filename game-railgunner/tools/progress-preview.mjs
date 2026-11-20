// Renders the first-run tutorial and the medal wall for docs/screenshots.
import fs from 'node:fs';
import { createGame } from '../lib/game-core.js';
import { draw } from '../lib/render.js';
import { RecordingContext } from './recorder.mjs';
import { createTutorial } from '../lib/tutorial.js';
import { medalSummary } from '../lib/achievements.js';
import { loadSpritesMeta } from './sprites-meta.mjs';

const game = createGame({ seed: 5 });
game.phase = 'ready';
game.dist = 640;

// tutorial: first two steps done, tap step pending
const tut = createTutorial();
tut.update({ yaw: 0.32 });
tut.update({ roll: 0.16 });

const out = (name, options) => {
  const rec = new RecordingContext();
  draw(rec, game, options);
  fs.writeFileSync(new URL(`../output/scene-${name}.json`, import.meta.url), JSON.stringify({
    width: game.view.width, height: game.view.height, phase: 'ready', ops: rec.ops,
  }));
  console.log(`${name}: ${rec.ops.length} ops`);
};

out('tutorial', { tutorial: tut.state });
out('medals', {
  medals: medalSummary(['first_run', 'kills_20', 'combo_20', 'overdrive_3', 'level_5']),
  sprites: loadSpritesMeta(),
});
