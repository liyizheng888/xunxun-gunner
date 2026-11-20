// Device pose helpers: quaternion -> relative yaw/pitch/roll, ported from the
// AIUI 3DoF spatial-menu reference. Pure functions, node-testable.
//
// The sensor world is the Android rotation-vector frame (Z up); the device's
// local forward is [0, 0, -1] with x right and y up. Comparing headings on the
// world horizontal plane avoids the axis crosstalk you get from
// inverse(base) * current when the user calibrates with a tilted head.

export function normalizeQuaternion(q) {
  const [x, y, z, w] = q;
  const len = Math.hypot(x, y, z, w) || 1;
  return [x / len, y / len, z / len, w / len];
}

export function rotateVectorByQuaternion(vector, quaternion) {
  const [vx, vy, vz] = vector;
  const [x, y, z, w] = normalizeQuaternion(quaternion);
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

export function multiplyQuaternions(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quaternionFromAxisAngle(axis, radians) {
  const [x, y, z] = axis;
  const half = radians / 2;
  return [x * Math.sin(half), y * Math.sin(half), z * Math.sin(half), Math.cos(half)];
}

export function isValidQuaternion(q) {
  return !!q && q.length >= 4 && Array.from(q).every(Number.isFinite) && Math.hypot(q[0], q[1], q[2], q[3]) > 1e-6;
}

/** Head look relative to a calibration pose. Returns { yaw, pitch, roll }. */
export function relativePose(base, current, previousYaw = 0) {
  const b = rotateVectorByQuaternion([0, 0, -1], base);
  const c = rotateVectorByQuaternion([0, 0, -1], current);
  const baseHorizontal = Math.hypot(b[0], b[1]);
  const currentHorizontal = Math.hypot(c[0], c[1]);

  let bx = b[0], by = b[1];
  if (baseHorizontal < 1e-6) {
    // Calibrated while looking straight up/down: derive heading from the right vector.
    const right = rotateVectorByQuaternion([1, 0, 0], base);
    bx = -right[1];
    by = right[0];
  }

  const yaw = currentHorizontal < 1e-6
    ? previousYaw
    : Math.atan2(c[0] * by - c[1] * bx, c[0] * bx + c[1] * by);
  const pitch = Math.atan2(c[2], currentHorizontal) - Math.atan2(b[2], baseHorizontal);

  // roll about the forward axis, measured against the calibration pose
  const r = rotateVectorByQuaternion([1, 0, 0], current);
  const roll = currentHorizontal < 1e-6
    ? 0
    : Math.atan2(r[2], (r[0] * c[1] - r[1] * c[0]) / currentHorizontal);
  const br = rotateVectorByQuaternion([1, 0, 0], base);
  const baseRoll = baseHorizontal < 1e-6
    ? 0
    : Math.atan2(br[2], (br[0] * b[1] - br[1] * b[0]) / baseHorizontal);

  let rollDelta = roll - baseRoll;
  if (rollDelta > Math.PI) rollDelta -= Math.PI * 2;
  if (rollDelta < -Math.PI) rollDelta += Math.PI * 2;
  return { yaw, pitch, roll: rollDelta };
}
