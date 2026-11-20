// Mono-green 3DoF renderer for the front-line (±30°) defence mode.
// Uses only a small Canvas2D subset (fillStyle/strokeStyle/lineWidth/globalAlpha,
// fillRect, beginPath/moveTo/lineTo/arc/closePath, fill/stroke, fillText,
// drawImage) so it runs on the AIUI canvas and in the headless preview tool.
//
// Brightness is the only "colour" on a single-green display, so everything is
// placed on five levels:
//   L0 sky/stars 4–10% · L1 far city 10–25% · L2 ground grid 14–35%
//   L3 HUD, rings, boundaries 40–75% · L4 enemies, lock, hits 85–100%
// Pure black is transparent on the glasses, so nothing is ever drawn black
// except to clear the frame.

import { cameraBasis, clamp, createView, project, wrapAngle } from './math3d.js';
import { drawPixelText, pixelTextWidth } from './pixel-font.js';
import { GAME_NAME, GAME_TAGLINE, RENDER_STYLE, ENEMY_SPRITES } from './config.js';
import { buildMesh, rotateX, rotateY, VISUAL_SCALE } from './mesh3d.js';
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

// Skyline ring all the way around the plaza: azimuth, distance, width, height.
const BUILDINGS = Array.from({ length: 52 }, (_, i) => {
  const a = (i / 52) * Math.PI * 2 - Math.PI + ((i * 7) % 5) * 0.6 * DEG;
  const far = i % 3 !== 0;
  return {
    a,
    d: far ? 58 + ((i * 11) % 9) : 44 + ((i * 5) % 6),
    w: (far ? 3.4 : 2.8) + ((i * 13) % 5) * 0.7,
    h: (far ? 3.5 : 5.5) + ((i * 37) % 11) * (far ? 0.7 : 0.9),
    far,
    windows: (i * 31) % 4,
  };
});

function drawSky(ctx, game, view, basis) {
  const roll = rollOf(game);
  for (let i = 0; i < (LOW_FX ? 22 : STARS.length); i += 1) {
    const [az, el] = STARS[i];
    const p = project([Math.sin(az) * Math.cos(el) * 80, Math.sin(el) * 80, Math.cos(az) * Math.cos(el) * 80], view, basis, 0, roll);
    if (!onScreen(p, view)) continue;
    const tw = 0.08 + 0.06 * Math.sin(game.t * 1.7 + i * 2.3);
    withAlpha(ctx, tw, () => { ctx.fillStyle = GREEN; ctx.fillRect(Math.round(p.x), Math.round(p.y), 1, 1); });
  }
}

function drawCity(ctx, game, view, basis) {
  const roll = rollOf(game);
  for (const b of BUILDINGS) {
    if (LOW_FX && b.far && b.windows === 1) continue;
    if (Math.abs(wrapAngle(b.a - game.yaw)) > 60 * DEG) continue;
    const ca = Math.cos(b.a), sa = Math.sin(b.a);
    const hw = b.w / 2;
    const at = (u, y) => [b.d * sa + u * ca, y, b.d * ca - u * sa];
    const bl = project(at(-hw, GROUND_Y), view, basis, 0, roll);
    const tl = project(at(-hw, b.h), view, basis, 0, roll);
    const tr = project(at(hw, b.h), view, basis, 0, roll);
    const br = project(at(hw, GROUND_Y), view, basis, 0, roll);
    if (!bl || !tl || !tr || !br) continue;
    const alpha = b.far ? 0.16 : 0.26;
    withAlpha(ctx, alpha, () => {
      ctx.strokeStyle = GREEN;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(bl.x, bl.y); ctx.lineTo(tl.x, tl.y); ctx.lineTo(tr.x, tr.y); ctx.lineTo(br.x, br.y);
      ctx.stroke();
    });
    if (!b.far && !LOW_FX) {
      // a column of window lights reads as "city" without adding clutter
      for (let r = 1; r <= 3; r += 1) {
        if ((r + b.windows) % 2) continue;
        const k = r / 4.2;
        const x = tl.x + (tr.x - tl.x) * 0.5;
        const y = bl.y + (tl.y - bl.y) * k;
        withAlpha(ctx, 0.18, () => { ctx.fillStyle = GREEN; ctx.fillRect(Math.round(x), Math.round(y), 2, 1); });
      }
    }
  }
}

function drawGround(ctx, game, view, basis) {
  const roll = rollOf(game);
  // horizon ring: one clean line all the way round
  withAlpha(ctx, 0.42, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    groundRing(ctx, game, view, basis, 90, { step: 5 });
  });

  // playable arc: distance rings + spokes, only inside the front arc
  withAlpha(ctx, 0.22, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    for (const d of [7, 20, 30]) groundRing(ctx, game, view, basis, d, { from: -ARC_MAX, to: ARC_MAX, step: 2 });
    for (let deg = -15; deg <= 15; deg += 15) {
      const a = deg * DEG;
      worldPath(ctx, [polar(a, DEFENSE_R + 0.6, GROUND_Y), polar(a, 12, GROUND_Y), polar(a, 30, GROUND_Y)], view, basis, roll);
    }
  });

  // pulse range: a dashed arc so the player learns what the pulse reaches
  withAlpha(ctx, game.pulseReady ? 0.55 + 0.2 * Math.sin(game.t * 6) : 0.24, () => {
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = 1;
    for (let a = -ARC_MAX - 10 * DEG; a < ARC_MAX + 10 * DEG; a += 4 * DEG) {
      worldPath(ctx, [polar(a, PULSE_R, GROUND_Y), polar(a + 2 * DEG, PULSE_R, GROUND_Y)], view, basis, roll);
    }
  });

  // the defence ring right around the player
  const danger = game.hurtFlash > 0 ? 1 : 0.62;
  withAlpha(ctx, danger, () => {
    ctx.strokeStyle = game.hurtFlash > 0 ? WHITE : GREEN;
    ctx.lineWidth = 2;
    groundRing(ctx, game, view, basis, DEFENSE_R, { step: 3 });
  });

  // arc edges: two lines of light posts at ±30°, framing the battlefield
  for (const side of [-1, 1]) {
    const a = side * ARC_MAX;
    withAlpha(ctx, 0.5, () => {
      ctx.strokeStyle = GREEN;
      ctx.lineWidth = 1.2;
      worldPath(ctx, [polar(a, 6, GROUND_Y), polar(a, 14, GROUND_Y), polar(a, 32, GROUND_Y)], view, basis, roll);
      ctx.lineWidth = 1;
      for (const d of [8, 13, 19, 26]) {
        worldPath(ctx, [polar(a, d, GROUND_Y), polar(a, d, GROUND_Y + 0.7)], view, basis, roll);
      }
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
  for (const s of segs) {
    ctx.moveTo(s.A.x + dx, s.A.y + dy);
    ctx.lineTo(s.B.x + dx, s.B.y + dy);
  }
  ctx.stroke();
}

const easeOut = (k) => 1 - (1 - k) * (1 - k);

/**
 * Hologram monster: translucent panels, a soft glow, depth-shaded wireframe
 * (far side dimmer), white accents and pulsing energy cores. Fades in from a
 * scan when it spawns and shatters outward when it dies.
 */
function drawWireObject(ctx, game, view, basis, o) {
  const lod = o.d > 17 ? 1 : 0;
  const urgency = clamp(1 - (o.d - DEFENSE_R) / 18, 0, 1);
  const mesh = buildMesh(o.kind, game.t, o.phase || 0, { hp: o.hp, maxHp: o.maxHp, urgency, lod });
  if (!mesh) return false;
  const born = easeOut(clamp((game.t - (o.bornAt ?? -9)) / 0.5, 0, 1));
  const dead = o.alive ? 0 : clamp((game.t - (o.deadAt ?? game.t)) / 0.3, 0, 1);
  if (dead >= 1) return false;
  const scale = (o.r * (VISUAL_SCALE[o.kind] || 1.2) / 0.5) * (0.6 + 0.4 * born);
  const bob = o.kind === 'drone' ? Math.sin(game.t * 3 + (o.phase || 0)) * 0.05 : 0;
  const roll = rollOf(game);
  const face = o.a + Math.PI; // the mesh front (+z) turns toward the player
  const cy = o.y + bob;
  const screen = mesh.verts.map((v) => {
    let p = v;
    if (mesh.pitch) p = rotateX(p, mesh.pitch);
    p = rotateY(p, (mesh.yaw || 0) + face);
    return project([o.x + p[0] * scale, cy + p[1] * scale, o.z + p[2] * scale], view, basis, 0, roll);
  });
  const center = project([o.x, cy, o.z], view, basis, 0, roll);
  if (!center) return false;

  // shatter: every segment flies away from the centre as the monster dies
  const burst = dead > 0 ? 1.4 * dead : 0;
  const seg = (list) => {
    const out = [];
    for (const [a, b] of list) {
      const A = screen[a], B = screen[b];
      if (!A || !B) continue;
      if (burst) {
        const mx = (A.x + B.x) / 2 - center.x, my = (A.y + B.y) / 2 - center.y;
        const ox = mx * burst, oy = my * burst + 18 * dead * dead;
        out.push({ A: { x: A.x + ox, y: A.y + oy, z: A.z }, B: { x: B.x + ox, y: B.y + oy, z: B.z } });
      } else out.push({ A, B });
    }
    return out;
  };
  const main = seg(mesh.edges);
  if (!main.length) return false;
  const front = [], back = [];
  for (const sgm of main) ((sgm.A.z + sgm.B.z) / 2 <= center.z ? front : back).push(sgm);

  const near = clamp(1.3 - o.d / 30, 0.45, 1);
  const life = born * (1 - dead);
  const hot = o.flash > 0;
  const color = hot ? WHITE : GREEN;
  let top = Infinity, left = Infinity, right = -Infinity;
  for (const sgm of main) {
    top = Math.min(top, sgm.A.y, sgm.B.y);
    left = Math.min(left, sgm.A.x, sgm.B.x);
    right = Math.max(right, sgm.A.x, sgm.B.x);
  }

  // 1) hologram panels
  if (!dead && mesh.faces.length && (!LOW_FX || !lod)) {
    withAlpha(ctx, (hot ? 0.3 : 0.1) * near * life, () => {
      ctx.fillStyle = color;
      ctx.beginPath();
      for (const f of mesh.faces) {
        const pts = f.map((i) => screen[i]);
        if (pts.some((q) => !q)) continue;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let k = 1; k < pts.length; k += 1) ctx.lineTo(pts[k].x, pts[k].y);
        ctx.closePath();
      }
      ctx.fill();
    });
  }
  // 2) soft glow around the near side
  if (!LOW_FX && o.d < 16) {
    withAlpha(ctx, 0.16 * near * life, () => {
      ctx.strokeStyle = color;
      ctx.lineWidth = o.d < 8 ? 5 : 4;
      strokeSegs(ctx, front);
    });
  }
  // 3) wireframe: far side dim, near side bright
  const lw = o.d < 9 ? 1.8 : o.d < 18 ? 1.4 : 1.1;
  withAlpha(ctx, 0.42 * near * life, () => { ctx.strokeStyle = color; ctx.lineWidth = 1; strokeSegs(ctx, back); });
  withAlpha(ctx, near * life, () => { ctx.strokeStyle = color; ctx.lineWidth = lw; strokeSegs(ctx, front); });
  // 4) fine detail
  if (!lod && mesh.faint.length) {
    withAlpha(ctx, 0.5 * near * life, () => { ctx.strokeStyle = color; ctx.lineWidth = 1; strokeSegs(ctx, seg(mesh.faint)); });
  }
  // 5) accents: eyes, spikes, joints
  if (mesh.accent.length) {
    withAlpha(ctx, 0.95 * life, () => { ctx.strokeStyle = WHITE; ctx.lineWidth = o.d < 9 ? 1.6 : 1.2; strokeSegs(ctx, seg(mesh.accent)); });
  }
  // 6) energy cores
  for (const c of mesh.cores) {
    const q = screen[c.i];
    if (!q) continue;
    const pulse = 0.75 + 0.25 * Math.sin(game.t * (c.pulse || 4) + (o.phase || 0));
    const r = clamp(c.r * scale * q.scale * pulse, 1.2, 8) * (1 + dead * 2);
    if (!LOW_FX) withAlpha(ctx, 0.25 * life, () => circle(ctx, q.x, q.y, r * 1.7, GREEN, null));
    withAlpha(ctx, life, () => circle(ctx, q.x, q.y, Math.max(1, r * 0.75), WHITE, null));
  }
  // spawn scan line sweeping down over the newcomer
  if (born < 1 && !LOW_FX) {
    const sy = top + (center.y - top) * 2 * born;
    withAlpha(ctx, 0.7 * (1 - born), () => { ctx.strokeStyle = WHITE; ctx.lineWidth = 1; line(ctx, left - 6, sy, right + 6, sy); });
  }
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

function drawEnemy(ctx, game, view, basis, o, lockedId, style, sprites) {
  const roll = rollOf(game);
  const p = project([o.x, o.y, o.z], view, basis, 0, roll);
  if (!onScreen(p, view, 120)) return;
  const near = clamp(1.25 - o.d / 34, 0.35, 1);

  // ground anchor: shadow under every enemy, plus a tether for drones
  if (o.alive) {
    const g = project([o.x, GROUND_Y + 0.02, o.z], view, basis, 0, roll);
    if (g) {
      const sw = clamp(o.r * 2.4 * p.scale, 4, 50);
      withAlpha(ctx, 0.3 * near, () => {
        ctx.strokeStyle = GREEN; ctx.lineWidth = 1.5;
        line(ctx, g.x - sw / 2, g.y, g.x + sw / 2, g.y);
        if (o.kind === 'drone') { ctx.lineWidth = 1; withAlpha(ctx, 0.45, () => line(ctx, g.x, g.y, p.x, p.y)); }
      });
    }
  }

  let bounds = null;
  const sprite = ENEMY_SPRITES && sprites ? sprites[o.kind] : null;
  if (sprite && o.alive) {
    const h = clamp(o.r * 2.8 * p.scale, 8, 120);
    const w = h * (sprite.w / sprite.h);
    withAlpha(ctx, near * 0.85, () => drawSprite(ctx, sprite, p.x - w / 2, p.y - h / 2, w, h));
    bounds = { top: p.y - h / 2, left: p.x - w / 2, right: p.x + w / 2 };
  } else if (style === 'wire') {
    bounds = drawWireObject(ctx, game, view, basis, o) || null;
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

function drawEnemies(ctx, game, view, basis, lockedId, style, sprites) {
  const sorted = [...game.objects].sort((a, b) => b.d - a.d);
  for (const o of sorted) drawEnemy(ctx, game, view, basis, o, lockedId, style, sprites);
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
    if (e.type === 'pulse') {
      // shock ring sweeping out along the ground, all the way round
      const d = DEFENSE_R + inv * (PULSE_R - DEFENSE_R + 2);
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
        for (let i = 0; i < debris; i += 1) {
          const a = (i / debris) * Math.PI * 2 + e.x * 3.1 + e.z;
          const l0 = 4 + inv * 10;
          const l1 = l0 + 7 + inv * (big ? 22 : 16);
          ctx.strokeStyle = i % 2 ? WHITE : GREEN;
          line(ctx, p.x + Math.cos(a) * l0, p.y + Math.sin(a) * l0, p.x + Math.cos(a) * l1, p.y + Math.sin(a) * l1);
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
  for (let i = 0; i < MAX_HEARTS; i += 1) {
    const hx = x + i * 19;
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
    const mult = (1 + Math.min(game.combo, 20) * 0.1).toFixed(1);
    drawTextRight(ctx, `连击 ${game.combo} ×${mult}`, width - 16, 40, 12, GREEN, 0.85);
  }

  // wave + time, quietly at the top centre
  drawTextCentered(ctx, `第 ${game.level} 波 · ${formatTime(game.timeAlive)}`, width / 2, 14, 11, GREEN, 0.55);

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
  const bullet = (text, y) => {
    drawText(ctx, '·', width / 2 - 108, y, 15, GREEN, 0.8);
    drawText(ctx, text, width / 2 - 96, y, 14, GREEN, 0.9);
  };

  if (opts.paused) {
    glowText('已暂停', 140, 30);
    rule(166, 180);
    drawTextCentered(ctx, '轻拍继续', width / 2, 196, 15, GREEN);
    drawTextCentered(ctx, '前后滑动：重新校准正前方', width / 2, 222, 13, GREEN, 0.6);
    return;
  }
  if (opts.calibrating) {
    glowText('校准中', 136, 26);
    rule(162, 200);
    drawTextCentered(ctx, '看向正前方', width / 2, 192, 16, GREEN, 0.7);
    drawTextCentered(ctx, '保持不动约 1 秒', width / 2, 216, 16, GREEN);
    return;
  }
  if (game.phase === 'ready') {
    if (opts.tutorial) { drawTutorial(ctx, opts.tutorial, view); return; }
    drawTextCentered(ctx, '乐奇眼镜 · 3DoF', width / 2, 38, 11, GREEN, 0.45);
    glowText(GAME_NAME, 92, 36);
    rule(120, 240);
    drawTextCentered(ctx, GAME_TAGLINE, width / 2, 138, 14, GREEN, 0.65);
    if (game.best > 0) drawTextCentered(ctx, `最高纪录 ${game.best}`, width / 2, 160, 12, GREEN);
    if (opts.medalCount) drawTextCentered(ctx, `勋章 ${opts.medalCount.unlocked} / ${opts.medalCount.total}`, width / 2, 176, 11, GREEN, 0.6);
    bullet('转头瞄准，自动开火', 202);
    bullet('敌人只从正前方 60° 内逼近', 224);
    bullet('轻拍镜腿：脉冲清场', 246);
    const pulse = 0.72 + 0.28 * Math.sin(game.t * 3.4);
    glowText('轻拍开始', 284, 20, pulse);
    drawTextCentered(ctx, '前后滑动：排行榜 / 勋章 / 灵敏度', width / 2, 312, 11, GREEN, 0.45);
    if (opts.status) drawTextCentered(ctx, opts.status, width / 2, 330, 10, GREEN, 0.4);
  } else if (game.phase === 'over') {
    glowText('防线失守', 88, 28);
    rule(114, 220);
    glowText(`得分 ${game.score}`, 146, 24);
    drawTextCentered(ctx, `最高 ${game.best}`, width / 2, 176, 13, GREEN);
    drawTextCentered(ctx, `坚守 ${formatTime(game.timeAlive)} · 第 ${game.level} 波 · 击杀 ${game.kills}`, width / 2, 198, 12, GREEN);
    drawTextCentered(ctx, `最高连击 ${game.comboMax} · 回血 ${game.healsGained} 次 · 脉冲 ${game.pulses} 次`, width / 2, 218, 12, GREEN, 0.75);
    if (opts.rankText) drawTextCentered(ctx, opts.rankText, width / 2, 240, 12, GREEN);
    if (opts.newMedals && opts.newMedals.length) drawTextCentered(ctx, `新勋章：${opts.newMedals.join('、')}`, width / 2, 258, 13, GREEN);
    const pulse = 0.72 + 0.28 * Math.sin(game.t * 3.4);
    glowText('轻拍再来一局', 290, 19, pulse);
  }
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
  drawTextCentered(ctx, '轻拍返回 · 前后滑动切换', width / 2, height - 24, 12, GREEN, 0.6);
}

export function drawLeaderboard(ctx, board, view) {
  const { width, height } = view;
  const t = board.time || 0;
  drawTextCentered(ctx, '排行榜', width / 2, 40, 26, GREEN);
  drawTextCentered(ctx, `${board.modeLabel || '正面防线'} · 最高分`, width / 2, 62, 12, GREEN, 0.6);
  drawTextRight(ctx, '名次', 86, 84, 10, GREEN, 0.4);
  drawText(ctx, '玩家', 96, 84, 10, GREEN, 0.4);
  drawTextRight(ctx, '分数', width - 78, 84, 10, GREEN, 0.4);
  drawTextRight(ctx, '坚守', width - 20, 84, 10, GREEN, 0.4);
  const entries = board.entries || [];
  if (board.loading) {
    drawTextCentered(ctx, '加载中…', width / 2, 176, 16, GREEN, 0.6);
  } else if (!entries.length) {
    drawTextCentered(ctx, board.error ? '排行榜暂时不可用' : '还没有成绩', width / 2, 168, 16, GREEN, 0.6);
    if (board.error) drawTextCentered(ctx, String(board.error).slice(0, 24), width / 2, 194, 12, GREEN, 0.4);
  } else {
    entries.slice(0, 7).forEach((row, i) => {
      const y = 108 + i * 26;
      const self = !!row.self;
      if (self) withAlpha(ctx, 0.8, () => { ctx.fillStyle = GREEN; ctx.fillRect(64, y - 10, 2, 22); });
      drawTextRight(ctx, `${row.rank}`, 86, y, 13, GREEN, self ? 1 : 0.6);
      drawText(ctx, String(row.name || '玩家').slice(0, 10), 96, y, 14, GREEN, self ? 1 : 0.6);
      drawTextRight(ctx, `${row.score}`, width - 78, y, 14, GREEN, self ? 1 : 0.6);
      drawTextRight(ctx, formatTime(row.dist ?? 0), width - 20, y, 11, GREEN, 0.4);
    });
  }
  const me = board.me;
  const footerY = height - 52;
  if (board.signedIn && me) drawTextCentered(ctx, `我的排名 ${me.rank} / ${me.total} · 最高 ${me.score}`, width / 2, footerY, 13, GREEN);
  else if (board.signedIn) drawTextCentered(ctx, '本模式暂无我的成绩', width / 2, footerY, 13, GREEN, 0.6);
  else drawTextCentered(ctx, '未登录 · 轻拍登录 Rokid 账号', width / 2, footerY, 13, GREEN, 0.6 + 0.4 * Math.sin(t * 3));
  if (board.message) drawTextCentered(ctx, String(board.message).slice(0, 30), width / 2, height - 74, 11, GREEN, 0.4);
  drawTextCentered(ctx, '轻拍 登录 / 刷新 · 前后滑动 切换', width / 2, height - 24, 12, GREEN, 0.6);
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
    drawTextCentered(ctx, '之后可在 前后滑动 → 灵敏度 重新测试', width / 2, height - 12, 10, GREEN, 0.45);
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

const HOME_KINDS = ['drone', 'barrel', 'blocker', 'armor'];
const HOME_INFO = {
  drone: ['掠影', '最快的空袭者 · 左右滑翔'],
  barrel: ['裂变核', '击毁会连锁爆炸 · 越近跳得越快'],
  blocker: ['盾卫', '两层护盾 · 中弹碎板'],
  armor: ['巨像', '重甲步行者 · 背鳍就是血量'],
};
const HOME_SLOT = 4; // seconds per monster

function drawHome(ctx, game, view, opts) {
  const { width, height } = view;
  const T = game.t;
  const drift = Math.sin(T * 0.13) * 0.05;
  const basis = cameraBasis(drift, -0.03);
  const roll = 0;
  const fake = { ...game, yaw: drift, pitch: -0.03, roll: 0 };

  // sky, skyline
  drawSky(ctx, fake, view, basis);
  drawCity(ctx, fake, view, basis);
  // banded sun behind the showcase
  const sunX = 352, sunY = 176, sunR = 74;
  for (let i = 0; i < 12; i += 1) {
    const y = sunY - sunR + i * 7.2;
    if (y > sunY + 2) break;
    const h = Math.sqrt(Math.max(0, sunR * sunR - (y - sunY) * (y - sunY)));
    const gap = i > 5 ? (i - 5) * 0.9 : 0;
    withAlpha(ctx, 0.16 + 0.01 * i, () => { ctx.fillStyle = GREEN; ctx.fillRect(sunX - h, y, h * 2, Math.max(1, 3.4 - gap * 0.5)); });
  }
  // scrolling perspective floor
  withAlpha(ctx, 0.5, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = -36; x <= 36; x += 4) {
      const a = project([x, GROUND_Y, 1.2], view, basis, 0, roll);
      const b = project([x, GROUND_Y, 70], view, basis, 0, roll);
      if (a && b) { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
    }
    ctx.stroke();
  });
  const scroll = (T * 3) % 3;
  for (let k = 0; k < 22; k += 1) {
    const z = 1.5 + k * 3 - scroll;
    if (z < 1.2) continue;
    const a = project([-40, GROUND_Y, z], view, basis, 0, roll);
    const b = project([40, GROUND_Y, z], view, basis, 0, roll);
    if (!a || !b) continue;
    withAlpha(ctx, clamp(0.7 - z / 70, 0.08, 0.6), () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; line(ctx, a.x, a.y, b.x, b.y); });
  }

  // monster showcase (right): a real game model on a hologram pedestal
  const slot = Math.floor(T / HOME_SLOT);
  const kind = HOME_KINDS[slot % HOME_KINDS.length];
  const local = T - slot * HOME_SLOT;
  const sa = Math.atan((sunX - view.cx) / view.focal) + drift;
  const d = kind === 'armor' ? 8.2 : kind === 'drone' ? 5.6 : 7.4;
  const yByKind = { drone: -0.15, barrel: -0.35, blocker: -0.25, armor: -0.25 };
  const R0 = { drone: 0.42, barrel: 0.5, blocker: 0.62, armor: 0.5 };
  const spin = sa + Math.sin(T * 0.9) * 0.55; // sway toward the viewer, never side-on
  const show = {
    kind, r: R0[kind], hp: kind === 'armor' ? 3 : kind === 'blocker' ? 2 : 1, maxHp: kind === 'armor' ? 3 : kind === 'blocker' ? 2 : 1,
    x: d * Math.sin(sa), z: d * Math.cos(sa), y: yByKind[kind], d: 14, a: spin, phase: slot * 1.7,
    alive: local < HOME_SLOT - 0.3, bornAt: game.t - local, deadAt: game.t - (local - (HOME_SLOT - 0.3)), flash: 0,
  };
  const ped = project([show.x, GROUND_Y + 0.02, show.z], view, basis, 0, roll);
  if (ped) {
    withAlpha(ctx, 0.5, () => {
      ctx.strokeStyle = GREEN; ctx.lineWidth = 1;
      for (const [rw, rh] of [[46, 9], [30, 6]]) {
        ctx.beginPath();
        for (let i = 0; i <= 32; i += 1) {
          const q = (i / 32) * Math.PI * 2;
          const x = ped.x + Math.cos(q) * rw, y = ped.y + Math.sin(q) * rh;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    });
    if (!LOW_FX) {
      // projector beam: a few rising scan lines above the pedestal
      for (let i = 0; i < 4; i += 1) {
        const k = ((T * 0.6 + i / 4) % 1);
        const y = ped.y - k * 110;
        const w = 44 - k * 18;
        withAlpha(ctx, 0.35 * (1 - k), () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; line(ctx, ped.x - w, y, ped.x + w, y); });
      }
    }
  }
  drawWireObject(ctx, { ...game, t: T }, view, basis, show);
  const [name, trait] = HOME_INFO[kind];
  const labelY = ped ? ped.y + 26 : 260;
  ctx.fillStyle = '#000000';
  ctx.fillRect(sunX - 92, labelY - 13, 184, 54);
  drawTextCentered(ctx, name, sunX, labelY, 17, GREEN, local < 0.3 ? local / 0.3 : 1);
  drawTextCentered(ctx, trait, sunX, labelY + 19, 10, GREEN, 0.6);
  HOME_KINDS.forEach((k, i) => {
    const x = sunX - 21 + i * 14;
    withAlpha(ctx, k === kind ? 0.95 : 0.3, () => circle(ctx, x, labelY + 36, 2.2, GREEN, null));
  });

  // left column sits on a clean panel: black is "off" on the glasses, so
  // this simply removes the floor lines behind the text
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, 236, height - 26);
  for (let i = 0; i < 6; i += 1) {
    withAlpha(ctx, 1 - i / 6, () => { ctx.fillStyle = '#000000'; ctx.fillRect(236 + i * 6, 0, 6, height - 26); });
  }
  withAlpha(ctx, 0.25, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; line(ctx, 14, 22, 14, height - 40); });
  // left column
  const L = 28;
  drawText(ctx, 'ROKID  ·  3DoF', L, 30, 10, GREEN, 0.45);
  drawText(ctx, GAME_NAME, L - 1, 70, 36, GREEN, 0.22);
  drawText(ctx, GAME_NAME, L + 1, 70, 36, GREEN, 0.22);
  drawText(ctx, GAME_NAME, L, 70, 36, GREEN, 1);
  drawText(ctx, GAME_TAGLINE, L + 2, 102, 13, GREEN, 0.7);
  withAlpha(ctx, 0.5, () => { ctx.strokeStyle = GREEN; ctx.lineWidth = 1; line(ctx, L, 118, L + 186, 118); });
  const rows = [
    ['head', '小幅转头瞄准，自动开火'],
    ['tap', '轻拍镜腿，脉冲清场'],
    ['heart', '击杀回血，守住防线'],
  ];
  rows.forEach(([icon, text], i) => {
    const y = 142 + i * 26;
    const ix = L + 8;
    withAlpha(ctx, 0.9, () => {
      ctx.strokeStyle = GREEN; ctx.fillStyle = GREEN; ctx.lineWidth = 1.3;
      if (icon === 'head') {
        circle(ctx, ix, y, 6, null, GREEN, 1.3);
        line(ctx, ix - 13, y, ix - 9, y - 3); line(ctx, ix - 13, y, ix - 9, y + 3);
        line(ctx, ix + 13, y, ix + 9, y - 3); line(ctx, ix + 13, y, ix + 9, y + 3);
      } else if (icon === 'tap') {
        // glasses outline with a tap ripple on the temple
        rectStroke(ctx, ix - 11, y - 4, 9, 7); rectStroke(ctx, ix + 2, y - 4, 9, 7);
        line(ctx, ix + 11, y - 2, ix + 15, y - 2);
        withAlpha(ctx, 0.6 + 0.4 * Math.sin(T * 4), () => circle(ctx, ix + 15, y - 2, 3, null, WHITE, 1));
      } else {
        heartPath(ctx, ix, y + 1, 13); ctx.fill();
      }
    });
    drawText(ctx, text, L + 30, y, 13, GREEN, 0.9);
  });
  // start button
  const bx = L, by = 232, bw = 170, bh = 34;
  const pulse = 0.7 + 0.3 * Math.sin(T * 3.4);
  withAlpha(ctx, 0.12 * pulse, () => { ctx.fillStyle = GREEN; ctx.fillRect(bx, by, bw, bh); });
  withAlpha(ctx, 0.9, () => {
    ctx.strokeStyle = GREEN; ctx.lineWidth = 1.5;
    const c = 8;
    for (const [x, y, sx, sy] of [[bx, by, 1, 1], [bx + bw, by, -1, 1], [bx, by + bh, 1, -1], [bx + bw, by + bh, -1, -1]]) {
      line(ctx, x, y, x + sx * c, y); line(ctx, x, y, x, y + sy * c);
    }
  });
  drawTextCentered(ctx, '轻拍开始', bx + bw / 2, by + bh / 2, 18, WHITE, pulse);
  if (opts.firstRun) drawText(ctx, '首次游玩：先做 20 秒灵敏度测试', L, by + bh + 16, 10, GREEN, 0.65);
  else if (opts.sens) drawText(ctx, `灵敏度 ${Number(opts.sens.yaw).toFixed(2)}×`, L, by + bh + 16, 10, GREEN, 0.5);

  // top-right: best + medals
  if (game.best > 0) {
    const txt = String(game.best);
    drawText(ctx, '最高', width - 24 - pixelTextWidth(txt, 2) - 30, 24, 10, GREEN, 0.5);
    drawPixelText(ctx, txt, width - 24 - pixelTextWidth(txt, 2), 17, 2, GREEN);
  }
  if (opts.medalCount) drawTextRight(ctx, `勋章 ${opts.medalCount.unlocked} / ${opts.medalCount.total}`, width - 24, 44, 10, GREEN, 0.55);
  // footer on its own clean strip
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, height - 26, width, 26);
  drawTextCentered(ctx, '前后滑动：排行榜 · 勋章 · 灵敏度', width / 2, height - 14, 10, GREEN, 0.45);
  if (opts.status) drawTextRight(ctx, opts.status, width - 12, height - 30, 9, GREEN, 0.35);
}

// -------------------------------------------------------------------- api ----

export function draw(ctx, game, options = {}) {
  const view = game.view || DEFAULT_VIEW;
  const opts = options || {};
  const basis = cameraBasis(game.yaw, game.pitch);
  const style = opts.style || RENDER_STYLE;
  LOW_FX = !!opts.lowFx;
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, view.width, view.height);
  if (opts.devInfo) drawText(ctx, String(opts.devInfo).slice(0, 52), 6, 9, 8, WHITE);

  const world = () => {
    drawSky(ctx, game, view, basis);
    drawCity(ctx, game, view, basis);
    drawGround(ctx, game, view, basis);
  };
  if (opts.board) { world(); drawLeaderboard(ctx, { ...opts.board, time: game.t }, view); return; }
  if (opts.medals) { world(); drawMedals(ctx, view, opts.medals, opts.sprites || null); return; }
  if (opts.sensitivity) { drawSky(ctx, game, view, basis); drawSensitivity(ctx, game, view, opts.sensitivity); return; }
  if (game.phase === 'ready' && !opts.tutorial && !opts.calibrating && !opts.overlayOnly) { drawHome(ctx, game, view, opts); return; }

  if (!opts.overlayOnly) {
    const lock = game.phase === 'playing' ? game.targetUnderCrosshair() : null;
    const showHud = opts.hud !== false;
    const cleanScene = game.phase !== 'playing' || opts.paused || opts.calibrating;
    world();
    if (!cleanScene) {
      drawEnemies(ctx, game, view, basis, showHud && lock ? lock.object.id : null, style, opts.sprites || null);
      drawEffects(ctx, game, view, basis);
    }
    if (showHud && game.phase === 'playing' && !opts.paused) {
      drawReticle(ctx, game, view, lock);
      drawHud(ctx, game, view, basis);
    }
  }
  drawOverlay(ctx, game, view, opts);
}

export { DEFAULT_VIEW };
