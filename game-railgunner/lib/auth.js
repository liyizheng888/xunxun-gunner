// Account authorization. Rokid exposes it through the host `open` module:
//   import { createOpenAPI } from 'open'
//   api.auth.checkUserAuth()  -> { data: { checkResult, msg } }
//   api.account.getProfile()  -> { accountId, userName, headIcon, mobile, code, notification }
// The `code` is a 5-minute, one-time ticket that the *game server* exchanges for
// a trusted session via checkAccountCode (developerSk stays on the server).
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
    try { storage.set(STORAGE_KEY, JSON.stringify(profile)); } catch { /* storage full */ }
    return profile;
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
      try { await api.auth.checkUserAuth(); } catch { /* informational only */ }
      const profile = await api.account.getProfile();
      const clean = save({
        accountId: String(profile?.accountId || ''),
        userName: String(profile?.userName || '玩家'),
        headIcon: String(profile?.headIcon || ''),
        code: profile?.code || null,
        notification: profile?.notification || null,
        provider: 'rokid',
      });
      state.message = clean.notification ? String(clean.notification) : '';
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

  return { state, load, login, logout };
}
