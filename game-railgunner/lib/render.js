// Mono-green 3DoF renderer for the front-line (±30°) defence mode.
// Uses only a small Canvas2D subset (fillStyle/strokeStyle/lineWidth/globalAlpha,
// fillRect, beginPath/moveTo/lineTo/arc/closePath, fill/stroke, fillText,
// drawImage) so it runs on the AIUI canvas and in the headless preview tool.
//
// Brightness is the only "colour" on a single-green display, so everything is
// placed on five levels:
//   L0 sky/stars 4–10% · L1 ruins 10–38% · L2 ground grid 14–35%
//   L3 HUD, rings, boundaries 40–75% · L4 enemies, lock, hits 85–100%
// Pure black is transparent on the glasses, so nothing is ever drawn black
// except to clear the frame.

import { cameraBasis, clamp, createView, project, wrapAngle } from './math3d.js';
import { drawPixelText, pixelTextWidth } from './pixel-font.js';
import { GAME_NAME, GAME_TAGLINE, RENDER_STYLE, ENEMY_SPRITES } from './config.js';
import { buildMesh, rotateX, rotateY, VISUAL_SCALE } from './mesh3d.js';
import { RUINS, SMOKE } from './ruins.js';
import { MAX_XP_LEVEL, describeOption } from './skills.js';
import { anyOnScreen, gazePoint } from './gaze.js';
import { ARC_MAX, DEFENSE_R, MAX_HEARTS, PULSE_R } from './game-core.js';

export const GREEN = '#40ff5e';
export const GREEN_MID = 'rgba(64,255,94,0.6)';
export const GREEN_DIM = 'rgba(64,255,94,0.35)';
export const GREEN_FAINT = 'rgba(64,255,94,0.12)';
export const WHITE = '#ffffff'; // on the green display this is simply "brightest"

const GROUND_Y = -1.06;
const DEFAULT_VIEW = createView(480, 352, 55);
const DEG = Math.PI / 180;
let LOW_FX = false;
let MANUAL = false; // no head data: swipes switch targets
// Only a slice of head roll tilts the camera: the horizon stays readable.
const ROLL_VISUAL = 0.2;
const rollOf = (game) => game.roll * ROLL_VISUAL;

// ------------------------------------------------------------- primitives ----

export function drawText(ctx, text, x, y, size, color, alpha = 1, align = 'left') {
  if (typeof ctx.fillText !== 'function') return;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * clamp(alpha, 0, 1);
  ctx.fillStyle = color;
  ctx.font = `${Math.max(8, Math.round(size))}px sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillText(String(text), x, y);
  ctx.globalAlpha = prev;
}
const drawTextCentered = (ctx, text, cx, y, size, color, alpha = 1) => drawText(ctx, text, cx, y, size, color, alpha, 'center');
const drawTextRight = (ctx, text, rx, y, size, color, alpha = 1) => drawText(ctx, text, rx, y, size, color, alpha, 'right');

function drawSprite(ctx, sprite, x, y, w, h, alpha = 1) {
  if (!sprite || w <= 0 || h <= 0) return false;
  const a = clamp((ctx.globalAlpha ?? 1) * alpha, 0, 1);
  if (ctx.__recorder) {
    ctx.drawImage({ id: sprite.id }, x, y, w, h, a);
    return true;
  }
  if (!sprite.img) return false;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = a;
  try { ctx.drawImage(sprite.img, x, y, w, h); } catch { ctx.globalAlpha = prev; return false; }
  ctx.globalAlpha = prev;
  return true;
}

function line(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function poly(ctx, pts, fillStyle, strokeStyle, lineWidth) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  if (fillStyle) { ctx.fillStyle = fillStyle; ctx.fill(); }
  if (strokeStyle) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = lineWidth ?? 1; ctx.stroke(); }
}

function circle(ctx, x, y, r, fillStyle, strokeStyle, lineWidth) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, Math.PI * 2);
  if (fillStyle) { ctx.fillStyle = fillStyle; ctx.fill(); }
  if (strokeStyle) { ctx.strokeStyle = strokeStyle; ctx.lineWidth = lineWidth ?? 1; ctx.stroke(); }
}

function withAlpha(ctx, alpha, fn) {
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = prev * clamp(alpha, 0, 1);
  fn();
  ctx.globalAlpha = prev;
}

function rectStroke(ctx, x, y, w, h) {
  ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + h); ctx.lineTo(x, y + h);
  ctx.closePath();
  ctx.stroke();
}

const polar = (a, d, y) => [d * Math.sin(a), y, d * Math.cos(a)];
const onScreen = (p, view, m = 0) => p && p.x > -m && p.x < view.width + m && p.y > -m && p.y < view.height + m;

/** Draw a world-space polyline, skipping points behind the camera. */
function worldPath(ctx, pts, view, basis, roll) {
  // each visible run is its own path: behind-camera points split the line
  let run = 0;
  for (const w of pts) {
    const p = project(w, view, basis, 0, roll);
    if (!p || Math.abs(p.x) > 4000 || Math.abs(p.y) > 4000) {
      if (run > 1) ctx.stroke();
      run = 0;
      continue;
    }
    if (run === 0) { ctx.beginPath(); ctx.moveTo(p.x, p.y); } else ctx.lineTo(p.x, p.y);
    run += 1;
  }
  if (run > 1) ctx.stroke();
}

/** Add one world-space segment to the current path (many segments, one stroke). */
function worldSeg(ctx, a, b, view, basis, roll) {
  const p = project(a, view, basis, 0, roll);
  const q = p && project(b, view, basis, 0, roll);
  if (!q || Math.abs(p.x) > 4000 || Math.abs(p.y) > 4000 || Math.abs(q.x) > 4000 || Math.abs(q.y) > 4000) return;
  if (Math.max(p.x, q.x) < 0 || Math.min(p.x, q.x) > view.width) return;
  ctx.moveTo(p.x, p.y);
  ctx.lineTo(q.x, q.y);
}

/** Ground circle around the player, sampled only where the camera can see it. */
function groundRing(ctx, game, view, basis, d, { from = -Math.PI, to = Math.PI, step = 4 } = {}) {
  const lo = Math.max(from, game.yaw - 75 * DEG);
  const hi = Math.min(to, game.yaw + 75 * DEG);
  if (hi <= lo) return;
  const pts = [];
  for (let a = lo; a <= hi + 1e-6; a += step * DEG) pts.push(polar(a, d, GROUND_Y));
  worldPath(ctx, pts, view, basis, rollOf(game));
}

// ------------------------------------------------------------------ world ----

// Fixed pseudo-random star field on the sky dome (azimuth, elevation).
const STARS = Array.from({ length: 40 }, (_, i) => [
  ((i * 137.5) % 360) * DEG - Math.PI,
  (6 + ((i * 53) % 34)) * DEG,
]);

// Stars: two twinkle groups, one alpha change each (not one per star).
const STAR_P = [0, 0, 0];
function drawSky(ctx, game, view, basis) {
  const roll = rollOf(game);
  const n = LOW_FX ? 22 : STARS.length;
  const base = ctx.globalAlpha;
  ctx.fillStyle = GREEN;
  for (let grp = 0; grp < 2; grp += 1) {
    ctx.globalAlpha = base * (0.1 + 0.05 * Math.sin(game.t * 1.7 + grp * 2.1));
    for (let i = grp; i < n; i += 2) {
      const [az, el] = STARS[i];
      STAR_P[0] = Math.sin(az) * Math.cos(el) * 80; STAR_P[1] = Math.sin(el) * 80; STAR_P[2] = Math.cos(az) * Math.cos(el) * 80;
      const p = project(STAR_P, view, basis, 0, roll);
      if (p && p.x >= 0 && p.x < view.width && p.y >= 0 && p.y < view.height) ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
    }
  }
  ctx.globalAlpha = base;
}

// Ruined street (lib/ruins.js). Per depth layer: one black fill + one stroke for
// the walls, one stroke for windows, rebar and debris. Far windows never draw,
// and at lower quality only the nearest layer keeps its detail.
const RUIN_XY = [];
const RUIN_SEEN = []; // reused per layer: no per-frame array
function tracePolyline(ctx, pts, view, basis, roll) {
  RUIN_XY.length = 0;
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const p = project(pts[i], view, basis, 0, roll);
    if (!p) return;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    RUIN_XY.push(p.x, p.y);
  }
  if (maxX < 0 || minX > view.width) return;
  ctx.moveTo(RUIN_XY[0], RUIN_XY[1]);
  for (let i = 2; i < RUIN_XY.length; i += 2) ctx.lineTo(RUIN_XY[i], RUIN_XY[i + 1]);
}

function ruinsLevel(game) {
  // in a big fight the eye is on the monsters: drop the fine background detail
  let alive = 0;
  for (const o of game.objects) if (o.alive) alive += 1;
  return alive > 8 ? Math.min(1, QUALITY.indexOf(DETAIL)) : QUALITY.indexOf(DETAIL);
}

// Ruins cache. The ruins are static and far away, so for a small head turn the
// last drawing only needs to shift. They are drawn once into a script Canvas
// with a margin and blitted at the offset where the cached view centre now
// projects; past RUIN_SHIFT px (rotation is not a pure shift at the edges),
// a roll change, or a detail change, they are drawn again. Smoke animates, so
// the high-detail level (with smoke) is always drawn live.
const RUIN_MARGIN = 24;
const RUIN_SHIFT = 6;
const RUIN_ROLL = 0.004;
const RUIN_REF = [0, 0, 0];
let ruinCache = null;
export const ruinStats = { draws: 0, blits: 0 };

function drawRuinsCached(ctx, game, view, basis, CanvasCtor) {
  const level = ruinsLevel(game);
  if (!CanvasCtor || level > 1) { ruinCache = null; drawRuins(ctx, game, view, basis, level); return; }
  const roll = rollOf(game);
  const W = view.width + RUIN_MARGIN * 2, H = view.height + RUIN_MARGIN * 2;
  let c = ruinCache;
  let dx = 0, dy = 0, ok = false;
  if (c && c.level === level && c.view === view && Math.abs(roll - c.roll) < RUIN_ROLL) {
    // where the cached view's centre direction lands on screen now
    RUIN_REF[0] = c.forward[0] * 100; RUIN_REF[1] = c.forward[1] * 100; RUIN_REF[2] = c.forward[2] * 100;
    const p = project(RUIN_REF, view, basis, 0, roll);
    if (p) { dx = p.x - view.cx; dy = p.y - view.cy; ok = Math.abs(dx) <= RUIN_SHIFT && Math.abs(dy) <= RUIN_SHIFT; }
  }
  if (!ok) {
    try {
      if (!c || c.w !== W || c.h !== H) {
        const canvas = new CanvasCtor(W, H);
        c = { canvas, cx: canvas.getContext('2d'), w: W, h: H };
      }
      const off = c.cx;
      if (typeof off.clearRect === 'function') off.clearRect(0, 0, W, H);
      off.globalAlpha = 1;
      const big = c.bigView && c.bigView.base === view ? c.bigView : { ...view, width: W, height: H, cx: view.cx + RUIN_MARGIN, cy: view.cy + RUIN_MARGIN, base: view };
      drawRuins(off, game, big, basis, level);
      if (typeof off.flush === 'function') off.flush();
      c.bigView = big;
      c.view = view;
      c.level = level;
      c.roll = roll;
      c.forward = basis.forward.slice();
      ruinCache = c;
      ruinStats.draws += 1;
    } catch (err) {
      // no usable script canvas on this host: draw live from now on
      ruinCache = null;
      RUIN_CANVAS_OK = false;
      drawRuins(ctx, game, view, basis, level);
      return;
    }
  } else ruinStats.blits += 1;
  ctx.drawImage(c.canvas, 0, 0, W, H, dx - RUIN_MARGIN, dy - RUIN_MARGIN, W, H);
}
let RUIN_CANVAS_OK = true;

function drawRuins(ctx, game, view, basis, level) {
  const roll = rollOf(game);
  const base = ctx.globalAlpha;
  ctx.lineWidth = 1;
  RUINS.layers.forEach((layer, li) => {
    const seen = RUIN_SEEN;
    seen.length = 0;
    for (const it of layer.items) if (Math.abs(wrapAngle(it.a - game.yaw)) < 37 * DEG + it.span) seen.push(it);
    if (!seen.length) return;
    ctx.beginPath();
    for (const it of seen) for (const w of it.walls) tracePolyline(ctx, w, view, basis, roll);
    ctx.globalAlpha = base;
    ctx.fillStyle = '#000000';
    ctx.fill();
    ctx.strokeStyle = GREEN;
    ctx.globalAlpha = base * layer.wall;
    ctx.stroke();
    if (!layer.detail || level < (li === 1 ? 2 : 1)) return;
    ctx.globalAlpha = base * layer.detail;
    ctx.beginPath();
    for (const it of seen) for (const w of it.detail) tracePolyline(ctx, w, view, basis, roll);
    ctx.stroke();
  });
  // smoke drifting up from the wreckage
  if (level > 1) {
    ctx.globalAlpha = base * 0.16;
    ctx.beginPath();
    for (const [a, d, y0, ph] of SMOKE) {
      if (Math.abs(wrapAngle(a - game.yaw)) > 45 * DEG) continue;
      for (const side of [-1, 1]) {
        const pts = [];
        for (let i = 0; i < 6; i += 1) {
          const u = side * (0.4 + i * 0.28) + Math.sin(game.t * 0.5 + ph + i * 0.9) * 0.14 * i + i * 0.35;
          pts.push([d * Math.sin(a) + u * Math.cos(a), y0 + i * 1.7, d * Math.cos(a) - u * Math.sin(a)]);
        }
        tracePolyline(ctx, pts, view, basis, roll);
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = base * 0.3;
  ctx.beginPath();
  for (const pts of RUINS.road) tracePolyline(ctx, pts, view, basis, roll);
  ctx.stroke();
  ctx.globalAlpha = base;
}

function drawGround(ctx, game, view, basis) {
  const roll = rollOf(game);
  // playable arc: distance rings + spokes, only inside the front arc
  withAlpha(ctx, 0.22, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    for (const d of [7, 20, 30]) groundRing(ctx, game, view, basis, d, { from: -ARC_MAX, to: ARC_MAX, step: 4 });
    for (let deg = -15; deg <= 15; deg += 15) {
      const a = deg * DEG;
      worldPath(ctx, [polar(a, DEFENSE_R + 0.6, GROUND_Y), polar(a, 12, GROUND_Y), polar(a, 30, GROUND_Y)], view, basis, roll);
    }
  });

  // pulse range: a dashed arc so the player learns what the pulse reaches
  withAlpha(ctx, game.pulseReady ? 0.55 + 0.2 * Math.sin(game.t * 6) : 0.24, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let a = -ARC_MAX - 10 * DEG; a < ARC_MAX + 10 * DEG; a += 4 * DEG) {
      worldSeg(ctx, polar(a, PULSE_R, GROUND_Y), polar(a + 2 * DEG, PULSE_R, GROUND_Y), view, basis, roll);
    }
    ctx.stroke();
  });

  // the defence ring right around the player
  const danger = game.hurtFlash > 0 ? 1 : 0.62;
  withAlpha(ctx, danger, () => {
    ctx.strokeStyle = game.hurtFlash > 0 ? WHITE : GREEN;
    ctx.lineWidth = 2;
    groundRing(ctx, game, view, basis, DEFENSE_R, { step: 5 });
  });

  // arc edges: two lines of light posts at ±30°, framing the battlefield
  for (const side of [-1, 1]) {
    const a = side * ARC_MAX;
    withAlpha(ctx, 0.5, () => {
      ctx.strokeStyle = GREEN;
      ctx.lineWidth = 1.2;
      worldPath(ctx, [polar(a, 6, GROUND_Y), polar(a, 14, GROUND_Y), polar(a, 32, GROUND_Y)], view, basis, roll);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const d of [8, 13, 19, 26]) worldSeg(ctx, polar(a, d, GROUND_Y), polar(a, d, GROUND_Y + 0.7), view, basis, roll);
      ctx.stroke();
    });
  }
}

// ---------------------------------------------------------------- enemies ----

function drawHealth(ctx, x, y, width, ratio) {
  withAlpha(ctx, 0.4, () => { ctx.fillStyle = GREEN; ctx.fillRect(x - width / 2, y, width, 2); });
  ctx.fillStyle = GREEN;
  ctx.fillRect(x - width / 2, y, width * clamp(ratio, 0, 1), 2);
}

/** Stroke many separate segments as one path (one draw call on the glasses). */
function strokeSegs(ctx, segs, dx = 0, dy = 0) {
  if (!segs.length) return;
  ctx.beginPath();
  let at = null; // where the pen is: connected segments need no moveTo
  for (let i = 0; i < segs.length; i += 1) {
    const { A, B } = segs[i];
    if (at === A) { ctx.lineTo(B.x + dx, B.y + dy); at = B; continue; }
    if (at === B) { ctx.lineTo(A.x + dx, A.y + dy); at = A; continue; }
    ctx.moveTo(A.x + dx, A.y + dy);
    ctx.lineTo(B.x + dx, B.y + dy);
    at = B;
  }
  ctx.stroke();
}

const easeOut = (k) => 1 - (1 - k) * (1 - k);

/**
 * Hologram monster: translucent panels, a soft glow, depth-shaded wireframe
 * (far side dimmer), white accents and pulsing energy cores. Fades in from a
 * scan when it spawns and shatters outward when it dies.
 */
// Level of detail. tier 0: full hologram (nearest few only), tier 1: outline +
// accents + core, tier 2: silhouette + core. Keeps a busy wave cheap on the
// glasses' CPU while the closest, most important monsters keep every layer.
export const FULL_DETAIL_MAX = 3;
export const FULL_DETAIL_D = 10;
export const OUTLINE_D = 16;
// opts.quality (set by the page from measured frame cost): 2 high, 1 medium, 0 low
const QUALITY = [
  { full: 1, fullD: 8, outlineD: 12 },
  { full: 2, fullD: 9, outlineD: 14 },
  { full: FULL_DETAIL_MAX, fullD: FULL_DETAIL_D, outlineD: OUTLINE_D },
];
let DETAIL = QUALITY[2];
const SCREEN = [];      // reused per monster: projected vertices
const FRONT = [];       // reused segment lists
const BACK = [];
const EXTRA = [];
const SEG_POOL = [];    // reused {A, B} pairs, so a busy wave makes no garbage
const seg = (k, A, B) => { const s = SEG_POOL[k] || (SEG_POOL[k] = { A: null, B: null }); s.A = A; s.B = B; return s; };

function collectSegs(out, list, screen, burst, cx, cy, dead) {
  out.length = 0;
  for (let i = 0; i < list.length; i += 1) {
    const A = screen[list[i][0]], B = screen[list[i][1]];
    if (!A || !B) continue;
    if (burst) {
      const ox = ((A.x + B.x) / 2 - cx) * burst, oy = ((A.y + B.y) / 2 - cy) * burst + 18 * dead * dead;
      out.push({ A: { x: A.x + ox, y: A.y + oy, z: A.z }, B: { x: B.x + ox, y: B.y + oy, z: B.z } });
    } else out.push(seg(out.length, A, B));
  }
  return out;
}

/**
 * Hologram monster: translucent panels, a soft glow, depth-shaded wireframe
 * (far side dimmer), white accents and pulsing energy cores. Fades in from a
 * scan when it spawns and shatters outward when it dies.
 */
function drawWireObject(ctx, game, view, basis, o, tier = 0) {
  const lod = tier; // 0 full, 1 outline, 2 silhouette
  const urgency = clamp(1 - (o.d - DEFENSE_R) / 18, 0, 1);
  const mesh = buildMesh(o.kind, game.t, o.phase || 0, { hp: o.hp, maxHp: o.maxHp, urgency, lod });
  if (!mesh) return false;
  const born = easeOut(clamp((game.t - (o.bornAt ?? -9)) / 0.5, 0, 1));
  const dead = o.alive ? 0 : clamp((game.t - (o.deadAt ?? game.t)) / 0.3, 0, 1);
  if (dead >= 1) return false;
  const scale = (o.r * (VISUAL_SCALE[o.kind] || 1.2) / 0.5) * (0.6 + 0.4 * born);
  const bob = o.kind === 'drone' ? Math.sin(game.t * 3 + (o.phase || 0)) * 0.05 : 0;
  const roll = rollOf(game);
  const cyw = o.y + bob;
  // one rotation for the whole mesh: pitch, then yaw toward the player
  const yaw = (mesh.yaw || 0) + o.a + Math.PI;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const cp = Math.cos(mesh.pitch || 0), sp = Math.sin(mesh.pitch || 0);
  const verts = mesh.verts;
  SCREEN.length = verts.length;
  const P = [0, 0, 0];
  for (let i = 0; i < verts.length; i += 1) {
    const v = verts[i];
    const y1 = v[1] * cp - v[2] * sp;
    const z1 = v[1] * sp + v[2] * cp;
    const x2 = v[0] * cyaw + z1 * syaw;
    const z2 = -v[0] * syaw + z1 * cyaw;
    P[0] = o.x + x2 * scale; P[1] = cyw + y1 * scale; P[2] = o.z + z2 * scale;
    SCREEN[i] = project(P, view, basis, 0, roll);
  }
  P[0] = o.x; P[1] = cyw; P[2] = o.z;
  const center = project(P, view, basis, 0, roll);
  if (!center) return false;

  const burst = dead > 0 ? 1.4 * dead : 0;
  const main = collectSegs(EXTRA, mesh.edges, SCREEN, burst, center.x, center.y, dead);
  if (!main.length) return false;
  FRONT.length = 0; BACK.length = 0;
  let top = Infinity, left = Infinity, right = -Infinity;
  for (let i = 0; i < main.length; i += 1) {
    const sgm = main[i];
    if (tier === 2 || (sgm.A.z + sgm.B.z) / 2 <= center.z) FRONT.push(sgm); else BACK.push(sgm);
    if (sgm.A.y < top) top = sgm.A.y; if (sgm.B.y < top) top = sgm.B.y;
    if (sgm.A.x < left) left = sgm.A.x; if (sgm.B.x < left) left = sgm.B.x;
    if (sgm.A.x > right) right = sgm.A.x; if (sgm.B.x > right) right = sgm.B.x;
  }

  const base = ctx.globalAlpha;
  const near = clamp(1.3 - o.d / 30, 0.45, 1);
  const life = born * (1 - dead);
  const hot = o.flash > 0;
  const color = hot ? WHITE : GREEN;

  // 1) hologram panels (full detail only)
  if (tier === 0 && !dead && mesh.faces.length) {
    ctx.globalAlpha = base * (hot ? 0.3 : 0.1) * near * life;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const f of mesh.faces) {
      const q0 = SCREEN[f[0]];
      if (!q0) continue;
      let ok = true;
      for (let k = 1; k < f.length; k += 1) if (!SCREEN[f[k]]) { ok = false; break; }
      if (!ok) continue;
      ctx.moveTo(q0.x, q0.y);
      for (let k = 1; k < f.length; k += 1) ctx.lineTo(SCREEN[f[k]].x, SCREEN[f[k]].y);
      ctx.closePath();
    }
    ctx.fill();
  }
  // 2) soft glow around the near side (full detail, full effects only)
  if (tier === 0 && !LOW_FX) {
    ctx.globalAlpha = base * 0.16 * near * life;
    ctx.strokeStyle = color;
    ctx.lineWidth = o.d < 8 ? 5 : 4;
    strokeSegs(ctx, FRONT);
  }
  // 3) wireframe: far side dim, near side bright (one stroke at a distance)
  const lw = o.d < 9 ? 1.8 : o.d < 18 ? 1.4 : 1.1;
  ctx.strokeStyle = color;
  if (tier === 0) {
    ctx.globalAlpha = base * 0.42 * near * life; ctx.lineWidth = 1; strokeSegs(ctx, BACK);
    ctx.globalAlpha = base * near * life; ctx.lineWidth = lw; strokeSegs(ctx, FRONT);
  } else {
    if (tier === 1) for (let i = 0; i < BACK.length; i += 1) FRONT.push(BACK[i]);
    ctx.globalAlpha = base * 0.85 * near * life; ctx.lineWidth = lw; strokeSegs(ctx, FRONT);
  }
  // 4) fine detail
  if (tier === 0 && mesh.faint.length) {
    ctx.globalAlpha = base * 0.5 * near * life; ctx.lineWidth = 1;
    strokeSegs(ctx, collectSegs(EXTRA, mesh.faint, SCREEN, burst, center.x, center.y, dead));
  }
  // 5) accents: eyes, spikes, joints
  if (tier < 2 && mesh.accent.length) {
    ctx.globalAlpha = base * 0.95 * life; ctx.strokeStyle = WHITE; ctx.lineWidth = o.d < 9 ? 1.6 : 1.2;
    strokeSegs(ctx, collectSegs(EXTRA, mesh.accent, SCREEN, burst, center.x, center.y, dead));
  }
  // 6) energy cores
  for (const c of mesh.cores) {
    const q = SCREEN[c.i];
    if (!q) continue;
    const pulse = 0.75 + 0.25 * Math.sin(game.t * (c.pulse || 4) + (o.phase || 0));
    const r = clamp(c.r * scale * q.scale * pulse, 1.2, 8) * (1 + dead * 2);
    if (!LOW_FX && tier === 0) { ctx.globalAlpha = base * 0.25 * life; circle(ctx, q.x, q.y, r * 1.7, GREEN, null); }
    ctx.globalAlpha = base * life; circle(ctx, q.x, q.y, Math.max(1, r * 0.75), WHITE, null);
  }
  // spawn scan line sweeping down over the newcomer
  if (born < 1 && tier < 2) {
    const sy = top + (center.y - top) * 2 * born;
    ctx.globalAlpha = base * 0.7 * (1 - born); ctx.strokeStyle = WHITE; ctx.lineWidth = 1; line(ctx, left - 6, sy, right + 6, sy);
  }
  ctx.globalAlpha = base;
  return { top, left, right };
}

function drawFlatObject(ctx, game, p, o, size, alpha) {
  const color = o.flash > 0 ? WHITE : GREEN;
  withAlpha(ctx, alpha, () => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    if (o.kind === 'drone') {
      // moth: two swept wings and a body
      const f = Math.sin(game.t * 9 + (o.phase || 0)) * 0.35;
      ctx.beginPath();
      ctx.moveTo(p.x - size, p.y - size * (0.4 + f)); ctx.lineTo(p.x, p.y + size * 0.2); ctx.lineTo(p.x + size, p.y - size * (0.4 + f));
      ctx.stroke();
      ctx.fillStyle = WHITE;
      ctx.fillRect(p.x - 1, p.y - 1, 2, 2);
    } else if (o.kind === 'armor') {
      // strider: dome on legs
      ctx.beginPath();
      ctx.arc(p.x, p.y, size * 0.7, Math.PI, Math.PI * 2);
      ctx.closePath();
      ctx.stroke();
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(p.x + s * size * 0.5, p.y); ctx.lineTo(p.x + s * size, p.y - size * 0.3); ctx.lineTo(p.x + s * size * 1.1, p.y + size * 0.7);
        ctx.stroke();
      }
    } else if (o.kind === 'barrel') {
      circle(ctx, p.x, p.y, size * 0.75, null, color, 1.4);
      circle(ctx, p.x, p.y, Math.max(1, size * 0.3), WHITE, null);
    } else {
      const pts = [];
      for (let k = 0; k < 6; k += 1) pts.push([p.x + Math.cos(k * Math.PI / 3 + Math.PI / 2) * size, p.y + Math.sin(k * Math.PI / 3 + Math.PI / 2) * size]);
      poly(ctx, pts, null, color, 1.6);
    }
  });
}

function drawEnemy(ctx, game, view, basis, o, lockedId, style, sprites, tier = 0) {
  const roll = rollOf(game);
  const p = project([o.x, o.y, o.z], view, basis, 0, roll);
  if (!onScreen(p, view, 120)) return;
  const near = clamp(1.25 - o.d / 34, 0.35, 1);

  // ground anchor: shadow under every enemy, plus a tether for drones

  let bounds = null;
  const sprite = ENEMY_SPRITES && sprites ? sprites[o.kind] : null;
  if (sprite && o.alive) {
    const h = clamp(o.r * 2.8 * p.scale, 8, 120);
    const w = h * (sprite.w / sprite.h);
    withAlpha(ctx, near * 0.85, () => drawSprite(ctx, sprite, p.x - w / 2, p.y - h / 2, w, h));
    bounds = { top: p.y - h / 2, left: p.x - w / 2, right: p.x + w / 2 };
  } else if (style === 'wire') {
    bounds = drawWireObject(ctx, game, view, basis, o, tier) || null;
    if (!bounds && !o.alive) return;
  }
  if (!bounds) {
    const size = clamp(o.r * p.scale, 3, 60);
    drawFlatObject(ctx, game, p, o, size, near);
    bounds = { top: p.y - size, left: p.x - size, right: p.x + size };
  }
  if (!o.alive) return;

  if (o.maxHp > 1 && p.x > 12 && p.x < view.width - 12) {
    drawHealth(ctx, (bounds.left + bounds.right) / 2, bounds.top - 7, Math.max(14, (bounds.right - bounds.left) * 0.9), o.hp / o.maxHp);
  }
  // close enemies get a danger tick so the eye goes to them first
  if (o.d < 8 && o.id !== lockedId) {
    const blink = 0.45 + 0.45 * Math.sin(game.t * 10 + o.phase);
    withAlpha(ctx, blink, () => drawTextCentered(ctx, '!', (bounds.left + bounds.right) / 2, bounds.top - 16, 13, WHITE));
  }
}

const SORTED = [];
const SH_P = [0, 0, 0];
/** Ground shadows and drone tethers for every enemy, in two strokes. */
function drawShadows(ctx, game, view, basis) {
  const roll = rollOf(game);
  const base = ctx.globalAlpha;
  ctx.strokeStyle = GREEN;
  for (let pass = 0; pass < 2; pass += 1) {
    ctx.globalAlpha = base * (pass ? 0.13 : 0.28);
    ctx.lineWidth = pass ? 1 : 1.5;
    ctx.beginPath();
    for (const o of SORTED) {
      if (!o.alive || (pass && o.kind !== 'drone')) continue;
      SH_P[0] = o.x; SH_P[1] = GROUND_Y + 0.02; SH_P[2] = o.z;
      const g = project(SH_P, view, basis, 0, roll);
      if (!g || g.x < -60 || g.x > view.width + 60) continue;
      if (pass) {
        SH_P[1] = o.y;
        const p = project(SH_P, view, basis, 0, roll);
        if (p) { ctx.moveTo(g.x, g.y); ctx.lineTo(p.x, p.y); }
      } else {
        const sw = clamp(o.r * 2.4 * g.scale, 4, 50);
        ctx.moveTo(g.x - sw / 2, g.y); ctx.lineTo(g.x + sw / 2, g.y);
      }
    }
    ctx.stroke();
  }
  ctx.globalAlpha = base;
}
function drawEnemies(ctx, game, view, basis, lockedId, style, sprites) {
  SORTED.length = 0;
  for (const o of game.objects) SORTED.push(o);
  SORTED.sort((a, b) => a.d - b.d); // nearest first, to hand out detail
  let full = 0;
  for (const o of SORTED) {
    let tier = o.d < DETAIL.outlineD ? 1 : 2;
    if (o.d < DETAIL.fullD && full < DETAIL.full) { tier = 0; full += 1; }
    if (o.id === lockedId && tier > 0) tier = 1; // the locked target always reads clearly
    o.__tier = tier;
  }
  drawShadows(ctx, game, view, basis);
  for (let i = SORTED.length - 1; i >= 0; i -= 1) {
    const o = SORTED[i];
    drawEnemy(ctx, game, view, basis, o, lockedId, style, sprites, o.__tier);
  }
}

// ---------------------------------------------------------------- effects ----

function drawEffects(ctx, game, view, basis) {
  const roll = rollOf(game);
  let bannerRow = 0; // simultaneous banners stack instead of overlapping
  for (const e of game.effects) {
    const k = clamp(e.life / e.maxLife, 0, 1);
    const inv = 1 - k;
    if (e.type === 'banner') {
      drawTextCentered(ctx, e.text, view.width / 2, 66 + bannerRow * 24 - inv * 6, 17, GREEN, Math.min(1, k * 1.6));
      bannerRow += 1;
      continue;
    }
    if (e.type === 'zap') {
      // chain arc: a jagged white line between the two enemies
      const a = project([e.x, e.y, e.z], view, basis, 0, roll);
      const b = project([e.x2, e.y2, e.z2], view, basis, 0, roll);
      if (a && b) {
        withAlpha(ctx, k, () => {
          ctx.strokeStyle = WHITE; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(a.x, a.y);
          for (let i = 1; i < 4; i += 1) {
            const f = i / 4;
            const j = ((i % 2) ? 1 : -1) * 6 * k;
            ctx.lineTo(a.x + (b.x - a.x) * f + j, a.y + (b.y - a.y) * f - j);
          }
          ctx.lineTo(b.x, b.y); ctx.stroke();
        });
      }
      continue;
    }
    if (e.type === 'splash') {
      const p = project([e.x, e.y, e.z], view, basis, 0, roll);
      if (p) withAlpha(ctx, k * 0.8, () => circle(ctx, p.x, p.y, Math.max(4, (e.r || 1.5) * p.scale * (0.5 + inv * 0.6)), null, GREEN, 1.2));
      continue;
    }
    if (e.type === 'pulse') {
      // shock ring sweeping out along the ground, all the way round
      const d = DEFENSE_R + inv * ((e.r || PULSE_R) - DEFENSE_R + 2);
      withAlpha(ctx, k, () => {
        ctx.strokeStyle = WHITE;
        ctx.lineWidth = 3;
        groundRing(ctx, game, view, basis, d, { step: 3 });
        ctx.lineWidth = 1;
        groundRing(ctx, game, view, basis, d * 0.82, { step: 4 });
      });
      withAlpha(ctx, k * 0.5, () => {
        ctx.strokeStyle = GREEN;
        ctx.lineWidth = 3;
        rectStroke(ctx, 3, 3, view.width - 6, view.height - 6);
      });
      continue;
    }
    const p = project([e.x, e.y, e.z], view, basis, 0, roll);
    if (!p) continue;
    if (e.type === 'kill' || e.type === 'boom' || e.type === 'breach') {
      const big = e.type === 'boom';
      const r = 6 + inv * (big ? 44 : 26);
      withAlpha(ctx, k, () => {
        circle(ctx, p.x, p.y, r, null, e.type === 'breach' ? WHITE : GREEN, big ? 2 : 1.5);
      });
      const debris = LOW_FX ? 4 : (big ? 8 : 6);
      withAlpha(ctx, k * 0.9, () => {
        ctx.lineWidth = 1;
        const l0 = 4 + inv * 10;
        const l1 = l0 + 7 + inv * (big ? 22 : 16);
        for (let odd = 0; odd < 2; odd += 1) {
          ctx.strokeStyle = odd ? WHITE : GREEN;
          ctx.beginPath();
          for (let i = odd; i < debris; i += 2) {
            const a = (i / debris) * Math.PI * 2 + e.x * 3.1 + e.z;
            ctx.moveTo(p.x + Math.cos(a) * l0, p.y + Math.sin(a) * l0);
            ctx.lineTo(p.x + Math.cos(a) * l1, p.y + Math.sin(a) * l1);
          }
          ctx.stroke();
        }
      });
      if (e.type === 'kill' && e.gain != null) drawPixelText(ctx, `+${e.gain}`, p.x + 10, p.y - 14 - inv * 16, 1, GREEN, k);
    } else if (e.type === 'shot') {
      withAlpha(ctx, k * 0.9, () => circle(ctx, p.x, p.y, 3 + inv * 7, null, WHITE, 1.2));
    }
  }
}

// ------------------------------------------------------------ HUD pieces ----

function drawReticle(ctx, game, view, lock) {
  const { cx, cy } = view;
  const hot = !!lock;
  ctx.strokeStyle = hot ? WHITE : GREEN;
  ctx.lineWidth = hot ? 1.8 : 1.2;
  const gap = 9;
  const len = hot ? 8 : 6;
  line(ctx, cx - gap - len, cy, cx - gap, cy);
  line(ctx, cx + gap, cy, cx + gap + len, cy);
  line(ctx, cx, cy - gap - len, cx, cy - gap);
  line(ctx, cx, cy + gap, cx, cy + gap + len);
  ctx.fillStyle = hot ? WHITE : GREEN;
  ctx.fillRect(cx - 1, cy - 1, 2, 2);
  if (hot) {
    const d = 24;
    ctx.lineWidth = 1.5;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      line(ctx, cx + sx * d, cy + sy * d, cx + sx * (d - 5), cy + sy * d);
      line(ctx, cx + sx * d, cy + sy * d, cx + sx * d, cy + sy * (d - 5));
    }
  }
}

function heartPath(ctx, x, y, s) {
  // a 9×8 heart made of straight segments (no curves needed)
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.lineTo(x - s * 0.5, y - s * 0.15);
  ctx.lineTo(x - s * 0.5, y - s * 0.38);
  ctx.lineTo(x - s * 0.25, y - s * 0.55);
  ctx.lineTo(x, y - s * 0.32);
  ctx.lineTo(x + s * 0.25, y - s * 0.55);
  ctx.lineTo(x + s * 0.5, y - s * 0.38);
  ctx.lineTo(x + s * 0.5, y - s * 0.15);
  ctx.closePath();
}

function drawHearts(ctx, game, x, y) {
  const slots = game.maxHearts || MAX_HEARTS;
  const step = slots > 5 ? 16 : 19;
  for (let i = 0; i < slots; i += 1) {
    const hx = x + i * step;
    const full = i < game.hearts;
    const fresh = full && i === game.hearts - 1 && game.healFlash > 0;
    const s = fresh ? 16 + 4 * (game.healFlash / 0.9) : 16;
    heartPath(ctx, hx, y, s);
    if (full) {
      ctx.fillStyle = fresh ? WHITE : GREEN;
      ctx.fill();
    } else {
      withAlpha(ctx, 0.4, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; ctx.stroke(); });
    }
  }
}

/** Level + XP progress: "Lv 7 ▕████░░░▏" (MAX at the cap). */
function drawXpBar(ctx, game, cx, y) {
  const w = 112, h = 4;
  const x0 = cx - w / 2 + 14;
  const lv = game.xpLevel || 1;
  drawTextRight(ctx, `Lv ${lv}`, x0 - 6, y, 11, lv >= MAX_XP_LEVEL ? WHITE : GREEN, 0.9);
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * 0.4; ctx.strokeStyle = GREEN; ctx.lineWidth = 1; rectStroke(ctx, x0, y - h / 2 - 1, w, h + 2);
  const k = lv >= MAX_XP_LEVEL ? 1 : clamp((game.xp || 0) / (game.xpNext || 1), 0, 1);
  const hot = game.choosing || lv >= MAX_XP_LEVEL;
  ctx.globalAlpha = base * (hot ? 0.75 + 0.25 * Math.sin(game.t * 6) : 0.9);
  ctx.fillStyle = hot ? WHITE : GREEN;
  if (k > 0) ctx.fillRect(x0 + 1, y - h / 2, (w - 2) * k, h);
  ctx.globalAlpha = base;
  if (lv >= MAX_XP_LEVEL) drawText(ctx, 'MAX', x0 + w + 6, y, 10, WHITE, 0.8);
}

/** Arrows on the screen edge for enemies outside the view, brightest when closest. */
function drawThreatArrows(ctx, game, view, basis) {
  const halfH = Math.atan((view.width / 2) / view.focal);
  const bySide = { '-1': [], 1: [] };
  for (const o of game.objects) {
    if (!o.alive) continue;
    const p = project([o.x, o.y, o.z], view, basis, 0, rollOf(game));
    if (onScreen(p, view, -6) && Math.abs(game.relativeAngle(o)) < halfH + 0.1) continue;
    const rel = game.turnAngle(o); // the way to turn through the play arc
    bySide[rel < 0 ? '-1' : 1].push({ o, rel });
  }
  for (const side of [-1, 1]) {
    const list = bySide[side].sort((a, b) => a.o.d - b.o.d).slice(0, 3);
    list.forEach(({ o, rel }, i) => {
      const x = side < 0 ? 14 : view.width - 14;
      // spread vertically by how far round the threat is: further round = lower
      const y = clamp(view.cy - 40 + (Math.abs(rel) / (2 * ARC_MAX)) * 150 + i * 3, 60, view.height - 70);
      const close = o.d < 9;
      const alpha = close ? 0.6 + 0.4 * Math.sin(game.t * 12) : clamp(1.15 - o.d / 30, 0.35, 0.85);
      const s = close ? 9 : 7;
      withAlpha(ctx, alpha, () => {
        poly(ctx, [[x + side * s, y], [x - side * s * 0.4, y - s], [x - side * s * 0.4, y + s]], close ? WHITE : GREEN, null);
      });
      if (i === 0) drawTextCentered(ctx, `${Math.round(Math.abs(rel) / DEG)}°`, x - side * 4, y + 17, 10, GREEN, alpha * 0.9);
    });
  }
}

/** Comfort cue: after looking far to one side for a while, point back to centre. */
function drawNeckHint(ctx, game, view) {
  if (!game.neckHint || !game.neckHint()) return;
  const k = clamp((game.neckStrain - 1.5) / 0.5, 0, 1);
  const side = game.yaw > 0 ? -1 : 1; // the way back
  const x = view.cx + side * 70;
  const y = view.cy + 46;
  const a = k * (0.55 + 0.35 * Math.sin(game.t * 5));
  withAlpha(ctx, a, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 2;
    for (let i = 0; i < 3; i += 1) {
      const ox = x + side * i * 9;
      line(ctx, ox, y - 7, ox + side * 7, y); line(ctx, ox + side * 7, y, ox, y + 7);
    }
  });
  drawTextCentered(ctx, '敌人都在正前方 · 回正休息一下', view.cx, view.cy + 70, 12, GREEN, a);
}

/**
 * Front radar: a fan at the bottom centre covering the ±30° battlefield,
 * drawn twice as wide (±60°) so the spread is readable. Blips show distance
 * and type; the needle is where you are aiming; a slow sweep keeps it alive.
 */
const RADAR_STRETCH = 2;
function drawRadar(ctx, game, view) {
  const cx = view.width / 2;
  const cy = view.height - 12;
  const R = 46;
  const maxD = 32;
  const span = ARC_MAX * RADAR_STRETCH;
  const toXY = (a, d) => {
    const k = clamp(a * RADAR_STRETCH, -span - 0.12, span + 0.12);
    const r = (clamp(d, 0, maxD) / maxD) * R;
    return [cx + Math.sin(k) * r, cy - Math.cos(k) * r];
  };
  const top = -Math.PI / 2;
  // frame: outer arc, edges, pulse range and defence ring
  withAlpha(ctx, 0.5, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, R, top - span, top + span); ctx.stroke();
    const [lx, ly] = toXY(-ARC_MAX, maxD);
    const [rx, ry] = toXY(ARC_MAX, maxD);
    line(ctx, cx, cy, lx, ly); line(ctx, cx, cy, rx, ry);
  });
  withAlpha(ctx, game.pulseReady ? 0.55 + 0.25 * Math.sin(game.t * 6) : 0.28, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, (PULSE_R / maxD) * R, top - span, top + span); ctx.stroke();
  });
  withAlpha(ctx, game.hurtFlash > 0 ? 1 : 0.6, () => {
    ctx.strokeStyle = game.hurtFlash > 0 ? WHITE : GREEN; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, (DEFENSE_R / maxD) * R + 1, top - span, top + span); ctx.stroke();
  });
  // sweep
  if (!LOW_FX) {
    const sw = Math.sin(game.t * 1.4) * span;
    withAlpha(ctx, 0.14, () => {
      ctx.fillStyle = GREEN;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, top + sw - 0.12, top + sw + 0.12); ctx.closePath(); ctx.fill();
    });
  }
  // aim needle
  const na = clamp(game.yaw * RADAR_STRETCH, -span - 0.25, span + 0.25);
  withAlpha(ctx, 0.75, () => {
    ctx.strokeStyle = WHITE; ctx.lineWidth = 1;
    line(ctx, cx + Math.sin(na) * 6, cy - Math.cos(na) * 6, cx + Math.sin(na) * (R + 4), cy - Math.cos(na) * (R + 4));
  });
  // blips: nearest one is marked
  const alive = game.objects.filter((o) => o.alive);
  let nearest = null;
  for (const o of alive) if (!nearest || o.d < nearest.d) nearest = o;
  for (const o of alive) {
    const [x, y] = toXY(o.a, o.d);
    const close = o.d < 9;
    withAlpha(ctx, close ? 0.6 + 0.4 * Math.sin(game.t * 12) : 0.9, () => {
      ctx.fillStyle = close ? WHITE : GREEN;
      ctx.strokeStyle = close ? WHITE : GREEN;
      ctx.lineWidth = 1;
      if (o.kind === 'drone') {
        ctx.beginPath(); ctx.moveTo(x - 2.5, y - 1.5); ctx.lineTo(x, y + 1.5); ctx.lineTo(x + 2.5, y - 1.5); ctx.stroke();
      } else if (o.kind === 'barrel') {
        circle(ctx, x, y, 1.8, null, close ? WHITE : GREEN, 1);
      } else {
        const s = o.kind === 'armor' ? 4 : 3;
        ctx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
      }
    });
  }
  if (nearest) {
    const [x, y] = toXY(nearest.a, nearest.d);
    withAlpha(ctx, 0.8, () => circle(ctx, x, y, 5, null, WHITE, 1));
  }
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function drawHud(ctx, game, view, basis) {
  const { width, height } = view;

  // hearts + next heal
  drawHearts(ctx, game, 24, 22);
  const toHeal = Math.max(0, game.nextHealAt - game.kills);
  drawText(ctx, `再击杀 ${toHeal} 回血`, 16, 42, 11, GREEN, 0.6);

  // score + combo
  const scoreText = String(Math.round(game.score)).padStart(5, '0');
  drawPixelText(ctx, scoreText, width - 16 - pixelTextWidth(scoreText, 2), 12, 2, GREEN);
  if (game.combo > 1) {
    const mult = (1 + Math.min(game.combo, 20 + 10 * ((game.skills && game.skills.focus) || 0)) * 0.1).toFixed(1);
    drawTextRight(ctx, `连击 ${game.combo} ×${mult}`, width - 16, 40, 12, GREEN, 0.85);
  }

  // wave + time, quietly at the top centre, with the XP bar under it
  drawTextCentered(ctx, `第 ${game.level} 波 · ${formatTime(game.timeAlive)}`, width / 2, 14, 11, GREEN, 0.55);
  drawXpBar(ctx, game, width / 2, 30);
  if (game.timeAlive < 7 && !game.choosing) {
    drawTextCentered(ctx, '双击镜腿：暂停 · 前后滑动：' + (MANUAL ? '切换目标' : '校准正前方'), width / 2, 106, 11, GREEN, 0.55 * clamp((7 - game.timeAlive) / 2, 0, 1));
  }

  // pulse gauge bottom-left
  const gx = 18, gy = height - 24, gw = 92;
  drawText(ctx, '脉冲', gx, gy - 14, 11, GREEN, 0.65);
  withAlpha(ctx, 0.45, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; rectStroke(ctx, gx, gy - 4, gw, 8); });
  if (game.pulseReady) {
    const pulse = 0.55 + 0.45 * Math.sin(game.t * 7);
    withAlpha(ctx, 0.5 + pulse * 0.5, () => { ctx.fillStyle = GREEN; ctx.fillRect(gx + 1, gy - 3, gw - 2, 6); });
    drawText(ctx, '轻拍镜腿释放', gx + 34, gy - 14, 11, WHITE, 0.6 + pulse * 0.4);
  } else {
    ctx.fillStyle = GREEN;
    ctx.fillRect(gx + 1, gy - 3, (gw - 2) * clamp(game.charge, 0, 1), 6);
  }

  // kills bottom-right
  drawTextRight(ctx, `击杀 ${game.kills}`, width - 16, height - 24, 12, GREEN, 0.7);

  drawRadar(ctx, game, view);
  drawThreatArrows(ctx, game, view, basis);
  drawNeckHint(ctx, game, view);

  // damage: bright border + "生命 -1"; extra flash on the side it came from
  if (game.hurtFlash > 0 && game.phase === 'playing') {
    const a = clamp(game.hurtFlash / 0.7, 0, 1);
    withAlpha(ctx, a * 0.85, () => { ctx.strokeStyle = WHITE; ctx.lineWidth = 4; rectStroke(ctx, 3, 3, width - 6, height - 6); });
    drawTextCentered(ctx, '生命 -1', width / 2, height - 76, 18, WHITE, a);
  }
  if (game.hearts <= 1 && game.phase === 'playing') {
    const pulse = 0.22 + 0.18 * Math.sin(game.t * 8);
    withAlpha(ctx, pulse, () => { ctx.strokeStyle = WHITE; ctx.lineWidth = 3; rectStroke(ctx, 2, 2, width - 4, height - 4); });
  }
}

// --------------------------------------------------------------- screens ----

function drawOverlay(ctx, game, view, opts) {
  const { width, height } = view;
  const playing = game.phase === 'playing';
  if (playing && !opts.calibrating && !opts.paused) return;

  withAlpha(ctx, 0.3, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    const m = 14, l = 12;
    for (const [x, y, sx, sy] of [[m, m, 1, 1], [width - m, m, -1, 1], [m, height - m, 1, -1], [width - m, height - m, -1, -1]]) {
      line(ctx, x, y, x + sx * l, y);
      line(ctx, x, y, x, y + sy * l);
    }
  });
  const rule = (y, w) => withAlpha(ctx, 0.5, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
    line(ctx, width / 2 - w / 2, y, width / 2 + w / 2, y);
  });
  const glowText = (text, y, size, alpha = 1) => {
    drawTextCentered(ctx, text, width / 2 - 1, y, size, GREEN, alpha * 0.22);
    drawTextCentered(ctx, text, width / 2 + 1, y, size, GREEN, alpha * 0.22);
    drawTextCentered(ctx, text, width / 2, y, size, GREEN, alpha);
  };
  if (opts.paused) return; // the pause menu (drawOptionMenu) covers it
  if (opts.calibrating) {
    glowText('校准中', 136, 26);
    rule(162, 200);
    drawTextCentered(ctx, '看向正前方', width / 2, 192, 16, GREEN, 0.7);
    drawTextCentered(ctx, '保持不动约 1 秒', width / 2, 216, 16, GREEN);
    return;
  }
  if (game.phase === 'ready') {
    if (opts.tutorial) { drawTutorial(ctx, opts.tutorial, view); return; }
  } else if (game.phase === 'over') {
    glowText('防线失守', 88, 28);
    rule(114, 220);
    glowText(`得分 ${game.score}`, 146, 24);
    drawTextCentered(ctx, `最高 ${game.best}`, width / 2, 176, 13, GREEN);
    drawTextCentered(ctx, `坚守 ${formatTime(game.timeAlive)} · 第 ${game.level} 波 · 击杀 ${game.kills} · Lv ${game.xpLevel || 1}`, width / 2, 198, 12, GREEN);
    drawTextCentered(ctx, `最高连击 ${game.comboMax} · 回血 ${game.healsGained} 次 · 脉冲 ${game.pulses} 次`, width / 2, 218, 12, GREEN, 0.75);
    if (opts.newMedals && opts.newMedals.length) drawTextCentered(ctx, `新勋章：${opts.newMedals.join('、')}`, width / 2, 258, 13, GREEN);
    if (opts.optionMenu && opts.optionMenu.kind === 'over') {
      drawOptionRow(ctx, game, view, opts.optionMenu, 292);
      drawTextCentered(ctx, '前后滑动选择 · 轻拍确认', width / 2, 326, 10, GREEN, 0.5);
    } else {
      const pulse = 0.72 + 0.28 * Math.sin(game.t * 3.4);
      glowText('双击镜腿', 288, 18, pulse);
      drawTextCentered(ctx, '再来一局 / 返回主页', width / 2, 314, 12, GREEN, 0.6);
    }
  }
}

/** A highlighted option box (shared by menus): corner brackets + soft fill. */
function optionBox(ctx, game, x, y, w, h, label, on) {
  const base = ctx.globalAlpha;
  if (on) {
    ctx.globalAlpha = base * (0.1 + 0.04 * Math.sin(game.t * 4)); ctx.fillStyle = GREEN; ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = base * 0.95; ctx.strokeStyle = GREEN; ctx.lineWidth = 1.5;
    const c = 7;
    ctx.beginPath();
    ctx.moveTo(x + c, y); ctx.lineTo(x, y); ctx.lineTo(x, y + c);
    ctx.moveTo(x + w - c, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + c);
    ctx.moveTo(x + c, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - c);
    ctx.moveTo(x + w - c, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - c);
    ctx.stroke();
  } else {
    ctx.globalAlpha = base * 0.3; ctx.strokeStyle = GREEN; ctx.lineWidth = 1; rectStroke(ctx, x, y, w, h);
  }
  ctx.globalAlpha = base;
  drawTextCentered(ctx, label, x + w / 2, y + h / 2, on ? 16 : 15, on ? WHITE : GREEN, on ? 1 : 0.6);
}

/** Two options side by side (result screen). */
function drawOptionRow(ctx, game, view, menu, y) {
  const w = 132, h = 32, gap = 20;
  const x0 = view.width / 2 - w - gap / 2;
  menu.items.forEach((it, i) => optionBox(ctx, game, x0 + i * (w + gap), y - h / 2, w, h, it.label, i === menu.index));
}

/** Pause menu: dims the frozen run, Continue / Home stacked in the centre. */
function drawOptionMenu(ctx, game, view, menu) {
  const { width, height } = view;
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * 0.62; ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, width, height); // black = dimmer on the glasses
  ctx.globalAlpha = base;
  drawTextCentered(ctx, '已暂停', width / 2, 92, 28, GREEN);
  drawTextCentered(ctx, `Lv ${game.xpLevel || 1} · 第 ${game.level} 波 · ${game.score} 分`, width / 2, 122, 12, GREEN, 0.65);
  const w = 180, h = 34;
  menu.items.forEach((it, i) => optionBox(ctx, game, width / 2 - w / 2, 152 + i * (h + 14), w, h, it.label, i === menu.index));
  drawTextCentered(ctx, '前后滑动选择 · 轻拍确认', width / 2, 266, 11, GREEN, 0.55);
}

/** Small vector icons for the skill cards (cheap: a few strokes each). */
function skillIcon(ctx, id, x, y, color) {
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;
  ctx.beginPath();
  switch (id) {
    case 'rapid':
      for (let i = -1; i <= 1; i += 1) { ctx.moveTo(x + i * 8 - 4, y - 8); ctx.lineTo(x + i * 8 + 3, y); ctx.lineTo(x + i * 8 - 4, y + 8); }
      break;
    case 'heavy':
      ctx.moveTo(x - 10, y - 6); ctx.lineTo(x + 4, y - 6); ctx.lineTo(x + 11, y); ctx.lineTo(x + 4, y + 6); ctx.lineTo(x - 10, y + 6); ctx.closePath();
      ctx.moveTo(x - 5, y - 6); ctx.lineTo(x - 5, y + 6);
      break;
    case 'magnet':
      ctx.arc(x, y - 1, 9, Math.PI, 0); ctx.moveTo(x - 9, y - 1); ctx.lineTo(x - 9, y + 9); ctx.moveTo(x + 9, y - 1); ctx.lineTo(x + 9, y + 9);
      ctx.moveTo(x - 12, y + 9); ctx.lineTo(x - 6, y + 9); ctx.moveTo(x + 6, y + 9); ctx.lineTo(x + 12, y + 9);
      break;
    case 'charger':
      ctx.moveTo(x + 3, y - 12); ctx.lineTo(x - 6, y + 1); ctx.lineTo(x + 1, y + 1); ctx.lineTo(x - 3, y + 12); ctx.lineTo(x + 7, y - 2); ctx.lineTo(x, y - 2); ctx.closePath();
      break;
    case 'wide':
      ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.moveTo(x + 9, y); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.moveTo(x + 13, y); ctx.arc(x, y, 13, -0.6, 0.6);
      ctx.moveTo(x - 13 * Math.cos(0.6), y - 13 * Math.sin(0.6)); ctx.arc(x, y, 13, Math.PI - 0.6, Math.PI + 0.6);
      break;
    case 'vital': case 'regen': case 'supply':
      ctx.stroke(); heartPath(ctx, x - 2, y + 1, 18); ctx.stroke(); ctx.beginPath();
      if (id === 'vital') { ctx.moveTo(x + 10, y - 10); ctx.lineTo(x + 10, y - 2); ctx.moveTo(x + 6, y - 6); ctx.lineTo(x + 14, y - 6); }
      if (id === 'regen') { ctx.arc(x + 10, y - 6, 5, -0.5, Math.PI * 1.4); }
      if (id === 'supply') { ctx.moveTo(x - 2, y - 4); ctx.lineTo(x - 2, y + 4); ctx.moveTo(x - 6, y); ctx.lineTo(x + 2, y); }
      break;
    case 'slow':
      ctx.moveTo(x - 8, y - 11); ctx.lineTo(x + 8, y - 11); ctx.lineTo(x - 8, y + 11); ctx.lineTo(x + 8, y + 11); ctx.closePath();
      break;
    case 'splash':
      for (let i = 0; i < 8; i += 1) { const a = (i / 8) * Math.PI * 2; ctx.moveTo(x + Math.cos(a) * 4, y + Math.sin(a) * 4); ctx.lineTo(x + Math.cos(a) * (i % 2 ? 9 : 13), y + Math.sin(a) * (i % 2 ? 9 : 13)); }
      break;
    case 'chain':
      ctx.moveTo(x - 12, y + 6); ctx.lineTo(x - 4, y - 4); ctx.lineTo(x + 1, y + 4); ctx.lineTo(x + 6, y - 6); ctx.lineTo(x + 12, y + 2);
      ctx.moveTo(x - 9, y + 6); ctx.arc(x - 12, y + 6, 3, 0, Math.PI * 2); ctx.moveTo(x + 15, y + 2); ctx.arc(x + 12, y + 2, 3, 0, Math.PI * 2);
      break;
    case 'focus':
      ctx.moveTo(x - 9, y - 9); ctx.lineTo(x + 9, y + 9); ctx.moveTo(x + 9, y - 9); ctx.lineTo(x - 9, y + 9);
      ctx.moveTo(x + 13, y - 12); ctx.lineTo(x + 13, y - 4);
      break;
    default:
      ctx.arc(x, y, 9, 0, Math.PI * 2);
  }
  ctx.stroke();
}

/** When a menu in space is out of view: an edge arrow pointing back to it. */
function drawMenuArrow(ctx, game, view, anchor, label) {
  const p = project(gazePoint(anchor, 0, 0), view, game.basis, 0, 0);
  let dx, dy;
  if (p) { dx = p.x - view.cx; dy = p.y - view.cy; } else { dx = -Math.sin(game.yaw - anchor.yaw) * 100; dy = 0; }
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;
  const r = 120;
  const x = view.cx + ux * r, y = view.cy + uy * r * 0.7;
  const pulse = 0.6 + 0.4 * Math.sin(game.t * 6);
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * pulse; ctx.strokeStyle = WHITE; ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x - ux * 10 - uy * 9, y - uy * 10 + ux * 9);
  ctx.lineTo(x + ux * 6, y + uy * 6);
  ctx.lineTo(x - ux * 10 + uy * 9, y - uy * 10 - ux * 9);
  ctx.stroke();
  ctx.globalAlpha = base;
  drawTextCentered(ctx, label, view.cx, view.cy + 54, 13, WHITE, 0.85);
}

/** Menu crosshair: full cross when free, a small dot + ring when it is on an option (keeps labels readable). */
function drawMenuReticle(ctx, game, view, onOption) {
  if (!onOption) { drawReticle(ctx, game, view, false); return; }
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * 0.95;
  ctx.fillStyle = WHITE; ctx.fillRect(view.cx - 1, view.cy - 1, 2, 2);
  circle(ctx, view.cx, view.cy, 4, null, WHITE, 1);
  ctx.globalAlpha = base;
}

/** Card / tile frame: hovered = bright brackets + glow, highlighted = bright border. */
function gazeFrame(ctx, game, r, hovered, highlighted) {
  const base = ctx.globalAlpha;
  ctx.fillStyle = '#000000'; ctx.fillRect(r.x, r.y, r.w, r.h); // cut the world behind it
  ctx.globalAlpha = base * (hovered ? 0.16 : highlighted ? 0.1 : 0.05); ctx.fillStyle = GREEN; ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.globalAlpha = base * (hovered || highlighted ? 1 : 0.4);
  ctx.strokeStyle = hovered ? WHITE : GREEN; ctx.lineWidth = hovered ? 1.8 : highlighted ? 1.4 : 1;
  rectStroke(ctx, r.x, r.y, r.w, r.h);
  if (hovered) {
    const c = 9, o = 4;
    const x0 = r.x - o, y0 = r.y - o, x1 = r.x + r.w + o, y1 = r.y + r.h + o;
    ctx.beginPath();
    ctx.moveTo(x0 + c, y0); ctx.lineTo(x0, y0); ctx.lineTo(x0, y0 + c);
    ctx.moveTo(x1 - c, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + c);
    ctx.moveTo(x0 + c, y1); ctx.lineTo(x0, y1); ctx.lineTo(x0, y1 - c);
    ctx.moveTo(x1 - c, y1); ctx.lineTo(x1, y1); ctx.lineTo(x1, y1 - c);
    ctx.stroke();
  }
  ctx.globalAlpha = base;
}

/** Level-up: the run is frozen; three skill cards placed in space. Aim at one, tap to take it. */
function drawLevelUp(ctx, game, view) {
  const { width, height } = view;
  const choice = game.choice;
  if (!choice) return;
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * 0.6; ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, width, height);
  ctx.globalAlpha = base;
  const lv = game.xpLevel - game.pendingChoices + 1;
  const pulse = 0.8 + 0.2 * Math.sin(game.t * 5);
  drawTextCentered(ctx, `升级！Lv ${lv}`, width / 2, 30, 22, WHITE, pulse);
  drawTextCentered(ctx, game.pendingChoices > 1 ? `还有 ${game.pendingChoices - 1} 次升级` : '', width / 2, 52, 11, GREEN, 0.6);

  const rects = game.cardRects ? game.cardRects() : [];
  choice.options.forEach((id, i) => {
    const r = rects[i];
    if (!r || !r.onScreen) return;
    const card = describeOption(id, game.skills);
    const on = i === choice.index;   // what a tap will take
    const hovered = on;              // lock-on brackets mark it
    gazeFrame(ctx, game, r, hovered, on);
    const cx = r.x + r.w / 2;
    const ink = hovered ? WHITE : GREEN;
    ctx.globalAlpha = base * (on ? 1 : 0.65);
    skillIcon(ctx, card.icon, cx, r.y + 32, ink);
    ctx.globalAlpha = base;
    drawTextCentered(ctx, card.name, cx, r.y + 66, on ? 16 : 15, ink, on ? 1 : 0.75);
    if (Number.isFinite(card.max)) {
      const pw = 10;
      const px0 = cx - ((card.max - 1) * pw) / 2;
      for (let k = 0; k < card.max; k += 1) {
        const owned = k < card.rank;
        const next = k === card.rank;
        ctx.globalAlpha = base * (owned ? 0.9 : next ? (on ? pulse : 0.7) : 0.25);
        circle(ctx, px0 + k * pw, r.y + 88, 3, owned ? GREEN : null, next ? WHITE : GREEN, 1);
      }
      ctx.globalAlpha = base;
    } else {
      drawTextCentered(ctx, '随时可选', cx, r.y + 88, 10, GREEN, 0.5);
    }
    const parts = card.text.split(' · ');
    parts.slice(0, 2).forEach((t, k) => drawTextCentered(ctx, t, cx, r.y + 112 + k * 17, 11, GREEN, on ? 0.95 : 0.6));
    if (hovered) drawTextCentered(ctx, '轻拍选择', cx, r.y + r.h - 12, 11, WHITE, pulse);
  });
  if (!anyOnScreen(rects)) drawMenuArrow(ctx, game, view, choice.anchor, '技能卡在这边');
  drawMenuReticle(ctx, game, view, choice.hover >= 0);
  drawTextCentered(ctx, '用准星对准技能卡 · 轻拍选择', width / 2, height - 22, 12, GREEN, 0.65);
}

function drawTutorial(ctx, tutorial, view) {
  const { width } = view;
  drawTextCentered(ctx, '首次上手', width / 2, 50, 26, GREEN);
  drawTextCentered(ctx, '按提示做一遍，10 秒学会', width / 2, 76, 12, GREEN, 0.6);
  const top = 120;
  tutorial.steps.forEach((step, i) => {
    const y = top + i * 44;
    const done = step.done;
    const current = !done && i === tutorial.index;
    withAlpha(ctx, done ? 0.95 : current ? 0.9 : 0.4, () => {
      circle(ctx, 40, y, 11, done ? GREEN : null, GREEN, current ? 2 : 1);
    });
    if (done) {
      withAlpha(ctx, 0.95, () => {
        ctx.strokeStyle = '#000000'; ctx.lineWidth = 2;
        line(ctx, 34, y, 38, y + 5); line(ctx, 38, y + 5, 46, y - 5);
      });
    } else {
      drawTextCentered(ctx, `${i + 1}`, 40, y, 12, GREEN, current ? 1 : 0.5);
    }
    drawText(ctx, step.label, 62, y - 3, 15, GREEN, done ? 0.6 : current ? 1 : 0.45);
    if (current) drawText(ctx, step.hint, 62, y + 15, 11, GREEN, 0.55);
  });
  const by = 262, bw = 240;
  withAlpha(ctx, 0.45, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; rectStroke(ctx, width / 2 - bw / 2, by, bw, 6); });
  ctx.fillStyle = GREEN;
  ctx.fillRect(width / 2 - bw / 2, by, bw * clamp(tutorial.index / tutorial.steps.length, 0, 1), 6);
  drawTextCentered(ctx, '前后滑动可跳过', width / 2, 298, 12, GREEN, 0.6);
}

function drawMedals(ctx, view, medals, sprites = null) {
  const { width, height } = view;
  drawTextCentered(ctx, '勋章', width / 2, 38, 26, GREEN);
  drawTextCentered(ctx, `已获得 ${medals.unlocked} / ${medals.total}`, width / 2, 62, 12, GREEN, 0.6);
  const tierName = { gold: '金', silver: '银', bronze: '铜' };
  (medals.items || []).forEach((medal, i) => {
    const cx = 16 + (i % 3) * 150 + 15;
    const cy = 92 + Math.floor(i / 3) * 58 + 15;
    const on = medal.unlocked;
    const medalSprite = on && sprites ? sprites[`medal_${medal.id}`] : null;
    if (medalSprite) {
      const size = 40;
      const sw = size * (medalSprite.w / medalSprite.h);
      withAlpha(ctx, 0.95, () => drawSprite(ctx, medalSprite, cx - 6 - sw / 2, cy - size / 2, sw, size));
    } else {
      withAlpha(ctx, on ? 0.95 : 0.3, () => {
        circle(ctx, cx, cy, 11, null, GREEN, on ? 2 : 1);
        if (on && medal.tier === 'gold') circle(ctx, cx, cy, 5, GREEN, null);
        else if (on && medal.tier === 'silver') circle(ctx, cx, cy, 3, null, GREEN, 1);
        else if (on) { ctx.fillStyle = GREEN; ctx.fillRect(cx - 2, cy - 2, 4, 4); }
      });
      if (!on) drawTextCentered(ctx, '?', cx, cy, 11, GREEN, 0.4);
    }
    drawText(ctx, medal.name, cx + 17, cy - 4, 12, GREEN, on ? 1 : 0.55);
    drawText(ctx, on ? `${tierName[medal.tier]} · ${medal.desc}` : medal.desc, cx + 17, cy + 11, 9, GREEN, on ? 0.55 : 0.3);
  });
  drawTextCentered(ctx, '轻拍或前后滑动返回', width / 2, height - 24, 12, GREEN, 0.6);
}

function ringProgress(ctx, x, y, r, k, color = WHITE, width = 2) {
  if (k <= 0) return;
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * clamp(k, 0, 1)); ctx.stroke();
}

/** First-play sensitivity test: comfortable reach gauge, then aim targets. */
function drawSensitivity(ctx, game, view, cal) {
  const { width, height } = view;
  const st = cal.state || cal;
  const steps = st.steps || st.trials || [];
  const s = st.done ? null : steps[st.index];
  drawTextCentered(ctx, '灵敏度测试', width / 2, 26, 18, GREEN);
  drawTextCentered(ctx, st.done ? '' : `找到你最舒服的转头幅度 · ${Math.min(st.index + 1, steps.length)} / ${steps.length}`, width / 2, 48, 11, GREEN, 0.6);
  // step dots
  steps.forEach((_, i) => {
    const x = width / 2 - ((steps.length - 1) * 14) / 2 + i * 14;
    withAlpha(ctx, i < st.index || st.done ? 0.95 : i === st.index ? 0.8 : 0.3, () => {
      if (i < st.index || st.done) circle(ctx, x, 62, 3, GREEN, null);
      else circle(ctx, x, 62, 3, null, GREEN, 1);
    });
  });

  if (st.done && st.result) {
    const r = st.result;
    drawTextCentered(ctx, '测试完成', width / 2, 104, 24, GREEN);
    if (r.reachLeft || r.reachRight) {
      drawTextCentered(ctx, `舒适转头：左 ${r.reachLeft ?? '—'}° · 右 ${r.reachRight ?? '—'}°`, width / 2, 140, 14, GREEN, 0.85);
    }
    drawTextCentered(ctx, `灵敏度 ${r.yaw.toFixed(2)}×`, width / 2, 172, 20, WHITE);
    drawTextCentered(ctx, `转头约 ${r.edgeTurn}° 就能瞄准战场边缘`, width / 2, 200, 13, GREEN, 0.8);
    drawTextCentered(ctx, '轻拍继续', width / 2, 246, 16, GREEN, 0.75 + 0.25 * Math.sin(game.t * 3.4));
    drawTextCentered(ctx, '之后可在主页「灵敏度」重新测试', width / 2, height - 12, 10, GREEN, 0.45);
    return;
  }
  if (!s) return;

  if (s.kind === 'reach') {
    // top-down gauge: the arc is your head's turning range, the band is ±30°
    const gx = width / 2, gy = 268, R = 128;
    const top = -Math.PI / 2;
    const lim = 60 * DEG;
    withAlpha(ctx, 0.12, () => {
      ctx.fillStyle = GREEN;
      ctx.beginPath(); ctx.moveTo(gx, gy); ctx.arc(gx, gy, R, top - 30 * DEG, top + 30 * DEG); ctx.closePath(); ctx.fill();
    });
    withAlpha(ctx, 0.45, () => {
      ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(gx, gy, R, top - lim, top + lim); ctx.stroke();
      for (let d = -60; d <= 60; d += 10) {
        const k = top + d * DEG;
        const l = d % 30 === 0 ? 10 : 5;
        line(ctx, gx + Math.cos(k) * R, gy + Math.sin(k) * R, gx + Math.cos(k) * (R - l), gy + Math.sin(k) * (R - l));
      }
    });
    drawTextCentered(ctx, '舒适区', gx, gy - R * 0.55, 10, GREEN, 0.5);
    // captured reaches
    for (const [key, sign] of [['left', -1], ['right', 1]]) {
      const v = st.reach && st.reach[key];
      if (!v) continue;
      const k = top + sign * Math.min(v, lim);
      withAlpha(ctx, 0.85, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 2; line(ctx, gx + Math.cos(k) * (R - 14), gy + Math.sin(k) * (R - 14), gx + Math.cos(k) * (R + 6), gy + Math.sin(k) * (R + 6)); });
      drawTextCentered(ctx, `${Math.round(v / DEG)}°`, gx + Math.cos(k) * (R + 18), gy + Math.sin(k) * (R + 18), 11, GREEN, 0.85);
    }
    // live needle = your head
    const yaw = clamp(st.pose ? st.pose.yaw : 0, -lim, lim);
    const k = top + yaw;
    const tipX = gx + Math.cos(k) * (R - 18), tipY = gy + Math.sin(k) * (R - 18);
    ctx.strokeStyle = WHITE; ctx.lineWidth = 2;
    line(ctx, gx, gy, tipX, tipY);
    circle(ctx, tipX, tipY, 4, WHITE, null);
    withAlpha(ctx, 0.35, () => circle(ctx, tipX, tipY, 11, null, GREEN, 1));
    ringProgress(ctx, tipX, tipY, 11, st.hold, WHITE, 2);
    // head icon at the pivot
    withAlpha(ctx, 0.8, () => { circle(ctx, gx, gy, 9, null, GREEN, 1.5); line(ctx, gx + Math.cos(k) * 9, gy + Math.sin(k) * 9, gx + Math.cos(k) * 15, gy + Math.sin(k) * 15); });
    drawTextCentered(ctx, `${Math.round(Math.abs(yaw) / DEG)}°`, gx, gy - 24, 12, GREEN, 0.8);
    // instruction with a direction arrow
    drawTextCentered(ctx, s.label, width / 2, 96, 20, WHITE);
    // chevrons on the side to turn to (drawn, so no special glyphs are needed)
    const ax = width / 2 + s.side * 82;
    withAlpha(ctx, 0.6 + 0.4 * Math.sin(game.t * 5), () => {
      ctx.strokeStyle = WHITE; ctx.lineWidth = 2;
      for (let i = 0; i < 2; i += 1) {
        const ox = ax + s.side * i * 9;
        line(ctx, ox, 89, ox + s.side * 6, 96); line(ctx, ox + s.side * 6, 96, ox, 103);
      }
    });
    drawTextCentered(ctx, s.hint, width / 2, 120, 12, GREEN, 0.75);
  } else {
    const focal = view.focal;
    const tx = s.axis === 'yaw' ? view.cx + Math.tan(s.angle) * focal : view.cx;
    const ty = s.axis === 'pitch' ? view.cy - Math.tan(s.angle) * focal : view.cy;
    const pulse = 0.55 + 0.45 * Math.sin(game.t * 6);
    withAlpha(ctx, st.hit ? 1 : 0.5 + pulse * 0.3, () => {
      circle(ctx, tx, ty, 15, null, st.hit ? WHITE : GREEN, 1.5);
      circle(ctx, tx, ty, 3, st.hit ? WHITE : GREEN, null);
    });
    ringProgress(ctx, tx, ty, 20, st.hold, WHITE, 2.5);
    const p = st.pointer || { yaw: 0, pitch: 0 };
    const px = clamp(view.cx + Math.tan(clamp(p.yaw, -1.3, 1.3)) * focal, 14, width - 14);
    const py = clamp(view.cy - Math.tan(clamp(p.pitch, -1.0, 1.0)) * focal, 70, height - 42);
    ctx.strokeStyle = st.hit ? WHITE : GREEN;
    ctx.lineWidth = st.hit ? 2 : 1.4;
    line(ctx, px - 12, py, px - 4, py); line(ctx, px + 4, py, px + 12, py);
    line(ctx, px, py - 12, px, py - 4); line(ctx, px, py + 4, px, py + 12);
    drawTextCentered(ctx, s.label, width / 2, height - 52, 15, GREEN);
    drawTextCentered(ctx, `当前灵敏度 ${(st.baseGain || 1).toFixed(2)}× · 停在标记上一下`, width / 2, height - 32, 11, GREEN, 0.55);
  }
  drawTextCentered(ctx, '前后滑动跳过', width / 2, height - 10, 10, GREEN, 0.4);
}

// ------------------------------------------------------------------ home ----

// Home: a flat, screen-fixed menu. No head tracking and no animation, so it is
// only redrawn when the highlight moves.
function drawHome(ctx, game, view, opts) {
  const { width, height } = view;
  const menu = opts.menu || { items: [{ id: 'start', label: '开始游戏', sub: '' }], index: 0 };
  drawTextCentered(ctx, GAME_NAME, width / 2, 76, 34, GREEN);
  drawTextCentered(ctx, game.best > 0 ? `最高纪录 ${game.best}` : GAME_TAGLINE, width / 2, 110, 13, GREEN, 0.6);
  const w = 220, h = 38, gap = 12, x = (width - w) / 2, top = 146;
  menu.items.forEach((item, i) => {
    const on = i === menu.index;
    const y = top + i * (h + gap), cy = y + h / 2;
    if (on) {
      withAlpha(ctx, 0.12, () => { ctx.fillStyle = GREEN; ctx.fillRect(x, y, w, h); });
      ctx.strokeStyle = WHITE; ctx.lineWidth = 1.5; rectStroke(ctx, x, y, w, h);
    }
    if (item.sub) {
      drawText(ctx, item.label, x + 20, cy, 17, on ? WHITE : GREEN, on ? 1 : 0.65);
      drawTextRight(ctx, item.sub, x + w - 20, cy, 12, GREEN, on ? 0.9 : 0.5);
    } else drawTextCentered(ctx, item.label, width / 2, cy, 17, on ? WHITE : GREEN, on ? 1 : 0.65);
  });
  drawTextCentered(ctx, '前后滑动选择 · 轻拍确认', width / 2, height - 24, 12, GREEN, 0.5);
}

// -------------------------------------------------------------------- api ----

export function draw(ctx, game, options = {}) {
  const view = game.view || DEFAULT_VIEW;
  const opts = options || {};
  const basis = cameraBasis(game.yaw, game.pitch);
  const style = opts.style || RENDER_STYLE;
  LOW_FX = !!opts.lowFx;
  MANUAL = !!opts.manual;
  DETAIL = QUALITY[opts.quality === 0 || opts.quality === 1 ? opts.quality : 2];
  // behind the level-up cards or the pause menu the frozen world is dimmed:
  // draw it at the lowest detail
  if (game.choosing || (opts.optionMenu && opts.optionMenu.kind === 'pause')) DETAIL = QUALITY[0];
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, view.width, view.height);
  if (opts.devInfo) drawText(ctx, String(opts.devInfo).slice(0, 52), 6, 9, 8, WHITE);

  // opts.profile (dev capture only): accumulates ms per stage so a device run
  // can show where a low-quality frame spends its time.
  const prof = opts.profile || null;
  const clock = prof ? () => Date.now() : null;
  let mark = clock ? clock() : 0;
  const lap = (k) => { if (!prof) return; const t = clock(); prof[k] = (prof[k] || 0) + t - mark; mark = t; };
  const world = () => {
    drawSky(ctx, game, view, basis); lap('sky');
    drawRuinsCached(ctx, game, view, basis, RUIN_CANVAS_OK && opts.Canvas ? opts.Canvas : null); lap('ruins');
    drawGround(ctx, game, view, basis); lap('ground');
  };
  // text-heavy screens sit on a plain star field: readable, and cheap to draw
  if (opts.medals) { drawSky(ctx, game, view, basis); drawMedals(ctx, view, opts.medals, opts.sprites || null); return; }
  if (opts.sensitivity) { drawSky(ctx, game, view, basis); drawSensitivity(ctx, game, view, opts.sensitivity); return; }
  if (game.phase === 'ready' && !opts.tutorial && !opts.calibrating && !opts.overlayOnly) { drawHome(ctx, game, view, opts); return; }

  if (!opts.overlayOnly) {
    const lock = game.phase === 'playing' ? (game.lock !== undefined ? game.lock : game.targetUnderCrosshair()) : null;
    const showHud = opts.hud !== false;
    const cleanScene = game.phase !== 'playing' || opts.paused || opts.calibrating;
    world();
    if (!cleanScene) {
      drawEnemies(ctx, game, view, basis, showHud && lock ? lock.object.id : null, style, opts.sprites || null); lap('enemies');
      drawEffects(ctx, game, view, basis); lap('effects');
    }
    if (showHud && game.phase === 'playing' && !opts.paused && !opts.calibrating) {
      drawReticle(ctx, game, view, lock);
      drawHud(ctx, game, view, basis); lap('hud');
    }
  }
  drawOverlay(ctx, game, view, opts);
  if (game.phase === 'playing' && game.choosing) drawLevelUp(ctx, game, view);
  lap('overlay');
  if (opts.optionMenu && opts.optionMenu.kind === 'pause') drawOptionMenu(ctx, game, view, opts.optionMenu);
  if (opts.toast) drawTextCentered(ctx, opts.toast, view.width / 2, 106, 14, WHITE, 0.9);
}

export { DEFAULT_VIEW };
