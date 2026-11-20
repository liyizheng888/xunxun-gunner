// First-play sensitivity test: measures how far THIS player is comfortable
// turning their head, then checks it with a few aiming targets.
//
// Part 1 · comfortable reach (2 steps): "turn left / right as far as feels
//   easy and hold still". The held angle is the player's comfortable reach.
//   The base gain maps that reach onto the edge of the battlefield (±30°)
//   plus a small margin, so nobody ever has to strain to hit an edge enemy.
//   Someone who comfortably turns only 20° gets ~1.8×; someone who turns 40°
//   or more stays at about 1×.
// Part 2 · aiming (4 steps): targets at known on-screen angles, with the base
//   gain already applied. Overshooting nudges the gain down, slow careful
//   reaches nudge it up a little (±15% at most).
//
// Pure state machine: the page feeds the raw head pose and dt.

export const DEFAULT_SENS = { yaw: 1, pitch: 1 };
export const SENS_MIN = 0.8;
export const SENS_MAX = 1.8;
const DEG = Math.PI / 180;
/** Head-turn the battlefield edge needs at gain 1: the ±30° arc + 6° margin. */
export const AIM_EDGE = 36 * DEG;
export const HOLD_SEC = 0.8;      // reach: stay still this long
export const STILL_RAD = 2 * DEG; // reach: "still" means moving less than this
export const MIN_REACH = 8 * DEG;
export const DWELL_SEC = 0.25;    // aim: stay on target this long
export const HIT_ANGLE = 3 * DEG;

const clampGain = (v) => Math.min(SENS_MAX, Math.max(SENS_MIN, v));
const pitchFromYaw = (yaw) => Math.min(1.5, Math.max(SENS_MIN, 1 + (yaw - 1) * 0.5));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const STEPS = [
  { kind: 'reach', side: -1, label: '向左转头', hint: '转到舒服、不费力的位置，停住' },
  { kind: 'reach', side: 1, label: '向右转头', hint: '同样，只转到舒服的位置，停住' },
  { kind: 'aim', axis: 'yaw', angle: -0.42, label: '把准星移到左边的标记上' },
  { kind: 'aim', axis: 'yaw', angle: 0.42, label: '移到右边的标记上' },
  { kind: 'aim', axis: 'pitch', angle: 0.16, label: '稍微抬头，对准上方标记' },
  { kind: 'aim', axis: 'yaw', angle: -0.2, label: '最后一个，对准标记' },
];

export function createSensitivity() {
  const state = {
    active: true,
    done: false,
    skipped: false,
    index: 0,
    steps: STEPS,
    trials: STEPS, // kept for older callers
    pose: { yaw: 0, pitch: 0 },
    pointer: { yaw: 0, pitch: 0 },
    reach: { left: null, right: null },
    baseGain: 1,
    hold: 0,       // 0…1 progress of the current hold / dwell
    hit: false,
    ref: null,     // reach: angle we are measuring stillness against
    stillFor: 0,
    stepTime: 0,
    maxProgress: 0,
    aims: [],
    result: null,
  };

  const step = () => (state.done ? null : state.steps[state.index] || null);

  const computeBase = () => {
    const r = [state.reach.left, state.reach.right].filter((v) => v);
    const reach = r.length ? mean(r) : AIM_EDGE;
    state.baseGain = clampGain(AIM_EDGE / reach);
  };

  const advance = () => {
    state.index += 1;
    state.hold = 0; state.hit = false; state.ref = null; state.stillFor = 0;
    state.stepTime = 0; state.maxProgress = 0;
    if (state.index >= state.steps.length) finish(false);
  };

  function finish(skipped) {
    computeBase();
    let yaw = state.baseGain;
    if (state.aims.length) {
      const over = mean(state.aims.map((a) => a.overshoot / Math.abs(a.angle)));
      const slow = median(state.aims.map((a) => a.time));
      const adj = Math.min(1.15, Math.max(0.85, 1 - 0.5 * over + 0.06 * Math.max(0, slow - 1.2)));
      yaw *= adj;
    }
    yaw = clampGain(yaw);
    const hasData = state.reach.left || state.reach.right || state.aims.length;
    const result = hasData
      ? { yaw: Number(yaw.toFixed(2)), pitch: Number(pitchFromYaw(yaw).toFixed(2)) }
      : { ...DEFAULT_SENS };
    result.reachLeft = state.reach.left ? Math.round(state.reach.left / DEG) : null;
    result.reachRight = state.reach.right ? Math.round(state.reach.right / DEG) : null;
    // how far the head now needs to turn to reach the battlefield edge (30°)
    result.edgeTurn = Math.round(30 / result.yaw);
    state.result = result;
    state.skipped = skipped;
    state.done = true;
    state.active = false;
    state.hit = false;
    return result;
  }

  function updateReach(s, dt) {
    const yaw = state.pose.yaw;
    const onSide = yaw * s.side;
    if (onSide < MIN_REACH || onSide > 1.4) { state.ref = null; state.stillFor = 0; state.hold = 0; return; }
    if (state.ref === null || Math.abs(yaw - state.ref) > STILL_RAD) {
      state.ref = yaw;
      state.stillFor = 0;
    } else {
      state.stillFor += dt;
    }
    state.hold = Math.min(1, state.stillFor / HOLD_SEC);
    if (state.stillFor >= HOLD_SEC) {
      state.reach[s.side < 0 ? 'left' : 'right'] = Math.abs(state.ref);
      computeBase();
      advance();
    }
  }

  function updateAim(s, dt) {
    const target = s.angle;
    const value = s.axis === 'yaw' ? state.pointer.yaw : state.pointer.pitch;
    state.maxProgress = Math.max(state.maxProgress, value * Math.sign(target));
    state.hit = Math.abs(value - target) < HIT_ANGLE;
    if (state.hit) state.hold = Math.min(1, state.hold + dt / DWELL_SEC);
    else state.hold = Math.max(0, state.hold - (dt * 2) / DWELL_SEC);
    if (state.hold >= 1) {
      state.aims.push({
        angle: target,
        time: state.stepTime,
        overshoot: Math.max(0, state.maxProgress - Math.abs(target)),
      });
      advance();
    }
  }

  function update(input = {}) {
    if (!state.active) return state;
    const dt = Math.max(0, Number(input.dt) || 0);
    if (input.pose) {
      state.pose = { yaw: Number(input.pose.yaw) || 0, pitch: Number(input.pose.pitch) || 0 };
    }
    state.pointer = { yaw: state.pose.yaw * state.baseGain, pitch: state.pose.pitch * pitchFromYaw(state.baseGain) };
    const s = step();
    if (!s) return state;
    state.stepTime += dt;
    if (!input.pose) return state; // no head data: wait, never guess
    if (s.kind === 'reach') updateReach(s, dt);
    else updateAim(s, dt);
    return state;
  }

  function skip() {
    if (!state.active) return state;
    state.index = state.steps.length;
    finish(true);
    return state;
  }

  return {
    state,
    update,
    skip,
    step,
    target: step,
    get progress() { return state.index / state.steps.length; },
  };
}

export { STEPS as SENSITIVITY_STEPS };
