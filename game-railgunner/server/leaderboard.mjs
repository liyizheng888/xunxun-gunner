// Reference leaderboard server for 《迅迅枪手》.
// - Rokid account ticket exchange (checkAccountCode) with developerSk on the server.
// - Signed session tokens (HMAC), best-score-per-account storage, top-N ranking.
// - Zero dependencies: node:http + node:fs.
//
// Run:
//   ROKID_DEVELOPER_SK=xxx SESSION_SECRET=long-random node server/leaderboard.mjs
// Dev (no Rokid account, desktop preview):
//   ALLOW_DEV_LOGIN=1 node server/leaderboard.mjs
//
// Endpoints:
//   POST /api/login            {accountId, code, name} -> {token, profile, dev}
//   POST /api/score            Bearer token, {score, dist, kills, mode} -> {rank, best, total}
//   GET  /api/leaderboard?mode=endless&limit=10 -> {entries, me, total, mode}
//   GET  /api/health

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  applyScore,
  rankRecords,
  signToken,
  verifyToken,
  sanitiseRun,
  cleanName,
  MODES,
} from './leaderboard-core.mjs';

const PORT = Number(process.env.PORT || 8787);
const DATA_FILE = process.env.DATA_FILE || path.join(path.dirname(new URL(import.meta.url).pathname), 'data.json');
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DEVELOPER_SK = process.env.ROKID_DEVELOPER_SK || '';
const ALLOW_DEV_LOGIN = process.env.ALLOW_DEV_LOGIN === '1';
const CHECK_URL = 'https://rcs.rokid.com/metis/openApi/v1/checkAccountCode';

if (!process.env.SESSION_SECRET) {
  console.warn('[leaderboard] SESSION_SECRET 未设置，使用随机密钥（重启后所有 token 失效）');
}

// ---------------------------------------------------------------- storage --

function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return { records: raw.records || {}, profiles: raw.profiles || {} };
  } catch {
    return { records: {}, profiles: {} };
  }
}

let data = loadData();

function persist() {
  const tmp = `${DATA_FILE}.tmp`;
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// --------------------------------------------------------- cloud profile --

const LIFETIME_FIELDS = ['runs', 'kills', 'bestScore', 'bestCombo', 'pulses', 'timePlayed'];
const LIMITS = { runs: 1_000_000, kills: 10_000_000, bestScore: 10_000_000, bestCombo: 1_000_000, pulses: 1_000_000, timePlayed: 1_000_000_000 };

function emptyLifetime() {
  return { runs: 0, kills: 0, bestScore: 0, bestCombo: 0, pulses: 0, timePlayed: 0 };
}

function normaliseLifetime(src) {
  const life = emptyLifetime();
  for (const k of LIFETIME_FIELDS) {
    const v = Math.round(Number(src?.[k]) || 0);
    life[k] = Math.min(LIMITS[k], Math.max(0, v));
  }
  return life;
}

function normaliseMedals(src) {
  if (!Array.isArray(src)) return [];
  const out = [];
  for (const raw of src) {
    const id = String(raw || '').slice(0, 32);
    if (!/^[a-z0-9_]+$/.test(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= 64) break;
  }
  return out;
}

function normaliseProfile(entry) {
  return {
    name: cleanName(entry?.name, '玩家'),
    updatedAt: Number(entry?.updatedAt) || 0,
    best: Math.min(10_000_000, Math.max(0, Math.round(Number(entry?.best) || 0))),
    medals: normaliseMedals(entry?.medals),
    lifetime: normaliseLifetime(entry?.lifetime),
  };
}

function mergeProfile(existing, incoming) {
  const a = normaliseProfile(existing);
  const b = normaliseProfile(incoming);
  const medals = [...a.medals];
  for (const id of b.medals) if (!medals.includes(id)) medals.push(id);
  const lifetime = emptyLifetime();
  for (const k of LIFETIME_FIELDS) lifetime[k] = Math.max(a.lifetime[k], b.lifetime[k]);
  return {
    name: b.name || a.name,
    updatedAt: Date.now(),
    best: Math.max(a.best, b.best),
    medals,
    lifetime,
  };
}

// ------------------------------------------------------------ rate limit --

const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 40;
}

// ------------------------------------------------------- Rokid account -----

async function checkRokidCode(accountId, code) {
  if (!DEVELOPER_SK) return { ok: false, error: 'server 未配置 ROKID_DEVELOPER_SK' };
  if (!code) return { ok: false, error: '缺少一次性授权码，请在眼镜上完成账号授权' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(CHECK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, code, developerSk: DEVELOPER_SK }),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (body.code !== 1) return { ok: false, error: body.msg || '账号校验失败' };
    if (!body.data?.checkResult) return { ok: false, error: body.data?.msg ? '账号校验未通过' : '账号校验未通过' };
    return { ok: true, mobile: body.data.mobile || null };
  } catch (err) {
    return { ok: false, error: `账号校验请求失败：${err.message}` };
  } finally {
    clearTimeout(timer);
  }
}

// --------------------------------------------------------------- helpers ---

function send(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    ...headers,
  });
  res.end(body);
}

function readBody(req, limit = 32_768) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

function bearer(req) {
  const raw = req.headers.authorization || '';
  return raw.startsWith('Bearer ') ? raw.slice(7) : '';
}

// ---------------------------------------------------------------- routes ---

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const ip = req.socket.remoteAddress || 'unknown';

  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (rateLimited(ip)) return send(res, 429, { error: '请求过于频繁，请稍后再试' });

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return send(res, 200, { ok: true, rokid: !!DEVELOPER_SK, devLogin: ALLOW_DEV_LOGIN, modes: [...MODES] });
  }

  if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
    const mode = MODES.has(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'endless';
    let accountId = null;
    const token = bearer(req);
    if (token) accountId = verifyToken(token, SECRET);
    const limit = Math.max(1, Math.min(20, Number(url.searchParams.get('limit')) || 10));
    return send(res, 200, { mode, ...rankRecords(data.records, { mode, limit, accountId }) });
  }

  if (req.method === 'POST' && url.pathname === '/api/login') {
    let body;
    try { body = await readBody(req); } catch (err) { return send(res, 400, { error: err.message }); }
    const accountId = String(body.accountId || '').slice(0, 64);
    if (!accountId) return send(res, 400, { error: '缺少 accountId' });

    let dev = false;
    if (body.provider === 'local') {
      if (!ALLOW_DEV_LOGIN) return send(res, 401, { error: '服务器未开启本地登录（ALLOW_DEV_LOGIN=1）' });
      dev = true;
    } else {
      const check = await checkRokidCode(accountId, body.code);
      if (!check.ok) return send(res, 401, { error: check.error });
    }

    const name = cleanName(body.name, '玩家');
    const prev = normaliseProfile(data.profiles[accountId]);
    data.profiles[accountId] = { ...prev, name, updatedAt: Date.now() };
    persist();
    const token = signToken(accountId, SECRET);
    return send(res, 200, { token, dev, profile: { accountId, name, cloud: normaliseProfile(data.profiles[accountId]) } });
  }

  if (req.method === 'POST' && url.pathname === '/api/score') {
    const accountId = verifyToken(bearer(req), SECRET);
    if (!accountId) return send(res, 401, { error: '登录已失效，请重新授权' });
    let body;
    try { body = await readBody(req); } catch (err) { return send(res, 400, { error: err.message }); }
    const check = sanitiseRun(body);
    if (!check.ok) return send(res, 400, { error: check.error });

    const name = data.profiles[accountId]?.name || '玩家';
    data.records = applyScore(data.records, { accountId, name, run: check.run });
    const prof = normaliseProfile(data.profiles[accountId]);
    prof.name = name;
    prof.best = Math.max(prof.best, check.run.score || 0);
    prof.lifetime.bestScore = Math.max(prof.lifetime.bestScore, check.run.score || 0);
    prof.updatedAt = Date.now();
    data.profiles[accountId] = prof;
    persist();
    const ranked = rankRecords(data.records, { mode: check.run.mode, limit: 10, accountId });
    const row = Object.values(data.records).find((r) => r.accountId === accountId && r.mode === check.run.mode);
    return send(res, 200, {
      ok: true,
      rank: ranked.me?.rank ?? null,
      total: ranked.total,
      best: row?.score ?? null,
      entries: ranked.entries,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/profile') {
    const accountId = verifyToken(bearer(req), SECRET);
    if (!accountId) return send(res, 401, { error: '登录已失效，请重新授权' });
    const profile = normaliseProfile(data.profiles[accountId]);
    return send(res, 200, { ok: true, profile });
  }

  if (req.method === 'POST' && url.pathname === '/api/profile') {
    const accountId = verifyToken(bearer(req), SECRET);
    if (!accountId) return send(res, 401, { error: '登录已失效，请重新授权' });
    let body;
    try { body = await readBody(req); } catch (err) { return send(res, 400, { error: err.message }); }
    const merged = mergeProfile(data.profiles[accountId], {
      name: data.profiles[accountId]?.name,
      best: body.best,
      medals: body.medals,
      lifetime: body.lifetime,
    });
    data.profiles[accountId] = merged;
    persist();
    return send(res, 200, { ok: true, profile: normaliseProfile(merged) });
  }

  return send(res, 404, { error: 'not found' });
}

export function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[leaderboard]', err);
      if (!res.headersSent) send(res, 500, { error: 'server error' });
    });
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isMain) {
  createServer().listen(PORT, () => {
    console.log(`[leaderboard] listening on http://127.0.0.1:${PORT}`);
    console.log(`[leaderboard] data file: ${DATA_FILE}`);
    console.log(`[leaderboard] rokid check: ${DEVELOPER_SK ? 'enabled' : 'disabled (set ROKID_DEVELOPER_SK)'}`);
    console.log(`[leaderboard] dev login: ${ALLOW_DEV_LOGIN ? 'enabled' : 'disabled'}`);
  });
}
