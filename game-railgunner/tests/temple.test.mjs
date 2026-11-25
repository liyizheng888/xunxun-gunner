// Temple gesture gate, replayed against key sequences measured on Rokid Glasses
// (photodelaiuiagent bridge logs, see lib/temple.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTempleInput, TAP_DEFER_MS, TAP_LOCK_MS } from '../lib/temple.js';

function rig() {
  let t = 1000;
  const timers = [];
  const out = [];
  const gate = createTempleInput({
    onTap: () => out.push('tap'),
    onDoubleTap: () => out.push('double'),
    onSwipe: (d) => out.push(d > 0 ? 'next' : 'prev'),
    onBack: (act) => { if (act) out.push('back'); return true; },
    now: () => t,
    setTimer: (fn, ms) => { const id = { at: t + ms, fn }; timers.push(id); return id; },
    clearTimer: (id) => { const i = timers.indexOf(id); if (i >= 0) timers.splice(i, 1); },
  });
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      t = next.at;
      next.fn();
    }
    t = end;
  };
  // a key as the host sends it: keydown then keyup a few ms later
  const press = (code, gapMs = 0) => { advance(gapMs); gate.handle(code, 'down'); advance(4); gate.handle(code, 'up'); };
  return { gate, out, advance, press };
}

test('forward swipe (GlobalHook … ArrowRight ×2 … ArrowDown) = one "next", never a tap', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('ArrowRight', 130);
  r.press('ArrowRight', 2);
  r.press('ArrowDown', 35);
  r.advance(1000);
  assert.deepEqual(r.out, ['next']);
});

test('backward swipe (GlobalHook … ArrowLeft ×2 … ArrowUp) = one "prev"', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('ArrowLeft', 120);
  r.press('ArrowLeft', 2);
  r.press('ArrowUp', 35);
  r.advance(1000);
  assert.deepEqual(r.out, ['prev']);
});

test('slowest measured swipe (arrows at +170 ms) is still a swipe', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('ArrowRight', 170);
  r.advance(800);
  assert.deepEqual(r.out, ['next']);
});

test('two swipes in a row move twice and never pair into a double tap', () => {
  const r = rig();
  for (let k = 0; k < 2; k += 1) {
    r.press('GlobalHook', k ? 400 : 0);
    r.press('ArrowRight', 120);
    r.press('ArrowDown', 35);
  }
  r.advance(1000);
  assert.deepEqual(r.out, ['next', 'next']);
});

test('tap (GlobalHook … Enter +600 ms) = exactly one tap', () => {
  const r = rig();
  r.press('GlobalHook');
  r.advance(TAP_DEFER_MS + 5);
  assert.deepEqual(r.out, ['tap'], 'fires after the swipe guard');
  r.press('Enter', 600);
  r.advance(1000);
  assert.deepEqual(r.out, ['tap'], 'the late Enter is part of the same tap');
});

test('a native bindtap during the same tap is merged too', () => {
  const r = rig();
  r.press('GlobalHook');
  r.advance(TAP_DEFER_MS + 5);
  r.gate.handle('Tap', 'up');
  r.advance(1000);
  assert.deepEqual(r.out, ['tap']);
});

test('Enter alone (hosts that only send confirm) is a tap right away', () => {
  const r = rig();
  r.press('Enter');
  assert.deepEqual(r.out, ['tap']);
});

test('double tap (two GlobalHooks 155 ms apart, no Enter) = one double, no tap', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('GlobalHook', 151);
  r.advance(2000);
  assert.deepEqual(r.out, ['double']);
});

test('the Backspace a host sends after a double tap is swallowed', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('GlobalHook', 151);
  r.press('Backspace', 300);
  r.advance(1000);
  assert.deepEqual(r.out, ['double']);
});

test('two separate taps a second apart are two taps, not a double', () => {
  const r = rig();
  r.press('GlobalHook');
  r.press('Enter', 600);
  r.press('GlobalHook', TAP_LOCK_MS);
  r.press('Enter', 600);
  r.advance(1000);
  assert.deepEqual(r.out, ['tap', 'tap']);
});

test('Back on its own is offered to the page once per press', () => {
  const r = rig();
  r.press('Backspace');
  assert.deepEqual(r.out, ['back']);
});

test('hosts that only send keyup still work', () => {
  const r = rig();
  r.gate.handle('GlobalHook', 'up');
  r.advance(120);
  r.gate.handle('ArrowDown', 'up');
  r.advance(600);
  r.gate.handle('GlobalHook', 'up');
  r.advance(TAP_DEFER_MS + 5);
  assert.deepEqual(r.out, ['next', 'tap']);
});

test('a host that sent keydown once and then only keyups is still heard', () => {
  const r = rig();
  r.press('Enter');
  r.advance(3000);
  r.gate.handle('Enter', 'up');
  assert.deepEqual(r.out, ['tap', 'tap']);
});
