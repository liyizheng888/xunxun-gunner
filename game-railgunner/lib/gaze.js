// Crosshair (head-aim) selection for menus that live in space.
//
// Options are anchored in the world at an angle offset from an anchor
// direction (yaw/pitch), so turning the head moves the fixed crosshair at the
// screen centre over them, exactly like aiming at a monster. A tap then picks
// whatever the crosshair is on. Options keep a fixed pixel size (they all sit
// at the same distance) and stay upright (roll is ignored for readability).

import { project } from './math3d.js';

const DEG = Math.PI / 180;
export const GAZE_DIST = 10;

/** World point for an option at (anchor + offset). */
export function gazePoint(anchor, dYaw, dPitch, dist = GAZE_DIST) {
  const a = anchor.yaw + dYaw;
  const p = anchor.pitch + dPitch;
  return [dist * Math.sin(a) * Math.cos(p), dist * Math.sin(p), dist * Math.cos(a) * Math.cos(p)];
}

/**
 * Screen rectangles for a list of options `{ dYaw, dPitch, w, h }`.
 * Returns `{ x, y, w, h, cx, cy, onScreen }` per option (null when behind).
 */
export function layoutOnScreen(items, anchor, view, basis) {
  return items.map((it) => {
    const p = project(gazePoint(anchor, it.dYaw, it.dPitch), view, basis, 0, 0);
    if (!p) return null;
    const x = p.x - it.w / 2;
    const y = p.y - it.h / 2;
    const onScreen = x + it.w > 0 && x < view.width && y + it.h > 0 && y < view.height;
    return { x, y, w: it.w, h: it.h, cx: p.x, cy: p.y, onScreen };
  });
}

/** Index of the option under the crosshair (screen centre), or -1. `pad` widens hit boxes. */
export function pickUnderCrosshair(rects, view, pad = 4) {
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (!r) continue;
    if (view.cx >= r.x - pad && view.cx <= r.x + r.w + pad && view.cy >= r.y - pad && view.cy <= r.y + r.h + pad) return i;
  }
  return -1;
}

/** True when at least one option is visible. */
export function anyOnScreen(rects) {
  return rects.some((r) => r && r.onScreen);
}

/** Level-up cards: three cards 20° apart, the middle one where you were looking. */
export const CARD_SPACING = 20 * DEG;
export const CARD_W = 116;
export const CARD_H = 156;
export const CARD_LAYOUT = [-1, 0, 1].map((k) => ({ dYaw: k * CARD_SPACING, dPitch: 0, w: CARD_W, h: CARD_H }));

// ------------------------------------------------------- tilted panels ----
//
// A panel is a real quad in space: centred at (anchor + dYaw/dPitch), sized
// in metres at GAZE_DIST, facing the player and then turned `turn` radians
// around its vertical axis (a sidebar angled toward the centre, like the Mac
// sidebar seen in perspective). It projects to a 4-point polygon.

const PX = (px) => (px / 338) * GAZE_DIST; // pixel size at the centre of view -> metres

export function panelQuad(anchor, it, view, basis) {
  const a = anchor.yaw + it.dYaw;
  const p = anchor.pitch + it.dPitch;
  const c = gazePoint(anchor, it.dYaw, it.dPitch);
  const t = a + (it.turn || 0);
  const r = [Math.cos(t), 0, -Math.sin(t)];
  const u = [-Math.sin(p) * Math.sin(a), Math.cos(p), -Math.sin(p) * Math.cos(a)];
  const hw = PX(it.w) / 2, hh = PX(it.h) / 2;
  const corner = (sx, sy) => project([c[0] + r[0] * hw * sx + u[0] * hh * sy, c[1] + r[1] * hw * sx + u[1] * hh * sy, c[2] + r[2] * hw * sx + u[2] * hh * sy], view, basis, 0, 0);
  const pts = [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)]; // TL TR BR BL
  if (pts.some((q) => !q)) return null;
  const cp = project(c, view, basis, 0, 0);
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  const onScreen = Math.max(...xs) > 0 && Math.min(...xs) < view.width && Math.max(...ys) > 0 && Math.min(...ys) < view.height;
  return { pts, cx: cp.x, cy: cp.y, h: Math.abs((pts[3].y + pts[2].y) / 2 - (pts[0].y + pts[1].y) / 2), onScreen };
}

export function layoutPanels(items, anchor, view, basis) {
  return items.map((it) => panelQuad(anchor, it, view, basis));
}

/** Point-in-convex-quad test for the crosshair. */
export function crosshairInQuad(q, view, pad = 2) {
  if (!q) return false;
  const { pts } = q;
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i], b = pts[(i + 1) % 4];
    const cross = (b.x - a.x) * (view.cy - a.y) - (b.y - a.y) * (view.cx - a.x);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    if (cross / len < -pad && sign > 0) return false;
    if (cross / len > pad && sign < 0) return false;
    if (Math.abs(cross / len) > pad) sign = sign || Math.sign(cross);
  }
  return true;
}

export function pickPanel(quads, view) {
  for (let i = 0; i < quads.length; i += 1) if (crosshairInQuad(quads[i], view)) return i;
  return -1;
}

export function anyPanelOnScreen(quads) {
  return quads.some((q) => q && q.onScreen);
}

/**
 * Home: a tilted "loadout" sidebar on the left (five slots, yaw −15°, pitch
 * +11.5°…−11.5°: small head turns) and the monster target on the right.
 */
export const SIDEBAR_YAW = -15 * DEG;
export const SIDEBAR_TURN = 45 * DEG;
const SLOT_PITCH = [11.5, 5.75, 0, -5.75, -11.5].map((d) => d * DEG);
export const HOME_LAYOUT = {
  start: { dYaw: SIDEBAR_YAW, dPitch: SLOT_PITCH[0], w: 156, h: 32, turn: SIDEBAR_TURN },
  board: { dYaw: SIDEBAR_YAW, dPitch: SLOT_PITCH[1], w: 156, h: 32, turn: SIDEBAR_TURN },
  account: { dYaw: SIDEBAR_YAW, dPitch: SLOT_PITCH[2], w: 156, h: 32, turn: SIDEBAR_TURN },
  medals: { dYaw: SIDEBAR_YAW, dPitch: SLOT_PITCH[3], w: 156, h: 32, turn: SIDEBAR_TURN },
  sens: { dYaw: SIDEBAR_YAW, dPitch: SLOT_PITCH[4], w: 156, h: 32, turn: SIDEBAR_TURN },
};
/** The showcase monster's scope on the right: aim + tap = a practice shot. */
export const HOME_TARGET = { dYaw: 15 * DEG, dPitch: 2 * DEG, w: 140, h: 140, turn: 0 };

/** Lazy follow: looking this far away for this long makes the home menu glide back in front. */
export const FOLLOW_YAW = 30 * DEG;
export const FOLLOW_PITCH = 22 * DEG;
export const FOLLOW_AFTER = 1.2; // seconds
