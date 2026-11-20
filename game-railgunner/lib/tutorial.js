// First-run tutorial: three steps that must be *performed*, not just read.
// Pure state machine; the page feeds head yaw and temple taps and renders the state.

const STEPS = [
  { id: 'left', label: '向左转头，看看左侧', hint: '小幅转头就够了：敌人都在正前方', test: (s) => s.minYaw <= -0.3 },
  { id: 'right', label: '向右转头，看看右侧', hint: '准星就是视线，对准就会自动开火', test: (s) => s.maxYaw >= 0.3 },
  { id: 'tap', label: '轻拍镜腿，试一次脉冲', hint: '脉冲会清除身边所有方向的敌人', test: (s) => s.taps >= 1 },
];

export function createTutorial() {
  const state = {
    active: true,
    done: false,
    skipped: false,
    index: 0,
    minYaw: 0,
    maxYaw: 0,
    taps: 0,
    steps: STEPS.map((s) => ({ id: s.id, label: s.label, hint: s.hint, done: false })),
  };

  function finish(skipped) {
    state.done = true;
    state.active = false;
    state.skipped = !!skipped;
    return state;
  }

  function update(input = {}) {
    if (!state.active) return state;
    state.minYaw = Math.min(state.minYaw, input.yaw || 0);
    state.maxYaw = Math.max(state.maxYaw, input.yaw || 0);
    state.taps += input.tap ? 1 : 0;

    while (state.index < STEPS.length && STEPS[state.index].test(state)) {
      state.steps[state.index].done = true;
      state.index += 1;
    }
    if (state.index >= STEPS.length) finish(false);
    return state;
  }

  function skip() {
    if (!state.active) return state;
    return finish(true);
  }

  return {
    state,
    update,
    skip,
    get progress() { return state.index / STEPS.length; },
    get current() { return state.steps[state.index] || null; },
  };
}

export { STEPS as TUTORIAL_STEPS };
