// Experience, levels and level-up skills. Pure data + helpers; game-core.js
// owns the state and calls these.
//
// XP comes from kills (tougher monsters give more). Each level needs more XP
// than the last; the cap is Lv 20. Every level-up pauses the run and offers
// three skills; ranks stack up to each skill's max. When fewer than three
// skills can still be upgraded, "战地补给" fills the gap.

export const MAX_XP_LEVEL = 20;

/** XP per kill, by monster kind. */
export const XP_BY_KIND = { drone: 1, barrel: 2, blocker: 2, armor: 4 };

/** XP needed to go from `level` to `level + 1` (Infinity at the cap). */
export function xpToNext(level) {
  if (level >= MAX_XP_LEVEL) return Infinity;
  return Math.round(6 + 6 * Math.pow(level - 1, 1.6));
}

/** Total XP from Lv 1 to `level`. */
export function xpTotalTo(level) {
  let sum = 0;
  for (let l = 1; l < Math.min(level, MAX_XP_LEVEL); l += 1) sum += xpToNext(l);
  return sum;
}

const pct = (x) => `${Math.round(x * 100)}%`;

/**
 * Skill definitions. `desc(rank)` describes the NEXT rank the player would get.
 * Numbers live in `SKILL_VALUES` so game-core and the cards stay in sync.
 */
export const SKILL_VALUES = {
  rapid: 0.09,       // fire cooldown x(1-0.09) per rank
  heavy: 1,          // +1 damage per shot per rank
  magnet: 5,         // +5 px aim assist per rank
  charger: 0.2,      // +20% pulse charge per rank
  wide: 2.5,         // +2.5 m pulse kill radius per rank
  vital: 1,          // +1 max heart per rank (and heal 1)
  regen: 4,          // heart milestones come 4 kills sooner per rank (and heal 1)
  slow: 0.12,        // enemies inside 9 m move 12% slower per rank
  splash: 0.4,       // kill blast radius 1.0 m + 0.4 m per rank, 1 damage
  chain: 0.15,       // 15% per rank: a shot also zaps the nearest enemy within 6 m
  focus: 10,         // combo multiplier cap +10 combo per rank; a breach only halves combo
};

export const SKILLS = [
  { id: 'rapid', name: '速射', max: 4, icon: 'rapid', desc: (r) => `射速 +${pct(1 / (1 - SKILL_VALUES.rapid) ** r - 1)}` },
  { id: 'heavy', name: '重击弹', max: 1, icon: 'heavy', desc: (r) => `每发伤害 ${1 + r * SKILL_VALUES.heavy}` },
  { id: 'magnet', name: '磁吸准星', max: 3, icon: 'magnet', desc: (r) => `瞄准吸附 +${r * SKILL_VALUES.magnet}px` },
  { id: 'charger', name: '脉冲充能', max: 3, icon: 'charger', desc: (r) => `脉冲充能 +${pct(r * SKILL_VALUES.charger)}` },
  { id: 'wide', name: '脉冲扩域', max: 3, icon: 'wide', desc: (r) => `脉冲清场 ${14 + r * SKILL_VALUES.wide} 米` },
  { id: 'vital', name: '强心', max: 2, icon: 'vital', desc: (r) => `红心上限 ${5 + r} · 回复 1 颗` },
  { id: 'regen', name: '再生', max: 3, icon: 'regen', desc: (r) => `回血提前 ${r * SKILL_VALUES.regen} 杀 · 回复 1 颗` },
  { id: 'slow', name: '迟滞场', max: 3, icon: 'slow', desc: (r) => `9 米内敌人减速 ${pct(r * SKILL_VALUES.slow)}` },
  { id: 'splash', name: '溅射', max: 3, icon: 'splash', desc: (r) => `击杀爆炸 ${(1.0 + r * SKILL_VALUES.splash).toFixed(1)} 米` },
  { id: 'chain', name: '连锁电弧', max: 3, icon: 'chain', desc: (r) => `${pct(r * SKILL_VALUES.chain)} 几率电击旁边敌人` },
  { id: 'focus', name: '连击专精', max: 2, icon: 'focus', desc: (r) => `连击倍率上限 ×${(3 + r).toFixed(1)}` },
];

/** Always-available filler when fewer than three skills can be upgraded. */
export const SUPPLY = { id: 'supply', name: '战地补给', max: Infinity, icon: 'supply', desc: () => '回复 1 颗心 · 满心 +300 分' };

export const SKILL_BY_ID = Object.fromEntries([...SKILLS, SUPPLY].map((s) => [s.id, s]));

/** Three distinct options the player can still take (seeded RNG). */
export function rollOptions(rng, ranks = {}, count = 3) {
  const open = SKILLS.filter((s) => (ranks[s.id] || 0) < s.max).map((s) => s.id);
  const out = [];
  while (out.length < count && open.length) {
    const i = Math.floor(rng() * open.length);
    out.push(open.splice(i, 1)[0]);
  }
  while (out.length < count) out.push('supply');
  return out;
}

/** Card data for the level-up screen. */
export function describeOption(id, ranks = {}) {
  const s = SKILL_BY_ID[id];
  const rank = ranks[id] || 0;
  return {
    id,
    name: s.name,
    icon: s.icon,
    rank,            // ranks already owned
    max: s.max,
    text: s.desc(rank + 1),
  };
}
