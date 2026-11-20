import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {
  applyScore, cleanName, rankRecords, sanitiseRun, signToken, verifyToken,
} from '../server/leaderboard-core.mjs';

const SECRET = 'test-secret';

test('session tokens round-trip, reject tampering and expiry', () => {
  const now = 1_700_000_000_000;
  const token = signToken('acc-1', SECRET, 60, now);
  assert.equal(verifyToken(token, SECRET, now), 'acc-1');
  assert.equal(verifyToken(token, SECRET, now + 61_000), null, 'expired');
  assert.equal(verifyToken(token, 'other-secret', now), null, 'wrong secret');
  const [body, sig] = token.split('.');
  assert.equal(verifyToken(`${body}.${sig.slice(0, -1)}x`, SECRET, now), null, 'tampered sig');
  const forged = Buffer.from('acc-2.9999999999').toString('base64url');
  assert.equal(verifyToken(`${forged}.${sig}`, SECRET, now), null, 'forged payload');
  assert.equal(verifyToken('', SECRET, now), null);
});

test('run sanitising clamps values and rejects nonsense', () => {
  const good = sanitiseRun({ score: 1200, dist: 430, kills: 22 });
  assert.deepEqual(good.run, { score: 1200, dist: 430, kills: 22, mode: 'endless' });
  assert.equal(sanitiseRun({ score: -1, dist: 1, kills: 1 }).ok, false);
  assert.equal(sanitiseRun({ score: 'abc', dist: 1, kills: 1 }).ok, false);
  assert.equal(sanitiseRun({ mode: 'hacked', score: 1, dist: 1, kills: 1 }).ok, false);
  assert.equal(sanitiseRun({ score: 0, dist: 0, kills: 0 }).ok, true);
  const huge = sanitiseRun({ score: 9e12, dist: 9e9, kills: 9e9 });
  assert.equal(huge.run.score, 10_000_000);
  assert.equal(huge.run.dist, 100_000);
  assert.equal(huge.run.kills, 100_000);
  assert.equal(cleanName('<script>x</script>'), 'scriptx/script');
  assert.equal(cleanName(''), '玩家');
  assert.ok(cleanName('x'.repeat(40)).length <= 16);
});

test('only a better run replaces a personal best', () => {
  let records = {};
  records = applyScore(records, { accountId: 'a', name: '甲', run: { score: 500, dist: 300, kills: 10, mode: 'endless' } });
  records = applyScore(records, { accountId: 'a', name: '甲', run: { score: 400, dist: 900, kills: 30, mode: 'endless' } });
  assert.equal(records['endless:a'].score, 500, 'lower score must not overwrite');
  assert.equal(records['endless:a'].runs, 2);
  records = applyScore(records, { accountId: 'a', name: '甲', run: { score: 700, dist: 200, kills: 5, mode: 'endless' } });
  assert.equal(records['endless:a'].score, 700);
  records = applyScore(records, { accountId: 'a', name: '甲', run: { score: 700, dist: 500, kills: 6, mode: 'endless' } });
  assert.equal(records['endless:a'].dist, 500, 'equal score, longer distance wins');
});

test('ranking is per mode, sorted, with my own rank', () => {
  let records = {};
  const rows = [['a', 900, 300], ['b', 1200, 200], ['c', 900, 600], ['d', 300, 100]];
  for (const [id, score, dist] of rows) {
    records = applyScore(records, { accountId: id, name: id.toUpperCase(), run: { score, dist, kills: 1, mode: 'endless' } });
  }
  records = applyScore(records, { accountId: 'e', name: 'E', run: { score: 5000, dist: 900, kills: 1, mode: 'challenge30' } });
  const ranked = rankRecords(records, { mode: 'endless', limit: 10, accountId: 'a' });
  assert.deepEqual(ranked.entries.map((r) => r.name), ['B', 'C', 'A', 'D']);
  assert.equal(ranked.me.rank, 3);
  assert.equal(ranked.me.total, 4);
  assert.deepEqual(ranked.entries.map((r) => r.self), [false, false, true, false]);
  assert.equal(rankRecords(records, { mode: 'challenge30' }).entries[0].name, 'E');
  assert.equal(rankRecords(records, { mode: 'challenge30', limit: 1 }).entries.length, 1);
});

test('http flow: dev login, submit score, read leaderboard, reject bad token', async () => {
  process.env.ALLOW_DEV_LOGIN = '1';
  process.env.SESSION_SECRET = SECRET;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-'));
  process.env.DATA_FILE = path.join(tmp, 'data.json');
  const { createServer } = await import('../server/leaderboard.mjs');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (p, body, headers = {}) => fetch(`${base}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  try {
    const login = await post('/api/login', { accountId: 'acc-9', provider: 'local', name: '测试玩家' });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    assert.ok(token);

    const denied = await post('/api/score', { score: 100, dist: 10, kills: 1 }, { Authorization: 'Bearer bad.token' });
    assert.equal(denied.status, 401);

    const submit = await post('/api/score', { score: 1500, dist: 520, kills: 23 }, { Authorization: `Bearer ${token}` });
    assert.equal(submit.status, 200);
    const result = await submit.json();
    assert.equal(result.rank, 1);
    assert.equal(result.best, 1500);

    const board = await fetch(`${base}/api/leaderboard?mode=endless&limit=5`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(board.status, 200);
    const data = await board.json();
    assert.equal(data.entries[0].score, 1500);
    assert.equal(data.entries[0].self, true);
    assert.equal(data.me.rank, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
