// Achievements ("勋章"). Pure definitions + evaluation; storage stays in page.
// `run` is one finished game; `lifetime` is cumulative across sessions.

export const MEDALS = [
  {
    id: 'first_run', name: '初战告捷', tier: 'bronze',
    desc: '完成第一局',
    check: (run, life) => life.runs >= 1,
  },
  {
    id: 'kills_20', name: '清道夫', tier: 'bronze',
    desc: '单局击杀 20',
    check: (run) => run.kills >= 20,
  },
  {
    id: 'kills_50', name: '百步穿杨', tier: 'silver',
    desc: '单局击杀 50',
    check: (run) => run.kills >= 50,
  },
  {
    id: 'combo_20', name: '连击大师', tier: 'silver',
    desc: '单局连击 20',
    check: (run) => run.comboMax >= 20,
  },
  {
    id: 'combo_40', name: '连击宗师', tier: 'gold',
    desc: '单局连击 40',
    check: (run) => run.comboMax >= 40,
  },
  {
    id: 'survive_90', name: '坚守专家', tier: 'silver',
    desc: '单局坚守 90 秒',
    check: (run) => run.time >= 90,
  },
  {
    id: 'score_5000', name: '满分猎人', tier: 'gold',
    desc: '单局得分 5000',
    check: (run) => run.score >= 5000,
  },
  {
    id: 'pulse_3', name: '脉冲守卫', tier: 'silver',
    desc: '单局释放 3 次脉冲',
    check: (run) => run.pulses >= 3,
  },
  {
    id: 'flawless_20', name: '铁壁', tier: 'gold',
    desc: '不受伤并击杀 20',
    check: (run) => run.hitsTaken === 0 && run.kills >= 20,
  },
  {
    id: 'heal_2', name: '浴血坚守', tier: 'silver',
    desc: '单局回血 2 次',
    check: (run) => run.heals >= 2,
  },
  {
    id: 'level_5', name: '突破极限', tier: 'bronze',
    desc: '坚守到第 5 波',
    check: (run) => run.level >= 5,
  },
  {
    id: 'runs_20', name: '百战老兵', tier: 'gold',
    desc: '累计游玩 20 局',
    check: (run, life) => life.runs >= 20,
  },
];

export function emptyLifetime() {
  return { runs: 0, kills: 0, bestScore: 0, bestCombo: 0, pulses: 0, timePlayed: 0 };
}

export function mergeLifetime(prev, run) {
  const life = { ...emptyLifetime(), ...(prev || {}) };
  return {
    runs: life.runs + 1,
    kills: life.kills + Math.max(0, Math.round(run.kills || 0)),
    bestScore: Math.max(life.bestScore, Math.round(run.score || 0)),
    bestCombo: Math.max(life.bestCombo, Math.round(run.comboMax || 0)),
    pulses: (life.pulses || 0) + Math.max(0, Math.round(run.pulses || 0)),
    timePlayed: life.timePlayed + Math.max(0, Math.round(run.time || 0)),
  };
}

/** Returns newly unlocked medals (never re-awards). */
export function evaluate(run, lifetime, unlockedIds = []) {
  const owned = new Set(unlockedIds);
  const fresh = [];
  for (const medal of MEDALS) {
    if (owned.has(medal.id)) continue;
    let hit = false;
    try { hit = !!medal.check(run, lifetime); } catch { hit = false; }
    if (hit) fresh.push(medal);
  }
  return fresh;
}

export function medalSummary(unlockedIds = []) {
  const owned = new Set(unlockedIds);
  return {
    total: MEDALS.length,
    unlocked: MEDALS.filter((m) => owned.has(m.id)).length,
    items: MEDALS.map((m) => ({ ...m, unlocked: owned.has(m.id) })),
  };
}
