// Temple (glasses arm) input → tap / double tap / swipe / back.
//
// On Rokid Glasses one physical gesture arrives as a SEQUENCE of key events,
// measured on device by the open-source photodelaiuiagent (awesome-aiui):
//   swipe forward  → GlobalHook … (+100–170 ms) … ArrowRight ×2 … (+35 ms) … ArrowDown
//   swipe backward → GlobalHook … (+110–135 ms) … ArrowLeft  ×2 … (+35 ms) … ArrowUp
//   tap            → GlobalHook … (+530–660 ms) … Enter   (the host's own confirm)
//   double tap     → GlobalHook, GlobalHook ~155 ms apart, no Enter
//   slow double    → the host may also send Backspace 240–800 ms later
// Per the AIUI docs, GlobalHook is only "the temple was touched" (no default
// action); Enter / Backspace / ArrowUp / ArrowDown have host default actions
// that run after onKeyUp, so the page calls preventDefault() when it takes over.
//
// Rules here:
//  1. GlobalHook is held TAP_DEFER_MS: a direction code in that time makes the
//     gesture a swipe and cancels the tap.
//  2. Two GlobalHooks within DOUBLE_TAP_MS (shorter than the defer, so it always
//     resolves before the first tap would fire) are a double tap.
//  3. After a tap fires, GlobalHook / Enter / bindtap are ignored for
//     TAP_LOCK_MS: they are the rest of the SAME tap (the late Enter).
//  4. A swipe acts on its first direction code; the others in the same swipe
//     (the ×2 + the second axis) are dropped for SWIPE_LOCK_MS.
//  5. Enter on its own (outside a lock) is a tap right away.
//  6. Hosts may send keydown and keyup: when downs are seen for a code, its
//     ups don't count again (a down pairs with an up for DOWN_PAIR_MS only, so a
//     host that later sends only keyup still works).

export const TAP_DEFER_MS = 260;
export const DOUBLE_TAP_MS = 220;
export const TAP_LOCK_MS = 900;
export const SWIPE_LOCK_MS = 320;
export const DOWN_PAIR_MS = 1500;
export const BACK_AFTER_DOUBLE_MS = 1500;

/** Forward swipe = next (+1), backward = previous (−1). Both codes of one swipe agree. */
export const STEP = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

export function createTempleInput({
  onTap, onDoubleTap, onSwipe, onBack,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  log = null,
} = {}) {
  const st = {
    deferTimer: null,
    lastHookAt: 0,     // GlobalHook start of a tap that may still pair into a double
    tapLockUntil: 0,
    swipeLockUntil: 0,
    lastDoubleAt: -Infinity,
    seenDown: {},      // code -> time of its last keydown
  };
  const note = (msg) => { if (log) log(msg); };

  const cancelDefer = () => {
    if (st.deferTimer !== null) { clearTimer(st.deferTimer); st.deferTimer = null; }
  };

  const fireTap = (src) => {
    st.tapLockUntil = now() + TAP_LOCK_MS;
    st.lastHookAt = 0;
    note(`tap(${src})`);
    if (onTap) onTap();
  };

  /**
   * Feed one key event. Returns true when the page took it over (the caller
   * should then call event.preventDefault()).
   */
  function handle(code, phase = 'up') {
    if (!code) return false;
    const t = now();
    const downAt = st.seenDown[code];
    if (phase === 'down') st.seenDown[code] = t;
    const countThis = phase === 'down' || downAt === undefined || t - downAt > DOWN_PAIR_MS;

    // ---- swipe
    if (STEP[code] !== undefined) {
      cancelDefer();          // the GlobalHook just before was the start of this swipe
      st.lastHookAt = 0;      // and swipes never pair into a double tap
      if (t < st.swipeLockUntil) { note(`swipe ${code} merged`); return true; }
      st.swipeLockUntil = t + SWIPE_LOCK_MS;
      note(`swipe ${STEP[code] > 0 ? 'next' : 'prev'} (${code})`);
      if (onSwipe) onSwipe(STEP[code]);
      return true;
    }

    // ---- tap / double tap
    if (code === 'GlobalHook' || code === 'Enter' || code === 'Tap') {
      if (!countThis) return true;
      if (code === 'GlobalHook') {
        const gap = st.lastHookAt ? t - st.lastHookAt : -1;
        if (gap >= 0 && gap <= DOUBLE_TAP_MS) {
          cancelDefer();
          st.lastHookAt = 0;
          st.tapLockUntil = t + TAP_LOCK_MS; // swallow the host's late Enter
          st.lastDoubleAt = t;
          note(`double (${gap} ms)`);
          if (onDoubleTap) onDoubleTap();
          return true;
        }
      }
      if (t < st.tapLockUntil) { note(`${code} merged into the last tap`); return true; }
      if (code === 'GlobalHook') {
        if (st.deferTimer !== null) return true; // a slower second touch: keep the first pending
        st.lastHookAt = t;
        st.deferTimer = setTimer(() => { st.deferTimer = null; fireTap(`GlobalHook+${TAP_DEFER_MS}ms`); }, TAP_DEFER_MS);
        return true;
      }
      // Enter (host confirm) or a native bindtap: a tap now
      cancelDefer();
      fireTap(code);
      return true;
    }

    // ---- back (the host also sends this for a slow double tap)
    if (code === 'Backspace') {
      if (t - st.lastDoubleAt < BACK_AFTER_DOUBLE_MS) { note('Backspace after our double tap: swallowed'); return true; }
      if (!countThis) return !!(onBack && onBack(false));
      return !!(onBack && onBack(true));
    }
    note(`unknown key ${code} (${phase})`);
    return false;
  }

  function reset() {
    cancelDefer();
    st.lastHookAt = 0;
  }

  return { handle, reset, state: st };
}
