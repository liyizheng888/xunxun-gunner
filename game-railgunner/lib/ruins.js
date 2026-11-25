// The battlefield: a ruined street. All geometry is generated once (seeded, so
// it never changes between runs) as world-space polylines; the renderer only
// projects it, batching each depth layer into one fill + one or two strokes.
//
// Layers are drawn far to near. Every wall is filled black first, which hides
// the lines behind it and reads as a solid, dark building on the green display.
// Brightness stays under 40% so monsters (85–100%) always stand out, and the
// middle of the street is kept low and open because that is where they come from.

const DEG = Math.PI / 180;
export const RUIN_GROUND = -1.06;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One broken building: jagged front wall, a side wall toward the street, floors, windows and rebar. */
function building(r, a, d, w, h, lean) {
  const ca = Math.cos(a), sa = Math.sin(a);
  // local (u right, y up, v away from the player) -> world
  const at = (u, y, v = 0) => {
    const uu = u + (y - RUIN_GROUND) * lean;
    return [(d + v) * sa + uu * ca, y, (d + v) * ca - uu * sa];
  };
  const G = RUIN_GROUND;
  const walls = [], detail = [];
  const n = 4 + Math.floor(r() * 2);
  const tops = [];
  const peak = r() < 0.5 ? 0 : n; // the side that is still standing
  for (let i = 0; i <= n; i += 1) {
    const away = Math.abs(i - peak) / n;
    tops.push(G + h * Math.max(0.28, 1 - away * (0.35 + r() * 0.5)));
  }
  const front = [at(-w / 2, G)];
  for (let i = 0; i <= n; i += 1) {
    const u = -w / 2 + (w * i) / n;
    front.push(at(u, tops[i]));
    // broken masonry: drop straight down before the next column
    if (i < n && Math.abs(tops[i] - tops[i + 1]) > h * 0.14) front.push(at(u + (w / n) * 0.7, tops[i] - h * 0.05));
  }
  front.push(at(w / 2, G));
  walls.push(front);
  // the side facing the street
  const s = a > 0 ? -1 : 1;
  const edge = s < 0 ? tops[0] : tops[n];
  walls.push([at(s * w / 2, G), at(s * w / 2, edge), at(s * w / 2, G + (edge - G) * (0.55 + r() * 0.35), w * 0.35), at(s * w / 2, G + (edge - G) * 0.5, w * 0.7), at(s * w / 2, G, w * 0.7)]);
  const topAt = (u) => {
    const k = ((u + w / 2) / w) * n, i = Math.min(n - 1, Math.max(0, Math.floor(k)));
    return tops[i] + (tops[i + 1] - tops[i]) * (k - i);
  };
  // surviving window openings, floor by floor
  for (let y = G + 1.0; y < G + h * 0.9; y += 1.5) {
    for (let c = 0; c < n; c += 1) {
      const u0 = -w / 2 + (w * (c + 0.28)) / n, u1 = u0 + (w / n) * 0.45;
      if (Math.min(topAt(u0), topAt(u1)) < y + 1.0 || r() < 0.4) continue;
      const broken = r() < 0.4;
      detail.push(broken
        ? [at(u0, y + 0.8), at(u0, y), at(u1, y), at(u1, y + 0.35)]
        : [at(u0, y), at(u0, y + 0.8), at(u1, y + 0.8), at(u1, y), at(u0, y)]);
    }
  }
  // bent rebar sticking out of the break
  for (let i = 0; i < 3; i += 1) {
    const u = -w / 2 + w * (0.15 + r() * 0.7), y = topAt(u), k = 0.35 + r() * 0.6;
    detail.push([at(u, y - 0.1), at(u + (r() - 0.5) * 0.3, y + k * 0.7), at(u + (r() - 0.5) * 0.9, y + k)]);
  }
  return { a, walls, detail, span: Math.atan2(w, d) };
}

/** Far away only the front outline matters. */
const silhouette = (b) => ({ ...b, walls: b.walls.slice(0, 1), detail: [] });

/** A heap of slabs on the ground. */
function rubble(r, a, d, size) {
  const ca = Math.cos(a), sa = Math.sin(a);
  const at = (u, y) => [d * sa + u * ca, RUIN_GROUND + y, d * ca - u * sa];
  const pts = [at(-size, 0)];
  for (let i = 0; i < 4; i += 1) pts.push(at(-size * 0.75 + i * size * 0.5, size * (0.2 + r() * 0.5) * (i === 0 || i === 3 ? 0.6 : 1)));
  pts.push(at(size, 0));
  return { a, walls: [pts], detail: [[pts[1], at(0, 0), pts[3]], [at(size * 0.4, 0), pts[4]]], span: Math.atan2(size * 2, d) };
}

/** A burnt-out car body. */
function wreck(a, d, turn) {
  const x0 = d * Math.sin(a), z0 = d * Math.cos(a), c = Math.cos(turn), s = Math.sin(turn);
  const at = (u, y, v) => [x0 + u * c + v * s, RUIN_GROUND + y, z0 - u * s + v * c];
  const side = (v) => [at(-1.5, 0.1, v), at(-1.5, 0.55, v), at(-0.8, 0.62, v), at(-0.45, 1.0, v), at(0.5, 0.95, v), at(0.85, 0.55, v), at(1.5, 0.45, v), at(1.5, 0.05, v)];
  const near = side(-0.6), far = side(0.6);
  return { a, walls: [far, near], detail: [1, 3, 4, 6].map((i) => [near[i], far[i]]).concat([[at(-0.35, 0.6, -0.6), at(-0.3, 0.92, -0.6), at(0.4, 0.88, -0.6), at(0.65, 0.55, -0.6)]]), span: Math.atan2(3, d) };
}

/** A street light knocked over to one side. */
function lamp(a, d, tilt) {
  const ca = Math.cos(a), sa = Math.sin(a);
  const at = (u, y) => [d * sa + u * ca, RUIN_GROUND + y, d * ca - u * sa];
  return { a, walls: [], detail: [[at(0, 0), at(tilt * 1.2, 2.6), at(tilt * 1.2 + Math.sign(tilt) * 0.9, 2.3)]], span: 0.1 };
}

/** The collapsed overpass closing off the end of the street. */
function overpass(side) {
  const D = 46;
  const at = (u, y, v = 0) => [u * side, RUIN_GROUND + y, D + v];
  return {
    a: side * 14 * DEG,
    walls: [
      [at(19, 0), at(19, 4.4), at(18, 4.4), at(18, 0)],
      [at(10.5, 0), at(10.5, 4.4), at(9.7, 4.4), at(9.7, 0)],
      [at(24, 4.4), at(24, 5.5), at(8, 5.5), at(7.3, 5.0), at(6.6, 5.2), at(6.2, 4.4)],
      [at(7.2, 4.4), at(6.2, 4.7), at(2.2, 0.4), at(3.0, 0)], // the span that came down
    ],
    detail: [[at(6.2, 5.0), at(5.5, 5.2), at(5.1, 4.8)], [at(6.4, 4.6), at(5.6, 4.3)], [at(22, 5.5), at(22, 6.1), at(12, 6.1), at(11.6, 5.5)], [at(4.0, 2.0), at(5.0, 1.2)]],
    span: 20 * DEG,
  };
}

function build() {
  const r = rng(20261125);
  const far = [], mid = [], near = [];
  for (let deg = -176; deg < 180; deg += 11) {
    const a = (deg + (r() - 0.5) * 4) * DEG;
    far.push(silhouette(building(r, a, 60 + r() * 10, 6 + r() * 4, 6 + r() * 9, (r() - 0.5) * 0.06)));
  }
  for (let deg = -170; deg < 180; deg += 14) {
    if (Math.abs(deg) < 20) continue; // the street stays open
    mid.push(building(r, (deg + (r() - 0.5) * 4) * DEG, 38 + r() * 5, 6 + r() * 2.5, 6 + r() * 5, (r() - 0.5) * 0.12));
  }
  mid.push(overpass(1), overpass(-1));
  for (const deg of [-150, -112, -74, -52, -32, 32, 52, 74, 112, 150]) {
    near.push(building(r, deg * DEG, 25 + r() * 4, 5.5 + r() * 1.5, 6 + r() * 3, (r() - 0.5) * 0.1));
  }
  for (const [deg, d, size] of [[-33, 14, 1.3], [-27, 22, 1.7], [-38, 10, 0.9], [33, 13, 1.1], [28, 20, 1.6], [39, 10.5, 1], [-12, 36, 1.8], [14, 38, 2], [70, 13, 1.4], [-70, 13, 1.4]]) near.push(rubble(r, deg * DEG, d, size));
  near.push(wreck(-21 * DEG, 25, 0.5), wreck(24 * DEG, 17, -0.9), wreck(60 * DEG, 15, 0.3));
  near.push(lamp(-31 * DEG, 12, 1), lamp(31 * DEG, 18, -0.5), lamp(-29 * DEG, 28, -0.9), lamp(30 * DEG, 30, 1.2));
  // cracks and a blast crater in the road
  const road = [];
  for (const [deg, d0, len] of [[-18, 8, 9], [-6, 15, 8], [10, 9, 7], [19, 14, 10], [2, 24, 9]]) {
    let a = deg * DEG, d = d0;
    const pts = [];
    for (let i = 0; i < 5; i += 1) {
      pts.push([d * Math.sin(a), RUIN_GROUND, d * Math.cos(a)]);
      a += (r() - 0.5) * 5 * DEG; d += len / 4;
    }
    road.push(pts);
  }
  for (const [x, z, rad] of [[-3.2, 15, 1.5], [5.5, 22, 2]]) {
    const pts = [];
    for (let i = 0; i <= 10; i += 1) {
      const t = (i / 10) * Math.PI * 2, k = rad * (0.8 + (i % 10 ? r() * 0.4 : 0.2));
      pts.push([x + Math.cos(t) * k, RUIN_GROUND, z + Math.sin(t) * k]);
    }
    pts[10] = pts[0];
    road.push(pts);
  }
  return { layers: [{ items: far, wall: 0.17, detail: 0 }, { items: mid, wall: 0.27, detail: 0.13 }, { items: near, wall: 0.38, detail: 0.2 }], road };
}

export const RUINS = build();
/** Smoke columns: azimuth, distance, start height, sway phase. */
export const SMOKE = [[-24 * DEG, 44, 5, 0], [17 * DEG, 56, 6, 2.1], [52 * DEG, 40, 5, 4]];
