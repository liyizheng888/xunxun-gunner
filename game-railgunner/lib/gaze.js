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
