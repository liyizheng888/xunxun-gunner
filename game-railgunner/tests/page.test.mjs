// Page-level input flow with the host stubbed out: temple taps, swipes,
// pause/recalibrate, and the absence of voice / nod / shake handlers.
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
  if (page.timer !== null) { clearTimeout(page.timer); page.timer = null; }
  page.base = [0, 0, 0, 1];
  page.latest = [0, 0, 0, 1];
  return { page, reading: () => listeners.reading?.(), get sensor() { return sensor; } };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const close = (page) => { page.onUnload(); delete globalThis.AbsoluteOrientationSensor; };

test('first play: tap on home -> sensitivity test -> tutorial -> the run starts', async () => {
  const { page } = await harness();
  try {
    page.sensStored = false;
    page.needsTutorial = true;
    assert.equal(page.game.phase, 'ready');
    assert.equal(page.tutorial, null, 'home shows first, not the tutorial');
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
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
    await wait(260);
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} }); // "轻拍继续"
    assert.equal(page.screen, 'game');
    assert.ok(page.sensStored && page.sens.yaw > 0);
    assert.ok(page.tutorial && page.tutorial.state.active, 'then the tutorial');
    assert.equal(page.game.phase, 'ready');
    page.onKeyUp({ code: 'ArrowDown', preventDefault() {} }); // skip the tutorial
    assert.equal(page.game.phase, 'playing', 'and the run starts by itself');
    assert.equal(page.needsTutorial, false);
  } finally { close(page); }
});

test('later plays go straight from home into the run', async () => {
  const { page } = await harness();
  try {
    page.needsTutorial = false;
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
    assert.equal(page.game.phase, 'playing');
    assert.notEqual(page.screen, 'sens');
  } finally { close(page); }
});

test('skipping the sensitivity test keeps the defaults and still continues', async () => {
  const { page } = await harness();
  try {
    page.sensStored = false;
    page.needsTutorial = false;
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
    assert.equal(page.screen, 'sens');
    page.onKeyUp({ code: 'ArrowUp', preventDefault() {} });
    assert.equal(page.sens.yaw, 1);
    assert.equal(page.game.phase, 'playing');
  } finally { close(page); }
});

test('a temple tap starts the run and later fires the pulse only when charged', async () => {
  const { page } = await harness();
  try {
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
    assert.equal(page.game.phase, 'playing');
    await wait(260);
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
    assert.equal(page.game.pulses, 0, 'an empty gauge does nothing');
    page.game.charge = 1;
    page.game.pulseReady = true;
    await wait(260);
    page.onKeyUp({ code: 'Enter', preventDefault() {} });
    assert.equal(page.game.pulses, 1);
  } finally { close(page); }
});

test('GlobalHook and Enter from one tap are counted once', async () => {
  const { page } = await harness();
  try {
    page.onTap();
    page.game.charge = 1;
    page.game.pulseReady = true;
    await wait(260);
    page.onKeyUp({ code: 'GlobalHook', preventDefault() {} });
    page.game.charge = 1;
    page.game.pulseReady = true;
    page.onKeyUp({ code: 'Enter', preventDefault() {} });
    assert.equal(page.game.pulses, 1);
  } finally { close(page); }
});

test('swipe pauses a run, a second swipe recalibrates, a tap resumes', async () => {
  const { page } = await harness();
  try {
    page.onTap();
    page.onKeyUp({ code: 'ArrowDown', preventDefault() {} });
    assert.equal(page.paused, true);
    page.latest = [0, 0, 0.3826834, 0.9238795];
    page.onKeyUp({ code: 'ArrowUp', preventDefault() {} });
    assert.deepEqual(page.base, page.latest, 'recalibrated to the current pose');
    assert.equal(page.paused, true);
    await wait(260);
    page.onTap();
    assert.equal(page.paused, false);
    assert.equal(page.game.phase, 'playing');
  } finally { close(page); }
});

test('swipes on the title screen page through the menus; Back is never taken', async () => {
  const { page } = await harness();
  try {
    let prevented = false;
    page.onKeyUp({ code: 'Backspace', preventDefault() { prevented = true; } });
    assert.equal(prevented, false);
    page.onSwipe();
    assert.equal(page.screen, 'board');
    page.onSwipe();
    assert.equal(page.screen, 'medals');
    page.onSwipe();
    assert.equal(page.screen, 'sens');
  } finally { close(page); }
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
