// Leaderboard client: offline-first. Always keeps a local board; when an
// endpoint is configured it logs in with the Rokid account ticket and syncs.
// There is no official Rokid leaderboard API — this talks to your own server
// (see server/leaderboard.mjs).

const TOKEN_KEY = 'railgunner.lb.token';
const LOCAL_KEY = 'railgunner.lb.local';

function memoryStorage() {
  const map = new Map();
  return { get: (k) => map.get(k) ?? null, set: (k, v) => map.set(k, v), remove: (k) => map.delete(k) };
}

const asInt = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));

export function createLeaderboard({
  endpoint = '',
  mode = 'endless',
  storage = memoryStorage(),
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const base = String(endpoint || '').replace(/\/+$/, '');
  const online = /^https?:\/\//.test(base);
  const state = { token: null, me: null, error: '', syncing: false };

  function loadLocal() {
    try {
      const raw = storage.get(LOCAL_KEY);
      const data = raw ? JSON.parse(raw) : null;
      return Array.isArray(data) ? data : [];
    } catch { return []; }
  }

  function saveLocal(rows) {
    try { storage.set(LOCAL_KEY, JSON.stringify(rows.slice(0, 50))); } catch { /* ignore */ }
  }

  /** Keep a local personal best even when fully offline. */
  function recordLocal(run, name = '我') {
    const rows = loadLocal();
    rows.push({
      name,
      score: asInt(run.score, 10_000_000),
      dist: asInt(run.dist, 100_000),
      kills: asInt(run.kills, 100_000),
      mode: run.mode || mode,
      at: now(),
    });
    saveLocal(rows);
  }

  function localTop(limit = 10) {
    const rows = loadLocal()
      .filter((r) => (r.mode || mode) === mode)
      .sort((a, b) => b.score - a.score || b.dist - a.dist);
    const best = rows[0];
    return {
      entries: rows.slice(0, limit).map((r, i) => ({ rank: i + 1, name: r.name, score: r.score, dist: r.dist, self: true })),
      me: best ? { rank: 1, score: best.score, dist: best.dist, total: rows.length } : null,
      total: rows.length,
      offline: true,
    };
  }

  async function request(method, path, body, headers = {}) {
    if (!online) throw new Error('未配置排行榜服务器');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function loadToken() {
    try { state.token = storage.get(TOKEN_KEY) || null; } catch { state.token = null; }
    return state.token;
  }

  /** Exchange the Rokid one-time ticket for a server session. */
  async function login(profile) {
    state.error = '';
    if (!online) {
      return { online: false, message: '本地模式：未配置排行榜服务器' };
    }
    if (!profile?.accountId) throw new Error('缺少账号信息');
    const data = await request('POST', '/api/login', {
      accountId: profile.accountId,
      code: profile.code || null,
      name: profile.userName || '玩家',
      provider: profile.provider || 'local',
    });
    state.token = data.token;
    state.me = data.profile || null;
    try { storage.set(TOKEN_KEY, state.token); } catch { /* ignore */ }
    return { online: true, profile: state.me, dev: !!data.dev };
  }

  /** Submit a finished run; returns the server rank when available. */
  async function submit(run) {
    const clean = {
      score: asInt(run.score, 10_000_000),
      dist: asInt(run.dist, 100_000),
      kills: asInt(run.kills, 100_000),
      mode: run.mode || mode,
    };
    recordLocal(clean, state.me?.name || '我');
    if (!online || !state.token) return { online: false, local: true, rank: null };
    try {
      state.syncing = true;
      const data = await request('POST', '/api/score', clean, { Authorization: `Bearer ${state.token}` });
      return { online: true, rank: data.rank ?? null, best: data.best ?? null, total: data.total ?? null };
    } catch (err) {
      state.error = String(err.message || err);
      return { online: false, error: state.error, rank: null };
    } finally {
      state.syncing = false;
    }
  }

  /** Cloud profile: best score, medals and lifetime stats for this account. */
  async function fetchProfile() {
    if (!online || !state.token) return null;
    const data = await request('GET', '/api/profile', null, { Authorization: `Bearer ${state.token}` });
    return data.profile || null;
  }

  /** Merge a local snapshot into the server profile and return the merged one. */
  async function saveProfile(profile) {
    if (!online || !state.token) return null;
    const data = await request('POST', '/api/profile', {
      best: asInt(profile.best, 10_000_000),
      medals: Array.isArray(profile.medals) ? profile.medals.slice(0, 64) : [],
      lifetime: profile.lifetime || {},
    }, { Authorization: `Bearer ${state.token}` });
    return data.profile || null;
  }

  /** Top list; falls back to the local board when offline. */
  async function top(limit = 8) {
    if (online && state.token) {
      try {
        const data = await request('GET', `/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=${limit}`, null, {
          Authorization: `Bearer ${state.token}`,
        });
        return { online: true, ...data };
      } catch (err) {
        state.error = String(err.message || err);
      }
    }
    return { online: false, ...localTop(limit), error: online ? state.error : '' };
  }

  function reset() {
    state.token = null;
    state.me = null;
    state.error = '';
    try { storage.remove(TOKEN_KEY); } catch { /* ignore */ }
  }

  loadToken();
  return {
    state, online, login, submit, top, recordLocal, localTop, reset, loadToken,
    get endpoint() { return base; },
    get token() { return state.token; },
  };
}
