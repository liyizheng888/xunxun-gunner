// Account authorization. Rokid exposes it through the host `open` module:
//   import { createOpenAPI } from 'open'
//   api.auth.checkUserAuth()  -> { data: { checkResult, msg } }
//   api.account.getProfile()  -> { accountId, userName, headIcon, mobile, code, notification }
// The `code` is a 5-minute, one-time ticket that the *game server* exchanges for
// a trusted session via checkAccountCode (developerSk stays on the server).
// Per the Rokid docs it must never be cached or reused, so it lives only in
// memory until it is exchanged, and the phone number is never stored.
// Users grant access in the Rokid AI App: 主页 → 推荐设置 → 三方服务授权;
// the developer enables "Rokid 账号信息" under AIUI Studio → 构建与提审 → 权限依赖.
//
// On desktop preview / hosts without OpenAPI we fall back to a local guest id.

const STORAGE_KEY = 'railgunner.auth.profile';

function memoryStorage() {
  const map = new Map();
  return { get: (k) => map.get(k) ?? null, set: (k, v) => map.set(k, v), remove: (k) => map.delete(k) };
}

function randomId() {
  return `local-${Math.random().toString(36).slice(2, 10)}`;
}

export function createAuth(storage = memoryStorage()) {
  let openModule;
  const state = { profile: null, provider: 'guest', message: '', loading: false };

  function load() {
    try {
      const raw = storage.get(STORAGE_KEY);
      if (raw) {
        state.profile = JSON.parse(raw);
        state.provider = state.profile.provider || 'guest';
      }
    } catch { /* ignore corrupt cache */ }
    return state;
  }

  function save(profile) {
    state.profile = profile;
    state.provider = profile.provider;
    // persist only what the home screen shows; never the one-time code or phone
    const keep = { accountId: profile.accountId, userName: profile.userName, headIcon: profile.headIcon, provider: profile.provider };
    try { storage.set(STORAGE_KEY, JSON.stringify(keep)); } catch { /* storage full */ }
    return profile;
  }

  /** Turn host errors into something a player can act on. */
  function explain(err) {
    const msg = String((err && (err.message || err.msg)) || err || '');
    if (/票据失效|ticket/i.test(msg)) return 'Rokid 登录已失效，请在手机 Rokid AI App 重新登录';
    if (/签约|未授权|auth/i.test(msg)) return '请在 Rokid AI App → 推荐设置 → 三方服务授权 中授权';
    return msg.slice(0, 40) || '账号授权失败';
  }

  async function loadOpenAPI() {
    if (openModule !== undefined) return openModule;
    try {
      openModule = await import('open');
    } catch {
      openModule = null; // desktop preview has no host module
    }
    return openModule;
  }

  async function login() {
    state.loading = true;
    state.message = '';
    try {
      const mod = await loadOpenAPI();
      if (!mod || typeof mod.createOpenAPI !== 'function') {
        const profile = save({
          accountId: randomId(),
          userName: '本地玩家',
          headIcon: '',
          code: null,
          notification: null,
          provider: 'local',
        });
        state.message = '本地模式：未连接 Rokid 账号，成绩只保存在本机';
        return profile;
      }
      const api = await mod.createOpenAPI();
      // informational only: the docs say not to treat a failed check as a hard gate
      try { const res = await api.auth.checkUserAuth(); state.authorized = !!res?.data?.checkResult; } catch { state.authorized = false; }
      let profile;
      try { profile = await api.account.getProfile(); } catch (err) { throw new Error(explain(err)); }
      if (!profile || !profile.accountId) {
        throw new Error(profile?.notification ? String(profile.notification) : '请在 Rokid AI App → 推荐设置 → 三方服务授权 中授权');
      }
      const clean = save({
        accountId: String(profile?.accountId || ''),
        userName: String(profile?.userName || '玩家'),
        headIcon: String(profile?.headIcon || ''),
        code: profile?.code || null,
        notification: profile?.notification || null,
        provider: 'rokid',
      });
      // without a code the server can't verify the account: show the host's hint
      state.message = clean.notification ? String(clean.notification)
        : (!clean.code ? '已读取账号 · 完成三方服务授权后才能上榜' : '');
      return clean;
    } finally {
      state.loading = false;
    }
  }

  function logout() {
    state.profile = null;
    state.provider = 'guest';
    state.message = '';
    try { storage.remove(STORAGE_KEY); } catch { /* ignore */ }
  }

  return { state, load, login, logout, explain };
}
