// Page-level input flow with the host stubbed out. Gesture decoding (which key
// sequences are a tap / double tap / swipe) is tested in temple.test.mjs; here
// the page's actions are driven directly, plus end-to-end key sequences.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const pageUrl = new URL('../lib/page.js', import.meta.url);
const source = (await fs.readFile(pageUrl, 'utf8'))
  .replace("import wx from 'wx';", 'const wx = globalThis.__testWx;')
  .replace(/from '(\.\/[^']+)'/g, (_, p) => `from '${new URL(p, pageUrl).href}'`);
let serial = 0;

function fakeCtx() {
  return new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
}

async function harness() {
  globalThis.__testWx = { createCanvasContext: () => fakeCtx() };
  const listeners = {};
  let sensor = null;
  globalThis.AbsoluteOrientationSensor = class {
    constructor() { sensor = this; }
    addEventListener(k, f) { listeners[k] = f; }
    removeEventListener() {}
    start() {}
    stop() {}
  };
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${serial++}`);
  const page = mod.createRailGunner();
  page.setData = (d) => Object.assign(page.data, d);
  page.onLoad({ skipTutorial: '1' });
  page.sensStored = true;
  page.onShow();
  page.cancelFrame();
  page.base = [0, 0, 0, 1];
  page.latest = [0, 0, 0, 1];
  return { page, reading: () => listeners.reading?.(), get sensor() { return sensor; } };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a key as the glasses send it: keydown then keyup
function key(page, code) { page.onKeyDown({ code, preventDefault() {} }); page.onKeyUp({ code, preventDefault() {} }); }
// page-level actions (what the gesture gate calls)
const templeTap = async (page) => { page.onTap(); };
const close = (page) => { page.onUnload(); delete globalThis.AbsoluteOrientationSensor; };

test('first play: tap on home -> sensitivity test -> tutorial -> the run starts', async () => {
  const { page } = await harness();
  try {
    page.sensStored = false;
    page.needsTutorial = true;
    assert.equal(page.game.phase, 'ready');
    assert.equal(page.tutorial, null, 'home shows first, not the tutorial');
    await templeTap(page);
    assert.equal(page.screen, 'sens', 'sensitivity test comes first');
    assert.equal(page.game.phase, 'ready');
    // finish the test by feeding held head poses
    const cal = page.sensState;
    const hold = (yaw, pitch, sec) => { for (let t = 0; t < sec; t += 1 / 30) cal.update({ pose: { yaw, pitch }, dt: 1 / 30 }); };
    hold(-0.4, 0, 1.2); hold(0.4, 0, 1.2);
    while (cal.state.active) {
      const st = cal.step(); const g = cal.state.baseGain; const pg = 1 + (g - 1) * 0.5;
      hold(st.axis === 'yaw' ? st.angle / g : 0, st.axis === 'pitch' ? st.angle / pg : 0, 0.5);
    }
    await templeTap(page); // "轻拍继续"
    assert.equal(page.screen, 'game');
    assert.ok(page.sensStored && page.sens.yaw > 0);
    assert.ok(page.tutorial && page.tutorial.state.active, 'then the tutorial');
    assert.equal(page.game.phase, 'ready');
    page.onSwipe(1); // skip the tutorial
    assert.equal(page.game.phase, 'playing', 'and the run starts by itself');
    assert.equal(page.needsTutorial, false);
  } finally { close(page); }
});

test('later plays go straight from home into the run', async () => {
  const { page } = await harness();
  try {
    page.needsTutorial = false;
    await templeTap(page);
    assert.equal(page.game.phase, 'playing');
    assert.notEqual(page.screen, 'sens');
  } finally { close(page); }
});

test('login from the home menu reads the account and shows it on the home screen', async () => {
  const { page } = await harness();
  try {
    page.auth.logout();
    page.menuIndex = 2;
    assert.equal(page.menuItems()[2].label, '登录');
    await templeTap(page);
    for (let i = 0; i < 50 && page.loggingIn; i += 1) await wait(10);
    assert.ok(page.auth.state.profile, 'profile read (local fallback without the Rokid host)');
    assert.equal(page.menuItems()[2].label, '账号');
    assert.ok(page.menuItems()[2].sub.length > 0, 'name shown next to the menu item');
  } finally { close(page); }
});

test('the one-time account code is never written to storage', async () => {
  const { createAuth } = await import(new URL('../lib/auth.js', import.meta.url).href);
  const store = new Map();
  const storage = { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v), remove: (k) => store.delete(k) };
  const auth = createAuth(storage);
  await auth.login();
  const raw = [...store.values()].join(' ');
  assert.ok(!/"code"/.test(raw) && !/"mobile"/.test(raw), raw);
});

test('home swipe: GlobalHook + ArrowDown moves the menu without opening the item', async () => {
  const { page } = await harness();
  try {
    page.needsTutorial = false;
    assert.equal(page.menuIndex, 0);
    key(page, 'GlobalHook');
    key(page, 'ArrowDown');
    await wait(200);
    assert.equal(page.menuIndex, 1, 'swipe moved the highlight');
    assert.equal(page.screen, 'game', 'no item was activated');
    assert.equal(page.game.phase, 'ready');
  } finally { close(page); }
});

test('level-up cards: GlobalHook + Arrow moves the choice without taking it', async () => {
  const { page } = await harness();
  try {
    await startRun(page);
    page.game.xp = page.game.xpNext - 1;
    page.game.spawnIn = 1e9;
    page.game.spawn({ kind: 'drone', a: 0, d: 10, y: 0 });
    page.game.setLook({ yaw: 0, pitch: 0 });
    for (let i = 0; i < 20 && !page.game.choosing; i += 1) page.game.update(0.05, { look: { yaw: 0, pitch: 0, roll: 0 } });
    assert.equal(page.game.choosing, true);
    await wait(480);
    const before = page.game.choice.index;
    key(page, 'GlobalHook');
    key(page, 'ArrowDown');
    await wait(200);
    assert.equal(page.game.choosing, true, 'the card was not taken by the swipe');
    assert.equal(page.game.choice.index, (before + 1) % 3, 'the highlight moved');
  } finally { close(page); }
});

test('pause menu: GlobalHook + Arrow moves without selecting Continue', async () => {
  const { page } = await harness();
  try {
    await startRun(page);
    key(page, 'GlobalHook');
    await wait(150);
    key(page, 'GlobalHook');
    assert.ok(page.menu && page.menu.kind === 'pause');
    await wait(400);
    key(page, 'GlobalHook');
    key(page, 'ArrowDown');
    await wait(200);
    assert.ok(page.menu, 'menu stays open');
    assert.equal(page.menu.index, 1, 'highlight moved to Home');
    assert.equal(page.paused, true);
  } finally { close(page); }
});

test('frame pacing: slow frames drop to 30 fps, then lower monster detail', async () => {
  const { page } = await harness();
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  try {
    page.visible = true;
    page.frameMs = 1000 / 60;
    page.frame = () => { const end = Date.now() + 26; while (Date.now() < end) { /* busy */ } };
    for (let i = 0; i < 40; i += 1) { page.timer = null; page.lastFrameAt = 0; page.qualitySince = 0; page.loop(); }
    assert.equal(Math.round(page.frameMs), 33, 'fell back to 30 fps');
    assert.ok(page.quality < 2, 'and reduced detail');
    page.frame = () => {};
    page.frameCost = 1;
    page.fastSince = Date.now() - 5000;
    page.timer = null; page.lastFrameAt = 0; page.loop();
    assert.equal(Math.round(page.frameMs), 17, 'cheap frames go back to 60 fps');
  } finally {
    page.timer = null;
    globalThis.requestAnimationFrame = prevRaf;
    delete globalThis.cancelAnimationFrame;
    close(page);
  }
});

test('no voice, nod or shake handlers remain', async () => {
  const { page } = await harness();
  try {
    assert.equal(page.onVoiceWakeup, undefined);
    assert.equal(page.onHeadGesture, undefined);
  } finally { close(page); }
});

// createSfx() keeps a watchdog interval alive for the lifetime of the page;
// end the test process explicitly once every test has finished.
test.after(() => setTimeout(() => process.exit(process.exitCode ?? 0), 50));


const tap = (page) => page.onTap();
const swipe = (page, dir = 1) => page.onSwipe(dir);
const double = (page) => page.onDoubleTap();
const startRun = (page) => {
  page.needsTutorial = false;
  tap(page);
  assert.equal(page.game.phase, 'playing');
};
// a key as the glasses send it: keydown then keyup
const press = (page, code) => { page.onKeyDown({ code, preventDefault() {} }); page.onKeyUp({ code, preventDefault() {} }); };

test('tapping during the sensitivity test skips it (first play) and continues', async () => {
  const { page } = await harness();
  try {
    page.sensStored = false;
    page.needsTutorial = false;
    tap(page);
    assert.equal(page.screen, 'sens');
    tap(page);
    assert.equal(page.sens.yaw, 1);
    assert.equal(page.game.phase, 'playing');
  } finally { close(page); }
});

test('a single tap in a run fires the pulse, only when charged', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    tap(page);
    assert.equal(page.game.pulses, 0, 'an empty gauge does nothing');
    page.game.charge = 1;
    page.game.pulseReady = true;
    tap(page);
    assert.equal(page.game.pulses, 1);
  } finally { close(page); }
});

test('double tap in a run pauses with Continue / Home; swipe picks, tap confirms', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    double(page);
    assert.ok(page.menu && page.menu.kind === 'pause');
    assert.equal(page.paused, true);
    assert.deepEqual(page.menu.items.map((i) => i.label), ['继续', '返回主页']);
    tap(page); // Continue
    assert.equal(page.menu, null);
    assert.equal(page.paused, false);
    double(page);
    swipe(page, 1);
    assert.equal(page.menu.index, 1);
    tap(page); // Home
    assert.equal(page.game.phase, 'ready');
    assert.equal(page.isHome(), true);
  } finally { close(page); }
});

test('after a game: tap or double tap shows Play again / Home', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    page.game.phase = 'over';
    page.lastPhase = 'over';
    swipe(page, 1);
    assert.equal(page.menu, null, 'swipe alone does nothing on the result screen');
    double(page);
    assert.ok(page.menu && page.menu.kind === 'over');
    assert.deepEqual(page.menu.items.map((i) => i.label), ['再来一局', '返回主页']);
    tap(page);
    assert.equal(page.game.phase, 'playing', 'play again');
  } finally { close(page); }
});

test('a swipe during a run re-centres straight ahead and never pauses', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    page.latest = [0, 0, 0.3826834, 0.9238795];
    swipe(page, -1);
    assert.deepEqual(page.base, page.latest);
    assert.equal(page.paused, false);
  } finally { close(page); }
});

test('level-up cards: swipe moves the highlight, tap takes the skill and resumes', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    page.game.xp = page.game.xpNext - 1;
    page.game.spawnIn = 1e9;
    const o = page.game.spawn({ kind: 'drone', a: 0, d: 10, y: 0 });
    page.game.setLook({ yaw: 0, pitch: 0 });
    for (let i = 0; i < 20 && !page.game.choosing; i += 1) page.game.update(0.05, { look: { yaw: 0, pitch: 0, roll: 0 } });
    assert.equal(o.alive, false);
    assert.equal(page.game.choosing, true);
    page.handleEvents(page.game.drainEvents());
    const before = page.game.choice.index;
    swipe(page, 1);
    assert.equal(page.game.choice.index, (before + 1) % 3);
    tap(page);
    assert.equal(page.game.choosing, true, 'a tap right as the cards open is ignored');
    await wait(480);
    const id = page.game.choice.options[page.game.choice.index];
    tap(page);
    assert.equal(page.game.choosing, false);
    assert.ok(id === 'supply' || page.game.skills[id] === 1);
  } finally { close(page); }
});

test('home menu: swipe moves (wrapping), tap opens; leaderboard / medals / sensitivity close with a tap', async () => {
  const { page } = await harness();
  try {
    assert.deepEqual(page.menuItems().map((m) => m.id), ['start', 'board', 'account', 'medals', 'sens']);
    swipe(page, 1);
    assert.equal(page.menuIndex, 1);
    swipe(page, -1); swipe(page, -1);
    assert.equal(page.menuIndex, 4, 'wraps');
    page.menuIndex = 1;
    tap(page);
    assert.equal(page.screen, 'board');
    swipe(page, 1);
    assert.equal(page.screen, 'board', 'swipe does not leave');
    tap(page);
    assert.equal(page.screen, 'game', 'tap returns home');
    page.menuIndex = 3;
    tap(page);
    assert.equal(page.screen, 'medals');
    tap(page);
    assert.equal(page.screen, 'game');
    page.menuIndex = 4;
    tap(page);
    assert.equal(page.screen, 'sens');
    tap(page);
    assert.equal(page.screen, 'game', 'tap leaves the sensitivity test without changing it');
  } finally { close(page); }
});

test('Back: taken over everywhere except the home screen (where the host closes the agent)', async () => {
  const { page } = await harness();
  try {
    assert.equal(page.onBack(true), false, 'home: host default');
    page.menuIndex = 1; tap(page);
    assert.equal(page.onBack(true), true);
    assert.equal(page.screen, 'game', 'leaderboard -> home');
    page.menuIndex = 0;
    startRun(page);
    assert.equal(page.onBack(true), true);
    assert.ok(page.menu && page.menu.kind === 'pause', 'in a run Back pauses');
    assert.equal(page.onBack(true), true);
    assert.equal(page.menu, null, 'Back again continues');
  } finally { close(page); }
});

// ----- end to end: real key sequences from the glasses, real timers -----

test('device swipe sequence on home moves the highlight once and opens nothing', async () => {
  const { page } = await harness();
  try {
    press(page, 'GlobalHook');
    await wait(130);
    press(page, 'ArrowRight'); press(page, 'ArrowRight');
    await wait(35);
    press(page, 'ArrowDown');
    await wait(400);
    assert.equal(page.menuIndex, 1, 'moved exactly one item');
    assert.equal(page.screen, 'game', 'did not open anything');
    assert.equal(page.game.phase, 'ready');
  } finally { close(page); }
});

test('device tap sequence (GlobalHook … Enter 600 ms later) opens the item exactly once', async () => {
  const { page } = await harness();
  try {
    page.menuIndex = 1;
    press(page, 'GlobalHook');
    await wait(300);
    assert.equal(page.screen, 'board', 'opened after the swipe guard');
    await wait(300);
    press(page, 'Enter');           // the host's late confirm: same tap
    page.onCanvasTap();             // and a native bindtap: same tap
    await wait(50);
    assert.equal(page.screen, 'board', 'not closed again by the late Enter / bindtap');
  } finally { close(page); }
});

test('device double tap (two GlobalHooks 155 ms apart) opens the pause menu', async () => {
  const { page } = await harness();
  try {
    startRun(page);
    press(page, 'GlobalHook');
    await wait(150);
    press(page, 'GlobalHook');
    await wait(400);
    assert.ok(page.menu && page.menu.kind === 'pause');
    assert.equal(page.game.pulses, 0);
  } finally { close(page); }
});

test('keys are taken over (preventDefault) except Back on the home screen', async () => {
  const { page } = await harness();
  try {
    const prevented = (code) => { let p = false; page.onKeyUp({ code, preventDefault() { p = true; } }); return p; };
    assert.equal(prevented('Backspace'), false, 'home: Back exits via the host');
    assert.equal(prevented('ArrowDown'), true);
    assert.equal(prevented('ArrowLeft'), true);
    assert.equal(prevented('Enter'), true);
  } finally { close(page); }
});

test('home: aiming the crosshair at a tile highlights it, a tap opens it', async () => {
  const { page } = await harness();
  try {
    const DEG = Math.PI / 180;
    page.game.update(0.05, { look: { yaw: -15 * DEG, pitch: 5.75 * DEG, roll: 0 } });
    page.updateHomeHover();
    assert.equal(page.menuItems()[page.menuIndex].id, 'board');
    assert.equal(page.homeHover, page.menuIndex);
    tap(page);
    assert.equal(page.screen, 'board');
  } finally { close(page); }
});

test('home: when the menu is out of view, a swipe calls it back in front of you', async () => {
  const { page } = await harness();
  try {
    const DEG = Math.PI / 180;
    page.game.update(0.05, { look: { yaw: 80 * DEG, pitch: 0, roll: 0 } });
    swipe(page, 1);
    assert.ok(Math.abs(page.homeAnchor.yaw - 80 * DEG) < 1e-6, 'menu re-hung where you look');
    page.game.update(0.05, { look: { yaw: 80 * DEG - 15 * DEG, pitch: 11.5 * DEG, roll: 0 } });
    page.updateHomeHover();
    assert.equal(page.menuItems()[page.menuIndex].id, 'start', 'the re-hung sidebar is where you look');
  } finally { close(page); }
});

test('home firing range: aim at the showcase monster and tap to shoot it; the next one steps in', async () => {
  const { page } = await harness();
  try {
    const DEG = Math.PI / 180;
    page.game.update(0.05, { look: { yaw: 15 * DEG, pitch: 2 * DEG, roll: 0 } });
    page.updateHomeHover();
    assert.equal(page.homeTargetHover, true);
    const before = page.showcase.index;
    tap(page);
    assert.equal(page.screen, 'game', 'shooting does not open a menu item');
    assert.equal(page.game.phase, 'ready');
    assert.ok(page.showcase.shotAt >= 0, 'shot fired');
    for (let i = 0; i < 5; i += 1) page.game.update(0.1, {});
    page.updateShowcase();
    assert.equal(page.showcase.index, before + 1, 'the next monster steps in');
  } finally { close(page); }
});

test('home comfort: a plain tap starts a game without aiming at anything', async () => {
  const { page } = await harness();
  try {
    page.updateHomeHover();
    assert.equal(page.menuItems()[page.menuIndex].id, 'start');
    tap(page);
    assert.notEqual(page.game.phase, 'ready', 'the game started');
  } finally { close(page); }
});

test('home comfort: looking away for a moment makes the menu glide back in front', async () => {
  const { page } = await harness();
  try {
    const DEG = Math.PI / 180;
    const startYaw = page.homeAnchor.yaw;
    page.game.update(0.05, { look: { yaw: 50 * DEG, pitch: 0, roll: 0 } });
    page.followHome(0.5);
    assert.equal(page.homeAnchor.yaw, startYaw, 'a short glance does not move the menu');
    for (let i = 0; i < 40; i += 1) page.followHome(0.05);
    assert.ok(Math.abs(page.homeAnchor.yaw - 50 * DEG) < 2 * DEG, 'the menu followed the head');
    assert.equal(page.following, false, 'and settled');
    const settled = page.homeAnchor.yaw;
    page.game.update(0.05, { look: { yaw: 60 * DEG, pitch: 0, roll: 0 } });
    page.followHome(2);
    assert.ok(Math.abs(page.homeAnchor.yaw - settled) < 1e-9, 'small head moves inside the menu leave it put');
  } finally { close(page); }
});
