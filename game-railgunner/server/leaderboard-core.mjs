// Pure leaderboard logic: session tokens, score validation, ranking.
// No HTTP, no filesystem — node-testable.

import crypto from 'node:crypto';

export const MODES = new Set(['endless', 'challenge30', 'front60']);
export const LIMITS = { score: 10_000_000, dist: 100_000, kills: 100_000 };
export const MAX_NAME = 16;

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function hmac(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('base64url');
}

/** Signed session token: accountId + expiry, HMAC'd with the server secret. */
export function signToken(accountId, secret, ttlSeconds = 60 * 60 * 24 * 30, now = Date.now()) {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = `${accountId}.${exp}`;
  return `${b64url(payload)}.${hmac(secret, payload)}`;
}

export function verifyToken(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  let payload;
  try {
    payload = Buffer.from(encoded, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const [accountId, expRaw] = payload.split('.');
  const exp = Number(expRaw);
  if (!accountId || !Number.isFinite(exp)) return null;
  const expected = hmac(secret, payload);
  const given = Buffer.from(sig || '');
  const want = Buffer.from(expected);
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return null;
  if (Math.floor(now / 1000) > exp) return null;
  return accountId;
}

const toInt = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
};
const clampInt = (value, max) => Math.min(max, Math.max(0, toInt(value)));

/** Sanitise a submitted run. Returns { ok, run } or { ok:false, error }. */
export function sanitiseRun(body = {}, mode = 'endless') {
  const allowed = body.mode ?? mode;
  if (!MODES.has(allowed)) return { ok: false, error: 'unknown mode' };
  const score = clampInt(body.score, LIMITS.score);
  const dist = clampInt(body.dist, LIMITS.dist);
  const kills = clampInt(body.kills, LIMITS.kills);
  if (!Number.isFinite(Number(body.score))) return { ok: false, error: 'score must be a number' };
  if (Number(body.score) < 0) return { ok: false, error: 'score must be >= 0' };
  // Basic plausibility: score cannot exceed what the spawner can produce.
  if (score > 0 && kills === 0 && dist === 0) return { ok: false, error: 'inconsistent run' };
  return { ok: true, run: { score, dist, kills, mode: allowed } };
}

export function cleanName(raw, fallback = '玩家') {
  const text = String(raw ?? '').replace(/[\u0000-\u001f<>]/g, '').trim();
  return (text || fallback).slice(0, MAX_NAME);
}

/** Insert/update a player's best for a mode. Returns the new record set. */
export function applyScore(records, { accountId, name, run, now = Date.now() }) {
  const next = { ...records };
  const key = `${run.mode}:${accountId}`;
  const prev = next[key];
  const better = !prev || run.score > prev.score
    || (run.score === prev.score && run.dist > (prev.dist ?? 0));
  if (better) {
    next[key] = {
      accountId,
      name: cleanName(name),
      score: run.score,
      dist: run.dist,
      kills: run.kills,
      mode: run.mode,
      updatedAt: now,
      runs: (prev?.runs ?? 0) + 1,
    };
  } else if (prev) {
    next[key] = { ...prev, runs: (prev.runs ?? 0) + 1 };
  }
  return next;
}

export function rankRecords(records, { mode = 'endless', limit = 10, accountId = null } = {}) {
  const rows = Object.values(records)
    .filter((r) => r.mode === mode)
    .sort((a, b) => b.score - a.score || b.dist - a.dist || a.updatedAt - b.updatedAt);
  const entries = rows.slice(0, Math.max(1, Math.min(50, limit))).map((r, i) => ({
    rank: i + 1,
    name: r.name,
    score: r.score,
    dist: r.dist,
    kills: r.kills,
    self: !!accountId && r.accountId === accountId,
  }));
  const mineIndex = accountId ? rows.findIndex((r) => r.accountId === accountId) : -1;
  const me = mineIndex >= 0
    ? { rank: mineIndex + 1, score: rows[mineIndex].score, dist: rows[mineIndex].dist, total: rows.length }
    : null;
  return { entries, me, total: rows.length };
}
