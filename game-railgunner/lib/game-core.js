// Front-line defence game core — 3DoF native, no DOM, no host APIs.
//
// The player stands still. Enemies come in from a comfortable arc straight
// ahead (±30° at most: the commonly cited comfortable head-turn range, well
// inside the ~55° maximum), so the whole battlefield fits in the view when
// looking forward and aiming needs only small head turns. Turning the head
// aims; the gun fires on its own. Kills charge a pulse (temple tap). Hearts:
// an enemy that reaches the ring costs one, kill milestones give them back.
// XP: kills give XP; each level-up freezes the run and offers three skills
// (see skills.js). The level cap is 20.
//
// Polar layout: an enemy has an angle `a` (0 = straight ahead, + = right) and
// a distance `d` from the player. x/y/z are recomputed every update so the
// renderer and the projection helpers can keep using world coordinates.

import { cameraBasis, clamp, createView, lookAt, project, wrapAngle } from './math3d.js';
import { MAX_XP_LEVEL, SKILL_VALUES, XP_BY_KIND, rollOptions, xpToNext } from './skills.js';
import { CARD_LAYOUT, layoutOnScreen, pickUnderCrosshair } from './gaze.js';

export const VIEW = createView(480, 352, 55);

export const DEG = Math.PI / 180;
export const ARC_MAX = 30 * DEG;           // full play arc: ±30° = 60°, comfortable neck range
export const NECK_LIMIT = 40 * DEG;        // looking further off-centre than this for long shows a hint
export const NECK_HINT_AFTER = 1.5;        // seconds
export const DEFENSE_R = 2.4;              // the ring around the player
export const SPAWN_D = [26, 32];           // enemies appear this far out
export const PULSE_R = 14;                 // pulse destroys everything inside
export const PULSE_OUTER_R = 22;           // and damages everything inside this
export const ASSIST_PX = 11;
export const START_HEARTS = 3;
export const MAX_HEARTS = 5;
export const FIRE_COOLDOWN = 0.18;
export const LEVEL_SECONDS = 30;
export const FIRST_HEAL = 20;              // kills for the first heart back
export const HEAL_GAP_STEP = 5;            // each later milestone needs 5 more

export const KINDS = {
  drone: { r: 0.42, hp: 1, score: 10, speed: 2.8, charge: 0.03, air: true },
  barrel: { r: 0.5, hp: 1, score: 30, speed: 2.4, charge: 0.03 },
  blocker: { r: 0.62, hp: 2, score: 15, speed: 2.2, charge: 0.045 },
  armor: { r: 0.5, hp: 3, score: 25, speed: 1.5, charge: 0.06 },
};

// Height bands: drones fly above the horizon, ground units sit on the plaza.
// (sized for the monster models: the strider's feet and the bulwark's hover
// ring sit on the plaza)
const Y_BY_KIND = {
  drone: [0.7, 1.6],
  armor: [-0.3, -0.26],
  barrel: [-0.5, -0.3],
  blocker: [-0.28, -0.2],
};

/** The arc that can spawn enemies widens over the first levels. */
export function arcForLevel(level) {
  if (level <= 1) return 16 * DEG;
  if (level === 2) return 23 * DEG;
  return ARC_MAX;
}

function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, table) {
  const total = table.reduce((sum, row) => sum + row[1], 0);
  let roll = rng() * total;
  for (const [kind, weight] of table) {
    roll -= weight;
    if (roll <= 0) return kind;
  }
  return table[0][0];
}

const spawnTable = (level) => {
  if (level <= 1) return [['drone', 10]];
  if (level === 2) return [['drone', 10], ['barrel', 3.5]];
  if (level === 3) return [['drone', 9], ['barrel', 4], ['blocker', 3.5]];
  return [['drone', 9], ['barrel', 4], ['blocker', 3 + level * 0.6], ['armor', 2 + level]];
};

export function createGame(options = {}) {
  const rng = makeRng(options.seed ?? 1);
  const view = options.view ?? VIEW;
  const timeLimit = options.timeLimit ?? 0;
  const levelUps = options.levelUps !== false; // tests of the base rules can turn level-ups off

  const game = {
    phase: 'ready', // ready | playing | over
    view,
    rng,
    t: 0,
    level: 1,
    arc: arcForLevel(1),
    score: 0,
    best: options.best ?? 0,
    combo: 0,
    comboMax: 0,
    hearts: START_HEARTS,
    healsGained: 0,
    nextHealAt: FIRST_HEAL,
    healGap: FIRST_HEAL,
    invuln: 0,
    hurtFlash: 0,
    healFlash: 0,
    charge: 0,
    pulseReady: false,
    pulses: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    lean: 0, // kept at 0: the player cannot strafe in this mode
    neckStrain: 0, // seconds spent looking far off-centre
    lock: null,    // enemy under the crosshair after the last update
    // experience
    xp: 0,
    xpLevel: 1,
    xpNext: xpToNext(1),
    skills: {},          // id -> rank
    choosing: false,     // level-up choice open: the world is frozen
    choice: null,        // { options: [id, id, id], index }
    pendingChoices: 0,
    maxHearts: MAX_HEARTS,
    basis: cameraBasis(0, 0),
    objects: [],
    effects: [],
    nextId: 1,
    spawnIn: 0,
    autoCooldown: 0,
    shots: 0,
    hits: 0,
    kills: 0,
    breaches: 0,
    timeAlive: 0,
    events: [],
  };

  // ---------- lifecycle ----------

  game.reset = () => {
    game.phase = 'ready';
    game.t = 0; game.level = 1; game.arc = arcForLevel(1);
    game.score = 0; game.combo = 0; game.comboMax = 0;
    game.hearts = START_HEARTS; game.healsGained = 0;
    game.nextHealAt = FIRST_HEAL; game.healGap = FIRST_HEAL;
    game.invuln = 0; game.hurtFlash = 0; game.healFlash = 0;
    game.charge = 0; game.pulseReady = false; game.pulses = 0;
    game.yaw = 0; game.pitch = 0; game.roll = 0; game.neckStrain = 0;
    game.objects = []; game.effects = []; game.nextId = 1; game.spawnIn = 0;
    game.autoCooldown = 0;
    game.shots = 0; game.hits = 0; game.kills = 0; game.breaches = 0; game.timeAlive = 0;
    game.events = [];
    game.xp = 0; game.xpLevel = 1; game.xpNext = xpToNext(1);
    game.skills = {}; game.choosing = false; game.choice = null; game.pendingChoices = 0;
    game.maxHearts = MAX_HEARTS;
    cameraBasis(0, 0, game.basis);
    return game;
  };

  game.drainEvents = () => {
    const out = game.events;
    game.events = [];
    return out;
  };

  game.emit = (type, data = {}) => {
    game.events.push({ type, at: game.t, ...data });
  };

  game.start = () => {
    game.reset();
    game.phase = 'playing';
    game.spawnIn = 1.6; // short grace period before the first enemy
    return game;
  };

  game.restart = () => {
    const best = Math.max(game.best, game.score);
    game.start();
    game.best = best;
    return game;
  };

  // ---------- skills ----------

  const rank = (id) => game.skills[id] || 0;
  const fireCooldown = () => FIRE_COOLDOWN * (1 - SKILL_VALUES.rapid) ** rank('rapid');
  const shotDamage = () => 1 + rank('heavy') * SKILL_VALUES.heavy;
  game.assistPx = () => ASSIST_PX + rank('magnet') * SKILL_VALUES.magnet;
  game.pulseRadius = () => PULSE_R + rank('wide') * SKILL_VALUES.wide;
  const comboCap = () => 20 + rank('focus') * SKILL_VALUES.focus;

  const openChoice = () => {
    if (game.choosing || game.pendingChoices <= 0 || game.phase !== 'playing') return;
    game.choosing = true;
    // cards are placed in space around where the player is looking
    game.choice = { options: rollOptions(game.rng, game.skills, 3), index: 1, hover: 1, anchor: { yaw: game.yaw, pitch: game.pitch } };
    game.emit('levelup', { level: game.xpLevel - game.pendingChoices + 1, options: game.choice.options });
  };

  const gainXp = (amount) => {
    if (!levelUps) return;
    if (game.xpLevel >= MAX_XP_LEVEL) { game.score += amount * 5; return; }
    game.xp += amount;
    while (game.xp >= game.xpNext && game.xpLevel < MAX_XP_LEVEL) {
      game.xp -= game.xpNext;
      game.xpLevel += 1;
      game.xpNext = xpToNext(game.xpLevel);
      game.pendingChoices += 1;
      if (game.xpLevel >= MAX_XP_LEVEL) { game.xp = 0; addEffect('banner', 0, 0, 0, { text: '等级已满 Lv 20', life: 1.4 }); }
    }
  };

  const healOne = () => {
    if (game.hearts < game.maxHearts) {
      game.hearts += 1;
      game.healFlash = 0.9;
      game.emit('heal', { hearts: game.hearts });
      return true;
    }
    return false;
  };

  /** Screen rectangles of the level-up cards (shared with the renderer). */
  game.cardRects = () => (game.choice ? layoutOnScreen(CARD_LAYOUT, game.choice.anchor, game.view, game.basis) : []);

  // the card under the crosshair becomes the highlighted one
  const updateCardHover = () => {
    if (!game.choice) return;
    const hit = pickUnderCrosshair(game.cardRects(), game.view);
    // the crosshair takes over only when it moves onto a different card, so a
    // swipe's choice sticks until the player aims somewhere new
    if (hit >= 0 && hit !== game.choice.hover && hit !== game.choice.index) {
      game.choice.index = hit;
      game.emit('hover', { index: hit });
    }
    game.choice.hover = hit;
  };

  /** Move the highlight on the level-up cards. */
  game.moveChoice = (dir) => {
    if (!game.choosing) return;
    const n = game.choice.options.length;
    game.choice.index = (game.choice.index + (dir < 0 ? -1 : 1) + n) % n;
  };

  /** Take the highlighted (or given) skill and resume. */
  game.chooseSkill = (index = game.choice ? game.choice.index : 0) => {
    if (!game.choosing) return null;
    const id = game.choice.options[index];
    if (id === 'supply') {
      if (!healOne()) game.score += 300;
    } else {
      game.skills[id] = rank(id) + 1;
      if (id === 'vital') { game.maxHearts = MAX_HEARTS + rank('vital'); healOne(); }
      if (id === 'regen') {
        healOne();
        game.nextHealAt = Math.max(game.kills + 5, game.nextHealAt - SKILL_VALUES.regen);
      }
    }
    game.pendingChoices -= 1;
    game.choosing = false;
    game.choice = null;
    game.invuln = Math.max(game.invuln, 1.0); // a moment to re-aim after the pause
    game.emit('skill', { id, rank: rank(id) });
    if (game.pendingChoices > 0) openChoice();
    return id;
  };

  // ---------- aiming ----------

  /**
   * Head input in radians. Yaw follows the head all the way round (nothing
   * spawns outside the front arc), so the world never "sticks" to the head.
   */
  game.setLook = (look = {}) => {
    game.yaw = wrapAngle(look.yaw ?? game.yaw);
    game.pitch = clamp(look.pitch ?? game.pitch, -0.95, 0.95);
    game.roll = clamp(look.roll ?? game.roll, -1.2, 1.2);
  };

  game.lookAt = (point) => {
    const l = lookAt(point);
    game.setLook(l);
    return l;
  };

  /** Angle of an object relative to where the player is looking (+ = to the right). */
  game.relativeAngle = (o) => wrapAngle(o.a - game.yaw);

  /**
   * How far to turn to face an object, going through the front arc rather
   * than round the back (+ = turn right). Used for the edge arrows and for
   * left/right warnings.
   */
  game.turnAngle = (o) => o.a - game.yaw;

  /** Nearest shootable enemy under the crosshair, or null. */
  game.targetUnderCrosshair = (assistPx = ASSIST_PX) => {
    let best = null;
    for (const o of game.objects) {
      if (!o.alive) continue;
      const p = project([o.x, o.y, o.z], view, game.basis, 0, game.roll * 0.2);
      if (!p) continue;
      const radius = o.r * p.scale + assistPx + (o.kind === 'drone' ? 3 : 0);
      const d = Math.hypot(p.x - view.cx, p.y - view.cy);
      if (d <= radius && (!best || p.z < best.z)) best = { object: o, screen: p, distance: d };
    }
    return best;
  };

  // ---------- spawning ----------

  const place = (o) => {
    o.x = o.d * Math.sin(o.a);
    o.z = o.d * Math.cos(o.a);
    if (KINDS[o.kind].air) {
      // drones dive as they close in, so the last seconds sit near eye level
      o.y = o.baseY * clamp((o.d - DEFENSE_R) / 22, 0.22, 1);
    } else {
      o.y = o.baseY;
    }
  };

  game.spawn = (spec = {}) => {
    const kind = spec.kind ?? 'drone';
    const def = KINDS[kind];
    const yRange = Y_BY_KIND[kind];
    const o = {
      id: game.nextId++,
      kind,
      a: spec.a ?? 0,
      d: spec.d ?? SPAWN_D[0],
      baseY: spec.y ?? (yRange[0] + game.rng() * (yRange[1] - yRange[0])),
      r: spec.r ?? def.r,
      hp: spec.hp ?? def.hp,
      maxHp: spec.hp ?? def.hp,
      speed: spec.speed ?? def.speed,
      alive: true,
      warned: false,
      bornAt: game.t,
      flash: 0,
      phase: game.rng() * Math.PI * 2,
      x: 0, y: 0, z: 0,
    };
    place(o);
    game.objects.push(o);
    return o;
  };

  /** Pick an angle inside the current arc that is not on top of another enemy. */
  const findAngle = () => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const a = (game.rng() * 2 - 1) * game.arc;
      let clear = true;
      for (const o of game.objects) {
        if (!o.alive) continue;
        if (Math.abs(wrapAngle(o.a - a)) < 5 * DEG && o.d > SPAWN_D[0] - 6) { clear = false; break; }
      }
      if (clear) return a;
    }
    return null;
  };

  const maxAlive = () => Math.min(16, 3 + Math.ceil(game.level * 0.9));
  const spawnInterval = () => Math.max(0.24, 1.6 * 0.85 ** (game.level - 1));
  const speedMul = () => Math.min(2.6, 1 + 0.1 * (game.level - 1));

  const autoSpawn = () => {
    const alive = game.objects.filter((o) => o.alive).length;
    if (alive >= maxAlive()) return null;
    const a = findAngle();
    if (a === null) return null;
    const kind = pick(game.rng, spawnTable(game.level));
    return game.spawn({
      kind,
      a,
      d: SPAWN_D[0] + game.rng() * (SPAWN_D[1] - SPAWN_D[0]),
      // every 3 waves all monsters get +1 HP, so skills never trivialise late waves
      hp: KINDS[kind].hp + (kind === 'armor' && game.level >= 6 ? 1 : 0) + Math.floor((game.level - 1) / 3),
      speed: KINDS[kind].speed * speedMul(),
    });
  };

  // ---------- scoring, hearts, charge ----------

  const addEffect = (type, x, y, z, extra = {}) => {
    game.effects.push({ type, x, y, z, life: extra.life ?? 0.5, maxLife: extra.life ?? 0.5, ...extra });
  };

  const checkHeal = () => {
    while (game.kills >= game.nextHealAt) {
      if (game.hearts < game.maxHearts) {
        game.hearts += 1;
        game.healsGained += 1;
        game.healFlash = 0.9;
        game.emit('heal', { hearts: game.hearts });
        addEffect('banner', 0, 0, 0, { text: '生命 +1', life: 1.1 });
      } else {
        game.score += 200;
        game.emit('healBonus', { score: 200 });
        addEffect('banner', 0, 0, 0, { text: '生命已满 +200', life: 1.1 });
      }
      game.healGap += HEAL_GAP_STEP;
      game.nextHealAt += Math.max(10, game.healGap - rank('regen') * SKILL_VALUES.regen);
    }
  };

  const addCharge = (amount) => {
    const wasReady = game.pulseReady;
    game.charge = Math.min(1, game.charge + amount * (1 + rank('charger') * SKILL_VALUES.charger));
    game.pulseReady = game.charge >= 1;
    if (game.pulseReady && !wasReady) game.emit('pulseReady');
  };

  const kill = (o, chainDepth = 0, cause = 'shot') => {
    if (!o.alive) return;
    o.alive = false;
    o.deadAt = game.t;
    const mult = 1 + Math.min(game.combo, comboCap()) * 0.1;
    const gain = Math.round(KINDS[o.kind].score * mult);
    game.score += gain;
    game.kills += 1;
    game.combo += 1;
    game.comboMax = Math.max(game.comboMax, game.combo);
    if (cause !== 'pulse') addCharge(KINDS[o.kind].charge);
    gainXp(XP_BY_KIND[o.kind] || 1);
    addEffect('kill', o.x, o.y, o.z, { gain, kind: o.kind });
    game.emit('kill', { kind: o.kind, combo: game.combo, cause });
    if (game.combo % 10 === 0) {
      addEffect('banner', 0, 0, 0, { text: `连击 ${game.combo}`, life: 0.9 });
      game.emit('combo', { combo: game.combo });
    }
    if (o.kind === 'barrel') {
      addEffect('boom', o.x, o.y, o.z, { life: 0.6 });
      game.emit('boom');
      if (chainDepth < 3) {
        for (const other of game.objects) {
          if (other === o || !other.alive) continue;
          if (Math.hypot(other.x - o.x, other.z - o.z) < 2.6) kill(other, chainDepth + 1, 'chain');
        }
      }
    }
    // splash: a small blast on shot kills (never from another blast)
    if (rank('splash') && cause === 'shot') {
      const r = 1.0 + rank('splash') * SKILL_VALUES.splash;
      addEffect('splash', o.x, o.y, o.z, { life: 0.35, r });
      for (const other of game.objects) {
        if (other === o || !other.alive) continue;
        if (Math.hypot(other.x - o.x, other.z - o.z) < r) damage(other, 1, 'splash');
      }
    }
    checkHeal();
  };

  const damage = (o, amount, cause = 'shot') => {
    o.hp -= amount;
    o.flash = 0.12;
    if (o.hp <= 0) kill(o, 0, cause);
  };

  const breach = (o) => {
    o.alive = false;
    o.deadAt = game.t;
    o.breached = true;
    game.breaches += 1;
    addEffect('breach', o.x, o.y, o.z, { life: 0.5 });
    if (game.invuln > 0) return;
    game.hearts -= 1;
    game.combo = rank('focus') ? Math.floor(game.combo / 2) : 0;
    game.invuln = 1.0;
    game.hurtFlash = 0.7;
    game.emit('hurt', { hearts: game.hearts, side: Math.sign(game.turnAngle(o)) });
    if (game.hearts <= 0) {
      game.hearts = 0;
      game.phase = 'over';
      game.best = Math.max(game.best, game.score);
      game.emit('over', { score: game.score });
    }
  };

  // ---------- weapons ----------

  const autoFire = () => {
    const found = game.lock;
    if (!found) {
      game.autoCooldown = 0.06; // cheap re-check while sweeping
      return false;
    }
    game.autoCooldown = fireCooldown();
    game.shots += 1;
    game.hits += 1;
    game.emit('shot');
    const target = found.object;
    addEffect('shot', target.x, target.y, target.z, { life: 0.12 });
    // chain arc: maybe also zap the nearest other enemy within 6 m
    if (rank('chain') && game.rng() < rank('chain') * SKILL_VALUES.chain) {
      let near = null, nd = 6;
      for (const other of game.objects) {
        if (other === target || !other.alive) continue;
        const dd = Math.hypot(other.x - target.x, other.z - target.z);
        if (dd < nd) { nd = dd; near = other; }
      }
      if (near) {
        addEffect('zap', target.x, target.y, target.z, { life: 0.2, x2: near.x, y2: near.y, z2: near.z });
        damage(near, 1, 'chain');
      }
    }
    damage(target, shotDamage());
    return true;
  };

  /** All-round pulse: destroys every enemy near the player, in every direction. */
  game.pulse = () => {
    if (game.phase !== 'playing' || !game.pulseReady) return false;
    game.charge = 0;
    game.pulseReady = false;
    game.pulses += 1;
    game.invuln = Math.max(game.invuln, 0.5);
    let destroyed = 0;
    for (const o of [...game.objects]) {
      if (!o.alive) continue;
      if (o.d <= game.pulseRadius()) { kill(o, 0, 'pulse'); destroyed += 1; } else if (o.d <= PULSE_OUTER_R + rank('wide') * 3) damage(o, 2, 'pulse');
    }
    addEffect('pulse', 0, -1.06, 0, { life: 0.8, r: game.pulseRadius() });
    game.emit('pulse', { destroyed });
    openChoice();
    return true;
  };

  // ---------- update ----------

  game.update = (dtRaw, input = {}) => {
    const dt = clamp(Number.isFinite(dtRaw) ? dtRaw : 0, 0, 0.1);
    game.t += dt;

    for (const e of game.effects) e.life -= dt;
    game.effects = game.effects.filter((e) => e.life > 0);
    game.invuln = Math.max(0, game.invuln - dt);
    game.hurtFlash = Math.max(0, game.hurtFlash - dt);
    game.healFlash = Math.max(0, game.healFlash - dt);
    game.autoCooldown = Math.max(0, game.autoCooldown - dt);

    // the head always steers the camera (home, cards, result), even when the world waits
    if (input.look) game.setLook(input.look);
    cameraBasis(game.yaw, game.pitch, game.basis);

    if (game.phase !== 'playing') return game;
    if (game.choosing) { updateCardHover(); return game; } // level-up: the world waits, the crosshair picks

    game.timeAlive += dt;
    if (timeLimit && game.timeAlive >= timeLimit) {
      game.phase = 'over';
      game.best = Math.max(game.best, game.score);
      game.emit('over', { score: game.score, timed: true });
      return game;
    }
    // neck comfort is about the real head angle, not the gain-scaled view
    const head = Number.isFinite(input.headYaw) ? input.headYaw : game.yaw;
    game.neckStrain = Math.abs(head) > NECK_LIMIT ? game.neckStrain + dt : 0;

    const nextLevel = 1 + Math.floor(game.timeAlive / LEVEL_SECONDS);
    if (nextLevel !== game.level) {
      const widened = arcForLevel(nextLevel) > game.arc + 1e-9;
      game.level = nextLevel;
      game.arc = arcForLevel(nextLevel);
      game.emit('level', { level: nextLevel, widened });
      addEffect('banner', 0, 0, 0, {
        text: widened ? `第 ${nextLevel} 波 · 正面 ${Math.round((game.arc * 2) / DEG)}°` : `第 ${nextLevel} 波`,
        life: 1.6,
      });
    }

    game.spawnIn -= dt;
    if (game.spawnIn <= 0) {
      autoSpawn();
      game.spawnIn = spawnInterval() * (0.8 + game.rng() * 0.4);
      if (game.level >= 5 && game.rng() < 0.25) game.spawnIn *= 0.55; // occasional pair
    }

    for (const o of game.objects) {
      if (o.flash > 0) o.flash = Math.max(0, o.flash - dt);
      if (!o.alive) continue;
      const slowed = rank('slow') && o.d < 9 ? 1 - rank('slow') * SKILL_VALUES.slow : 1;
      o.d -= o.speed * slowed * dt;
      if (KINDS[o.kind].air) {
        // moths swoop side to side, but never leave the comfortable arc
        o.a = clamp(o.a + Math.sin(game.t * 1.6 + o.phase) * 0.16 * dt, -ARC_MAX, ARC_MAX);
      }
      place(o);
      if (!o.warned && o.d < 9 && Math.abs(game.relativeAngle(o)) > 32 * DEG) {
        o.warned = true;
        game.emit('warn', { side: Math.sign(game.turnAngle(o)), kind: o.kind });
      }
      if (o.d <= DEFENSE_R) breach(o);
      if (game.phase !== 'playing') break;
    }
    game.objects = game.objects.filter((o) => o.alive || game.t - (o.deadAt ?? game.t) < 0.3);

    // one crosshair test per update, shared by auto-fire and the renderer
    game.lock = game.phase === 'playing' ? game.targetUnderCrosshair(game.assistPx()) : null;
    if (game.phase === 'playing' && game.autoCooldown <= 0) autoFire();
    if (game.lock && !game.lock.object.alive) game.lock = null;
    if (game.pendingChoices > 0 && game.phase === 'playing') openChoice();
    return game;
  };

  // ---------- helpers for UI / tests ----------

  /** True when the player has been looking far off-centre for a while. */
  game.neckHint = () => game.phase === 'playing' && game.neckStrain > NECK_HINT_AFTER;

  /** Enemies with their angles, for edge arrows and tests. */
  game.threats = () => game.objects
    .filter((o) => o.alive)
    .map((o) => ({ id: o.id, kind: o.kind, rel: game.relativeAngle(o), turn: game.turnAngle(o), d: o.d, a: o.a }));

  game.stats = () => ({
    score: game.score,
    best: Math.max(game.best, game.score),
    combo: game.combo,
    comboMax: game.comboMax,
    hearts: game.hearts,
    level: game.level,
    accuracy: game.shots ? game.hits / game.shots : 0,
    kills: game.kills,
    time: game.timeAlive,
    pulses: game.pulses,
    healsGained: game.healsGained,
    xpLevel: game.xpLevel,
    skills: { ...game.skills },
  });

  return game;
}

export { cameraBasis, project, wrapAngle, clamp };
