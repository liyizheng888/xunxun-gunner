// Procedural, animated monster meshes. Pure geometry + rotation helpers;
// projection and drawing stay in render.js.
//
// Local space: roughly a unit box, y up, the monster's FRONT faces +z
// (render.js turns it to face the player). Every mesh returns several layers
// so the renderer can light them differently on a single-green display:
//   edges  – the main silhouette (bright, glow pass)
//   accent – eyes, spikes, joints (brightest, drawn last)
//   faint  – fine detail: ribs, trails, hover rings (dim, dropped at distance)
//   faces  – translucent hologram panels (very low alpha fill)
//   cores  – glowing energy points { i, r, pulse }
//
// info = { hp, maxHp, urgency (0 far … 1 at the ring),
//          lod (0 full, 1 outline ~30 segments, 2 silhouette ~10–20 segments) }

export function rotateX([x, y, z], a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x, y * c - z * s, y * s + z * c];
}

export function rotateY([x, y, z], a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c + z * s, y, -x * s + z * c];
}

export function rotateZ([x, y, z], a) {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x * c - y * s, x * s + y * c, z];
}

const TAU = Math.PI * 2;

function makeBuilder() {
  const m = { verts: [], edges: [], accent: [], faint: [], faces: [], cores: [] };
  m.v = (p) => { m.verts.push(p); return m.verts.length - 1; };
  /** polyline through vertex indices into a layer; closed joins last→first */
  m.chain = (ids, layer = 'edges', closed = false) => {
    for (let i = 1; i < ids.length; i += 1) m[layer].push([ids[i - 1], ids[i]]);
    if (closed && ids.length > 2) m[layer].push([ids[ids.length - 1], ids[0]]);
  };
  m.ring = (n, fn, layer = 'edges') => {
    const ids = [];
    for (let i = 0; i < n; i += 1) ids.push(m.v(fn((i / n) * TAU, i)));
    m.chain(ids, layer, true);
    return ids;
  };
  return m;
}

// ------------------------------------------------------------- monsters ----

/**
 * 掠影 · wraith moth (drone). Faceted crystal body, two pairs of curved
 * membrane wings that beat, antennae, a glowing eye and a rippling tail.
 */
function drone(t, phase, info) {
  const m = makeBuilder();
  const lod = info.lod || 0;
  // crystal body: elongated octahedron
  const nose = m.v([0, 0, 0.3]);
  const tail = m.v([0, 0, -0.32]);
  const top = m.v([0, 0.09, 0.02]);
  const bot = m.v([0, -0.07, 0.02]);
  const lft = m.v([-0.09, 0, 0.02]);
  const rgt = m.v([0.09, 0, 0.02]);
  const eq = [top, rgt, bot, lft];
  m.chain(eq, 'edges', true);
  if (lod < 2) for (const e of eq) { m.edges.push([nose, e]); m.edges.push([tail, e]); }
  else m.edges.push([nose, tail]);
  for (let i = 0; i < 4; i += 1) {
    m.faces.push([nose, eq[i], eq[(i + 1) % 4]]);
    m.faces.push([tail, eq[i], eq[(i + 1) % 4]]);
  }
  m.cores.push({ i: m.v([0, 0.015, 0.2]), r: 0.055, pulse: 6 });

  // wings: leaf outline with a scalloped trailing edge, hinged on the body axis
  const beat = Math.sin(t * 9 + phase);
  const wing = (side, scale, zOff, flap) => {
    const outline = [
      [0.07, 0.02, 0.08], [0.24, 0.06, 0.16], [0.46, 0.05, 0.12], [0.6, 0.02, 0.0],
      [0.5, 0.0, -0.08], [0.4, 0.0, -0.03], [0.3, 0.0, -0.11], [0.18, 0.0, -0.07], [0.07, 0.0, -0.1],
    ];
    // far away the scalloped edge collapses to a 5-point leaf
    const pts = lod ? [outline[0], outline[2], outline[3], outline[4], outline[8]] : outline;
    const ids = pts.map(([x, y, z]) => {
      const p = rotateZ([x * scale, y, z * scale + zOff], flap);
      return m.v([p[0] * side, p[1], p[2]]);
    });
    m.chain(ids, 'edges', true);
    m.faces.push(ids);
    if (!lod) {
      // ribs from the root to the outline
      for (const k of [2, 3, 5]) m.faint.push([ids[0], ids[k]]);
    }
    return ids;
  };
  wing(1, 1, 0, 0.55 * beat + 0.12);
  wing(-1, 1, 0, -(0.55 * beat + 0.12));
  if (lod < 2) {
    const hind = Math.sin(t * 9 + phase - 0.9);
    wing(1, 0.62, -0.12, 0.45 * hind + 0.05);
    wing(-1, 0.62, -0.12, -(0.45 * hind + 0.05));
  }

  if (!lod) {
    // antennae
    for (const s of [-1, 1]) {
      // swept up over the back, so they point at the player in the dive pose
      const a = m.v([0.03 * s, 0.06, 0.24]);
      const b = m.v([0.1 * s, 0.26, 0.24]);
      const c = m.v([0.17 * s, 0.4 + 0.02 * Math.sin(t * 5 + s), 0.16]);
      m.chain([a, b, c], 'accent');
    }
    // rippling tail
    const ids = [tail];
    for (let k = 1; k <= 4; k += 1) {
      ids.push(m.v([Math.sin(t * 7 - k * 0.9 + phase) * 0.035 * k, -0.01 * k, -0.32 - k * 0.1]));
    }
    m.chain(ids, 'faint');
  }
  return m;
}

/**
 * 裂变核 · volatile core (barrel). A hot core inside a three-ring gyroscope
 * cage, with spikes that pulse faster and further the closer it gets.
 */
function barrel(t, phase, info) {
  const m = makeBuilder();
  const lod = info.lod || 0;
  const urgency = info.urgency || 0;
  const rate = 3 + urgency * 9;
  const throb = 0.5 + 0.5 * Math.sin(t * rate + phase);
  m.cores.push({ i: m.v([0, 0, 0]), r: 0.15 + 0.03 * throb, pulse: rate });
  // inner shell: two crossed circles
  if (!lod) {
    m.ring(10, (a) => [Math.cos(a) * 0.13, Math.sin(a) * 0.13, 0], 'faint');
    m.ring(10, (a) => [0, Math.sin(a) * 0.13, Math.cos(a) * 0.13], 'faint');
  }
  // gyroscope cage (two rings, coarser, at a distance)
  const n = lod === 2 ? 6 : lod ? 8 : 16;
  const allRings = [
    { tilt: 0, spin: t * 1.7 + phase, r: 0.33 },
    { tilt: 1.05, spin: -t * 1.3 + phase, r: 0.3 },
    { tilt: -1.05, spin: t * 1.1 + phase * 0.5, r: 0.27 },
  ];
  const rings = lod === 2 ? allRings.slice(0, 2) : allRings;
  for (const ring of rings) {
    m.ring(n, (a) => {
      let p = [Math.cos(a) * ring.r, 0, Math.sin(a) * ring.r];
      p = rotateX(p, ring.tilt);
      return rotateY(p, ring.spin);
    });
  }
  // spikes along the cube diagonals
  const len = 0.16 + 0.1 * throb + 0.06 * urgency;
  const spin = t * 0.6 + phase;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const d = rotateY([sx, sy, sz].map((c) => c / Math.sqrt(3)), spin);
    const a = m.v(d.map((c) => c * 0.14));
    const b = m.v(d.map((c) => c * (0.14 + len)));
    m.accent.push([a, b]);
  }
  return m;
}

/**
 * 盾卫 · bulwark (blocker). A segmented hexagonal energy shield with an eye
 * slit, carried by a hovering pylon. Shield plates break away as it is hit.
 */
function blocker(t, phase, info) {
  const m = makeBuilder();
  const lod = info.lod || 0;
  const hp = info.hp ?? 2;
  const maxHp = info.maxHp ?? 2;
  const breathe = 1 + 0.03 * Math.sin(t * 2.4 + phase);
  const z = 0.16;
  const R0 = 0.24 * breathe;
  const R1 = 0.5 * breathe;
  const lost = Math.max(0, maxHp - hp); // plates knocked out
  const broken = new Set(lost >= 1 ? [1, 4] : []);
  if (lod === 2) {
    // silhouette: the outer hexagon (with gaps where plates broke) + the pylon
    const hex = [];
    for (let k = 0; k < 6; k += 1) hex.push(m.v([Math.cos((k / 6) * TAU + Math.PI / 2 - TAU / 12) * R1, Math.sin((k / 6) * TAU + Math.PI / 2 - TAU / 12) * R1 + 0.05, z]));
    for (let k = 0; k < 6; k += 1) if (!broken.has(k)) m.edges.push([hex[k], hex[(k + 1) % 6]]);
    m.edges.push([m.v([0, 0.3, -0.12]), m.v([0, -0.4, -0.12])]);
    m.cores.push({ i: m.v([0, 0.05, z + 0.05]), r: 0.05, pulse: 4 });
    return m;
  }
  for (let k = 0; k < 6; k += 1) {
    if (broken.has(k)) continue;
    const c = (k / 6) * TAU + Math.PI / 2;
    const half = (TAU / 12) * 0.86;
    const gapOut = 0.02 * Math.sin(t * 3 + k + phase) + 0.01;
    const pts = [
      [Math.cos(c - half) * R0, Math.sin(c - half) * R0],
      [Math.cos(c - half) * (R1 + gapOut), Math.sin(c - half) * (R1 + gapOut)],
      [Math.cos(c + half) * (R1 + gapOut), Math.sin(c + half) * (R1 + gapOut)],
      [Math.cos(c + half) * R0, Math.sin(c + half) * R0],
    ].map(([x, y]) => m.v([x, y + 0.05, z + 0.03 * Math.cos(k)]));
    m.chain(pts, 'edges', true);
    m.faces.push(pts);
    if (!lod) {
      // circuit trace on each plate
      const mid = m.v([Math.cos(c) * (R0 + R1) * 0.5, Math.sin(c) * (R0 + R1) * 0.5 + 0.05, z + 0.01]);
      m.faint.push([pts[0], mid], [mid, pts[2]]);
    }
  }
  // cracked stubs where plates broke off
  if (lost >= 1 && !lod) {
    for (const k of broken) {
      const c = (k / 6) * TAU + Math.PI / 2;
      const a = m.v([Math.cos(c) * R0, Math.sin(c) * R0 + 0.05, z]);
      const b = m.v([Math.cos(c + 0.25) * (R0 + 0.1), Math.sin(c + 0.25) * (R0 + 0.1) + 0.05, z]);
      const d = m.v([Math.cos(c - 0.2) * (R0 + 0.07), Math.sin(c - 0.2) * (R0 + 0.07) + 0.05, z]);
      m.chain([b, a, d], 'faint');
    }
  }
  // eye slit: a diamond that narrows when it blinks
  const open = Math.sin(t * 0.9 + phase) > 0.93 ? 0.2 : 1;
  const eye = [[0, 0.17], [0.06, 0.05], [0, 0.05 - 0.12 * open], [-0.06, 0.05]].map(([x, y]) => m.v([x, y, z + 0.04]));
  m.chain(eye, 'accent', true);
  m.cores.push({ i: m.v([0, 0.05, z + 0.05]), r: 0.05, pulse: 4 });
  // pylon behind the shield
  const top = m.v([0, 0.3, -0.12]);
  const base = m.v([0, -0.4, -0.12]);
  m.edges.push([top, base]);
  for (const s of [-1, 1]) {
    const strut = m.v([0.36 * s, 0.05, z - 0.02]);
    m.chain([top, strut, base], lod ? 'edges' : 'faint');
  }
  if (!lod) {
    // hover ring with rotating ticks
    const spin = t * 2.2 + phase;
    m.ring(10, (a) => [Math.cos(a + spin) * 0.22, -0.48, Math.sin(a + spin) * 0.22 - 0.1], 'faint');
    for (let k = 0; k < 3; k += 1) {
      const a = spin * 1.5 + (k / 3) * TAU;
      const p = m.v([Math.cos(a) * 0.22, -0.48, Math.sin(a) * 0.22 - 0.1]);
      const q = m.v([Math.cos(a) * 0.3, -0.48, Math.sin(a) * 0.3 - 0.1]);
      m.accent.push([p, q]);
    }
  }
  return m;
}

/**
 * 巨像 · strider (armor). Armoured dome on six articulated legs walking in a
 * tripod gait, a scanning eye band, and dorsal plates — one breaks per hit.
 */
function armor(t, phase, info) {
  const m = makeBuilder();
  const lod = info.lod || 0;
  const hp = info.hp ?? 3;
  const n = lod === 2 ? 5 : lod ? 6 : 8;
  const bodyY = 0.02 + 0.015 * Math.sin(t * 6 + phase);
  // dome: latitude rings + meridians (fewer at a distance)
  const lat = lod ? [[0.34, 0], [0.2, 0.22]] : [[0.34, 0], [0.29, 0.13], [0.17, 0.24]];
  const rings = lat.map(([r, y], li) => (lod === 2 && li > 0 ? null : m.ring(n, (a) => [Math.cos(a) * r, y + bodyY, Math.sin(a) * r])));
  const apex = m.v([0, 0.28 + bodyY, 0]);
  for (let i = 0; i < n; i += 1) {
    const chain = [rings[0][i]];
    for (let li = 1; li < rings.length; li += 1) if (rings[li]) chain.push(rings[li][i]);
    chain.push(apex);
    m.chain(chain, 'edges');
    const j = (i + 1) % n;
    if (!lod && i % 2 === 0) m.faces.push([rings[0][i], rings[0][j], rings[1][j], rings[1][i]]);
  }
  // belly plate
  if (!lod) {
    const belly = m.ring(n, (a) => [Math.cos(a) * 0.24, -0.08 + bodyY, Math.sin(a) * 0.24], 'faint');
    for (let i = 0; i < n; i += 2) m.faint.push([belly[i], rings[0][i]]);
  }
  // scanning eye band on the front (+z)
  const scan = Math.sin(t * 2.1 + phase) * 0.7;
  const band = [];
  for (let k = -3; k <= 3; k += 1) {
    const a = Math.PI / 2 + k * 0.17;
    band.push(m.v([Math.cos(a) * 0.335, 0.06 + bodyY, Math.sin(a) * 0.335]));
  }
  m.chain(band, 'accent');
  const ea = Math.PI / 2 + scan * 0.5;
  m.cores.push({ i: m.v([Math.cos(ea) * 0.34, 0.06 + bodyY, Math.sin(ea) * 0.34]), r: 0.06, pulse: 5 });
  // dorsal plates = remaining hit points
  for (let k = 0; k < Math.max(0, Math.min(4, hp)); k += 1) {
    const z = 0.1 - k * 0.1;
    const a = m.v([-0.05, 0.22 + bodyY, z]);
    const b = m.v([0, 0.36 + bodyY, z - 0.03]);
    const c = m.v([0.05, 0.22 + bodyY, z]);
    m.chain([a, b, c], 'accent');
  }
  // six legs, tripod gait
  for (let k = 0; k < 6; k += 1) {
    const side = k < 3 ? -1 : 1;
    const row = (k % 3) - 1; // -1 back, 0 mid, 1 front
    const group = (k + (side > 0 ? 1 : 0)) % 2;
    const cyc = t * 6 + phase + group * Math.PI;
    const lift = Math.max(0, Math.sin(cyc)) * 0.1;
    const swing = Math.cos(cyc) * 0.07;
    const ang = (side > 0 ? 0 : Math.PI) + row * 0.55 * -side;
    const dir = [Math.cos(ang), Math.sin(ang)];
    const hip = m.v([dir[0] * 0.3, 0.02 + bodyY, dir[1] * 0.3 + row * 0.04]);
    const foot = m.v([dir[0] * 0.72, -0.46 + lift, dir[1] * 0.72 + swing]);
    if (lod === 2) { m.edges.push([hip, foot]); continue; }
    const knee = m.v([dir[0] * 0.55, 0.24 + bodyY + lift * 0.5, dir[1] * 0.55 + swing * 0.5]);
    m.chain([hip, knee, foot], 'edges');
    if (!lod) {
      const toe = m.v([dir[0] * 0.8, -0.48 + lift, dir[1] * 0.8 + swing]);
      m.faint.push([foot, toe]);
      m.accent.push([knee, m.v([dir[0] * 0.55, 0.28 + bodyY + lift * 0.5, dir[1] * 0.55 + swing * 0.5])]);
    }
  }
  return m;
}

const BUILDERS = { drone, armor, barrel, blocker };

// gentle whole-body motion; the meshes animate their own parts
const SPIN = {
  // the moth dives at the player back-first, so its wings open toward the camera
  drone: { yawAmp: 0.16, yawSpeed: 1.1, pitchAmp: 0.08, pitchSpeed: 1.7, basePitch: 1.05 },
  armor: { yawAmp: 0.12, yawSpeed: 0.7 },
  barrel: { pitchAmp: 0.15, pitchSpeed: 0.8 },
  blocker: { yawAmp: 0.08, yawSpeed: 0.9 },
};

/** How big each monster is drawn relative to its hit radius. */
export const VISUAL_SCALE = { drone: 1.75, barrel: 1.3, blocker: 1.2, armor: 1.65 };

/** Returns the layered mesh for an object kind at time t. */
export function buildMesh(kind, t, phase = 0, info = {}) {
  const builder = BUILDERS[kind];
  if (!builder) return null;
  const m = builder(t, phase, info);
  const spin = SPIN[kind] || {};
  const yaw = spin.yawAmp ? spin.yawAmp * Math.sin((spin.yawSpeed || 1) * t + phase) : 0;
  const pitch = (spin.basePitch || 0) + (spin.pitchAmp ? spin.pitchAmp * Math.sin(spin.pitchSpeed * t + phase) : 0);
  return {
    verts: m.verts, edges: m.edges, accent: m.accent, faint: m.faint, faces: m.faces, cores: m.cores,
    yaw, pitch,
  };
}

export const MESH_KINDS = Object.keys(BUILDERS);

/** Display names, used by the title screen bestiary and the tutorial. */
export const MONSTER_NAMES = { drone: '掠影', barrel: '裂变核', blocker: '盾卫', armor: '巨像' };
