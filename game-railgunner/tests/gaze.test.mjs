// Crosshair (head-aim) selection: cards and home tiles placed in space.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, DEG, VIEW } from '../lib/game-core.js';
import { cameraBasis } from '../lib/math3d.js';
import { CARD_LAYOUT, HOME_LAYOUT, HOME_TARGET, layoutOnScreen, pickUnderCrosshair, layoutPanels, panelQuad, pickPanel, crosshairInQuad, anyPanelOnScreen } from '../lib/gaze.js';

const basisAt = (yaw, pitch = 0) => cameraBasis(yaw, pitch);

test('looking at the anchor puts the crosshair on the middle card', () => {
  const rects = layoutOnScreen(CARD_LAYOUT, { yaw: 0, pitch: 0 }, VIEW, basisAt(0));
  assert.equal(pickUnderCrosshair(rects, VIEW), 1);
  assert.ok(rects.every((r) => r && r.onScreen), 'all three cards fit on screen at once');
});

test('turning the head 20° moves the crosshair onto the side cards', () => {
  const anchor = { yaw: 0, pitch: 0 };
  assert.equal(pickUnderCrosshair(layoutOnScreen(CARD_LAYOUT, anchor, VIEW, basisAt(20 * DEG)), VIEW), 2);
  assert.equal(pickUnderCrosshair(layoutOnScreen(CARD_LAYOUT, anchor, VIEW, basisAt(-20 * DEG)), VIEW), 0);
  assert.equal(pickUnderCrosshair(layoutOnScreen(CARD_LAYOUT, anchor, VIEW, basisAt(45 * DEG)), VIEW), -1, 'looking past the cards picks nothing');
});

test('cards stay put in space: they follow the anchor, not the head', () => {
  const anchor = { yaw: 30 * DEG, pitch: 0 };
  const r = layoutOnScreen(CARD_LAYOUT, anchor, VIEW, basisAt(0));
  assert.ok(r[1].cx > VIEW.cx + 100, 'middle card is off to the right when looking straight');
  assert.equal(pickUnderCrosshair(layoutOnScreen(CARD_LAYOUT, anchor, VIEW, basisAt(30 * DEG)), VIEW), 1);
});

test('home sidebar: every slot can be aimed at within comfortable reach, slots never overlap, the target is separate', () => {
  const ids = Object.keys(HOME_LAYOUT);
  const items = ids.map((id) => HOME_LAYOUT[id]);
  const anchor = { yaw: 0, pitch: 0 };
  ids.forEach((id, i) => {
    const t = HOME_LAYOUT[id];
    assert.ok(Math.abs(t.dYaw) <= 22 * DEG && Math.abs(t.dPitch) <= 12 * DEG + 1e-9, `${id} within comfortable reach`);
    assert.equal(pickPanel(layoutPanels(items, anchor, VIEW, basisAt(t.dYaw, t.dPitch)), VIEW), i, `${id} picked when aimed at`);
  });
  const quads = layoutPanels(items, anchor, VIEW, basisAt(0));
  assert.ok(quads.every((q) => q.onScreen), 'the whole sidebar is visible looking straight ahead');
  for (let i = 1; i < quads.length; i += 1) {
    // compare each side on its own (the tilted slots fan out)
    assert.ok(quads[i].pts[0].y > quads[i - 1].pts[3].y, `slot ${i} below slot ${i - 1} on the left`);
    assert.ok(quads[i].pts[1].y > quads[i - 1].pts[2].y, `slot ${i} below slot ${i - 1} on the right`);
  }
  // only a slight spatial tilt: the panel reads as a list, not a skewed 45° slab
  const q = quads[2];
  const leftH = q.pts[3].y - q.pts[0].y;
  const rightH = q.pts[2].y - q.pts[1].y;
  assert.ok(Math.abs(leftH - rightH) / rightH < 0.25, 'panel is only slightly angled');
  const tq = panelQuad(anchor, HOME_TARGET, VIEW, basisAt(HOME_TARGET.dYaw, HOME_TARGET.dPitch));
  assert.ok(crosshairInQuad(tq, VIEW), 'aiming at the monster hits the target');
  assert.equal(pickPanel(layoutPanels(items, anchor, VIEW, basisAt(HOME_TARGET.dYaw, HOME_TARGET.dPitch)), VIEW), -1, 'and no menu slot');
  assert.equal(anyPanelOnScreen(layoutPanels(items, anchor, VIEW, basisAt(90 * DEG))), false, 'looking far away: menu out of view');
});

test('level-up: the cards open around where you look, and aiming changes the highlight', () => {
  const g = createGame({ seed: 3 });
  g.start();
  g.spawnIn = 1e9;
  const look = (yaw) => ({ look: { yaw, pitch: 0, roll: 0 } });
  g.update(0.05, look(8 * DEG));
  g.xp = g.xpNext - 1;
  const o = g.spawn({ kind: 'drone', a: 8 * DEG, d: 10, y: 0 });
  for (let i = 0; i < 20 && !g.choosing; i += 1) g.update(0.05, look(8 * DEG));
  assert.equal(o.alive, false);
  assert.equal(g.choosing, true);
  assert.ok(Math.abs(g.choice.anchor.yaw - 8 * DEG) < 1e-6, 'anchored where the player was looking');
  g.update(0.05, look(28 * DEG));
  assert.equal(g.choice.index, 2);
  assert.equal(g.choice.hover, 2);
  g.update(0.05, look(60 * DEG));
  assert.equal(g.choice.hover, -1, 'looking away from the cards');
  assert.equal(g.choice.index, 2, 'keeps the last card highlighted');
  g.update(0.05, look(-12 * DEG));
  assert.equal(g.choice.index, 0);
  assert.ok(g.drainEvents().some((e) => e.type === 'hover'));
  const want = g.choice.options[0];
  assert.equal(g.chooseSkill(), want, 'tap takes the card the crosshair picked');
});

test('a swipe choice sticks while the crosshair rests; aiming at another card takes over again', () => {
  const g = createGame({ seed: 3 });
  g.start();
  g.spawnIn = 1e9;
  const look = (yaw) => ({ look: { yaw, pitch: 0, roll: 0 } });
  g.update(0.05, look(0));
  g.xp = g.xpNext - 1;
  g.spawn({ kind: 'drone', a: 0, d: 10, y: 0 });
  for (let i = 0; i < 20 && !g.choosing; i += 1) g.update(0.05, look(0));
  assert.equal(g.choice.index, 1);
  g.moveChoice(1);
  for (let i = 0; i < 5; i += 1) g.update(0.05, look(0)); // crosshair still on the middle card
  assert.equal(g.choice.index, 2, 'the swipe choice is kept');
  g.update(0.05, look(-20 * DEG));
  assert.equal(g.choice.index, 0, 'aiming at another card takes over');
});
