// Pure 3DoF math: camera basis, perspective projection, roll + lateral lean.
// No DOM, no host APIs — runs under `node --test`.
//
// World: x right, y up, z forward. Camera sits at the origin and only rotates
// (3DoF), plus a small lateral "lean" offset that fakes strafing.

export const TAU = Math.PI * 2;
export const NEAR = 0.15;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrapAngle(a) {
  let v = a % TAU;
  if (v <= -Math.PI) v += TAU;
  else if (v > Math.PI) v -= TAU;
  return v;
}

/** Vertical FOV -> focal length in pixels. */
export function createView(width = 480, height = 352, fovYDegrees = 72) {
  const focal = (height / 2) / Math.tan((fovYDegrees * Math.PI / 180) / 2);
  return { width, height, cx: width / 2, cy: height / 2, focal, fovY: fovYDegrees };
}

/** Orthonormal camera axes for a yaw/pitch pair. */
export function cameraBasis(yaw, pitch, out = { forward: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0] }) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  out.forward[0] = cp * sy; out.forward[1] = sp; out.forward[2] = cp * cy;
  out.right[0] = cy; out.right[1] = 0; out.right[2] = -sy;
  out.up[0] = -sp * sy; out.up[1] = cp; out.up[2] = -sp * cy;
  return out;
}

// every vertex of a frame shares one roll: work out its sin/cos once
let lastRoll = 0, lastCos = 1, lastSin = 0;

/**
 * Project a world point. `lean` shifts the world laterally (the player sways
 * left/right by tilting their head); `roll` rotates the screen plane.
 * Returns null when the point is behind the near plane.
 */
export function project(point, view, basis, lean = 0, roll = 0) {
  const dx = point[0] - lean, dy = point[1], dz = point[2];
  const { right, up, forward } = basis;
  const cx = dx * right[0] + dy * right[1] + dz * right[2];
  const cy = dx * up[0] + dy * up[1] + dz * up[2];
  const cz = dx * forward[0] + dy * forward[1] + dz * forward[2];
  if (cz < NEAR) return null;
  if (roll !== lastRoll) { lastRoll = roll; lastCos = Math.cos(roll); lastSin = Math.sin(roll); }
  const cr = lastCos, sr = lastSin;
  const rx = cx * cr + cy * sr;
  const ry = -cx * sr + cy * cr;
  const scale = view.focal / cz;
  return {
    x: view.cx + rx * scale,
    y: view.cy - ry * scale,
    z: cz,
    scale,
  };
}

/** Screen-space radius of a world-space sphere of radius r. */
export function screenRadius(worldRadius, scale) {
  return worldRadius * scale;
}

/** Yaw/pitch that points the camera at a world point (ignores lean/roll). */
export function lookAt(point) {
  const [x, y, z] = point;
  return {
    yaw: Math.atan2(x, z),
    pitch: Math.atan2(y, Math.hypot(x, z)),
  };
}

/** Shortest-path smoothing, for head-tracked values. */
export function smoothAngle(current, target, amount) {
  return wrapAngle(current + wrapAngle(target - current) * clamp(amount, 0, 1));
}

export function smoothValue(current, target, amount) {
  return current + (target - current) * clamp(amount, 0, 1);
}
