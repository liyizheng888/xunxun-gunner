// Procedural audio for the front-line defence mode: no asset files, works on any host with Web Audio.
// All calls are no-ops when the host has no AudioContext, so the game still
// runs silently on restricted environments.
//
// On the glasses the WebView can suspend the AudioContext (audio focus changes,
// page blur, long idle). A watchdog keeps it alive, and the music scheduler is
// restartable, which is what stops "sound dies after a while".

export function createSfx() {
  let ctx = null;
  let master = null;
  let muted = false;
  let lastShot = 0;
  const noiseBuffers = new Map(); // length -> buffer: filling one per kill caused hitches

  // --- background music state -------------------------------------------
  let musicOn = false;
  let musicTimer = null;
  let musicGain = null;
  let nextNote = 0;
  let step = 0;
  // "城市防线" theme: A-minor, ~110 BPM, eighth-note steps, 4 bars of 8.
  const BASS = [
    55, 55, 82.4, 55, 65.4, 55, 82.4, 98,       // Am
    43.65, 43.65, 65.4, 43.65, 55, 43.65, 65.4, 73.4, // F
    65.4, 65.4, 98, 65.4, 82.4, 65.4, 98, 110,  // C
    49, 49, 73.4, 49, 61.7, 49, 73.4, 82.4,     // G
  ];
  const CHORDS = [[220, 261.6, 329.6], [174.6, 220, 261.6], [196, 261.6, 329.6], [196, 246.9, 293.7]];
  const STEP_SEC = 0.272;
  let intensity = 1;

  let keepAlive = null;

  function ensure() {
    if (ctx) return ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.4;
      master.connect(ctx.destination);
      // silent keep-alive: some hosts suspend an idle WebAudio graph
      keepAlive = ctx.createOscillator();
      const kg = ctx.createGain();
      kg.gain.value = 0.0001;
      keepAlive.frequency.value = 40;
      keepAlive.connect(kg).connect(master);
      keepAlive.start();
    } catch {
      ctx = null;
    }
    return ctx;
  }

  function resume() {
    const c = ensure();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(() => {});
  }

  // Last-resort recovery: some hosts leave the context permanently suspended
  // after an audio-focus change. A user gesture can rebuild it.
  function revive() {
    ensure();
    if (!ctx) return;
    if (ctx.state === 'running') { resume(); return; }
    try { ctx.resume().catch(() => {}); } catch { /* ignore */ }
  }

  // A user gesture is the only reliable way to unlock audio in a WebView.
  function unlock() {
    const c = ensure();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(() => {});
    try {
      const g = c.createGain();
      g.gain.value = 0.0001;
      const o = c.createOscillator();
      o.connect(g).connect(master);
      o.start();
      o.stop(c.currentTime + 0.02);
    } catch { /* ignore */ }
  }

  function tone({ freq = 440, to = null, dur = 0.08, type = 'square', vol = 0.2, delay = 0, bus = null }) {
    const c = ctx;
    if (!c || !master) return;
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(bus || master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function noise({ dur = 0.2, vol = 0.2, cutoff = 1200, delay = 0, bus = null }) {
    const c = ctx;
    if (!c || !master) return;
    const t0 = c.currentTime + delay;
    const frames = Math.max(1, Math.floor(c.sampleRate * dur));
    let buffer = noiseBuffers.get(frames);
    if (!buffer) {
      buffer = c.createBuffer(1, frames, c.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
      noiseBuffers.set(frames, buffer);
    }
    const src = c.createBufferSource();
    src.buffer = buffer;
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const gain = c.createGain();
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter).connect(gain).connect(bus || master);
    src.start(t0);
  }

  // --- background music --------------------------------------------------
  function ensureMusicBus() {
    const c = ensure();
    if (!c) return false;
    if (!musicGain) {
      musicGain = c.createGain();
      musicGain.gain.value = 0.55;
      musicGain.connect(master);
    }
    return true;
  }

  function scheduleMusic() {
    if (!musicOn || !ctx || !musicGain) return;
    const c = ctx;
    const horizon = c.currentTime + 0.35;
    if (nextNote < c.currentTime - 0.5) nextNote = c.currentTime + 0.02;
    while (nextNote < horizon) {
      const delay = nextNote - c.currentTime;
      const s = step % 32;
      const bar = Math.floor(s / 8);
      tone({ freq: BASS[s], dur: 0.2, type: 'triangle', vol: 0.2, delay, bus: musicGain });
      if (s % 8 === 0) {
        for (const f of CHORDS[bar]) tone({ freq: f, dur: 2.0, type: 'sine', vol: 0.028, delay, bus: musicGain });
      }
      if (s % 2 === 1) noise({ dur: 0.03, vol: 0.018, cutoff: 7000, delay, bus: musicGain }); // off-beat hat
      if (s % 8 === 4) noise({ dur: 0.09, vol: 0.05, cutoff: 1800, delay, bus: musicGain });  // snare-ish
      if (intensity >= 2 && s % 2 === 0) {
        // later waves add a quiet arpeggio on top
        const chord = CHORDS[bar];
        tone({ freq: chord[(s / 2) % 3 | 0] * 2, dur: 0.12, type: 'square', vol: 0.018, delay, bus: musicGain });
      }
      step += 1;
      nextNote += STEP_SEC;
    }
  }

  function startMusic() {
    if (muted) return;
    if (!musicOn) intensity = 1;
    if (!ensureMusicBus()) return;
    musicOn = true;
    resume();
    if (ctx && nextNote <= 0) nextNote = ctx.currentTime + 0.05;
    if (!musicTimer) {
      musicTimer = setInterval(() => {
        try { scheduleMusic(); } catch { /* ignore */ }
      }, 260);
    }
  }

  function stopMusic() {
    musicOn = false;
    if (musicTimer) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
    nextNote = 0;
    step = 0;
  }

  // Keep audio alive: hosts suspend the context on focus/audio-focus changes.
  if (typeof setInterval === 'function') {
    setInterval(() => {
      try {
        if (!ctx) return;
        if (ctx.state === 'suspended' && !muted) ctx.resume().catch(() => {});
        if (musicOn && !musicTimer) startMusic();
        if (musicOn) scheduleMusic();
      } catch { /* ignore */ }
    }, 1200);
  }

  // Sound set for the front-line defence mode. Every sound is synthesised, so the
  // package carries no audio files. Left/right threats use different pitches
  // (the host has no stereo panner), so the ear can tell which side to check.
  const bank = {
    shot() {
      const now = ctx ? ctx.currentTime : 0;
      if (now - lastShot < 0.05) return;
      lastShot = now;
      tone({ freq: 1500, to: 900, dur: 0.03, type: 'triangle', vol: 0.05 });
    },
    kill(combo = 1) {
      const lift = Math.min(combo, 20) * 12;
      tone({ freq: 880 + lift, to: 330, dur: 0.08, type: 'square', vol: 0.11 });
      noise({ dur: 0.06, vol: 0.07, cutoff: 4200 });
    },
    pulseKill() {
      tone({ freq: 1320, to: 660, dur: 0.06, type: 'triangle', vol: 0.06 });
    },
    boom() {
      tone({ freq: 120, to: 40, dur: 0.35, type: 'sine', vol: 0.24 });
      noise({ dur: 0.4, vol: 0.2, cutoff: 650 });
    },
    hurt() {
      tone({ freq: 180, to: 60, dur: 0.32, type: 'sawtooth', vol: 0.26 });
      noise({ dur: 0.2, vol: 0.14, cutoff: 420 });
      tone({ freq: 440, dur: 0.08, type: 'square', vol: 0.1, delay: 0.18 });
      tone({ freq: 330, dur: 0.1, type: 'square', vol: 0.1, delay: 0.28 });
    },
    heal() {
      [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, dur: 0.12, type: 'triangle', vol: 0.15, delay: i * 0.07 }));
    },
    ready() {
      tone({ freq: 880, dur: 0.08, type: 'triangle', vol: 0.14 });
      tone({ freq: 1320, dur: 0.14, type: 'triangle', vol: 0.14, delay: 0.09 });
    },
    pulse() {
      tone({ freq: 90, to: 38, dur: 0.6, type: 'sine', vol: 0.3 });
      tone({ freq: 300, to: 1500, dur: 0.35, type: 'sawtooth', vol: 0.1 });
      noise({ dur: 0.55, vol: 0.18, cutoff: 2600 });
    },
    warn(side = 1) {
      const f = side < 0 ? 520 : 780; // left = lower, right = higher
      tone({ freq: f, dur: 0.05, type: 'square', vol: 0.09 });
      tone({ freq: f, dur: 0.05, type: 'square', vol: 0.09, delay: 0.09 });
    },
    empty() {
      tone({ freq: 140, dur: 0.05, type: 'square', vol: 0.08 });
    },
    calibrate() {
      tone({ freq: 660, dur: 0.06, type: 'sine', vol: 0.12 });
      tone({ freq: 990, dur: 0.08, type: 'sine', vol: 0.12, delay: 0.07 });
    },
    level(widened = false) {
      const notes = widened ? [440, 554, 659, 880] : [523, 659, 784];
      notes.forEach((f, i) => tone({ freq: f, dur: 0.1, type: 'square', vol: 0.12, delay: i * 0.08 }));
      intensity = Math.min(3, intensity + 1); // later waves get a busier soundtrack
    },
    hover() {
      // the crosshair moved onto another option: a soft tick
      tone({ freq: 1200, dur: 0.025, type: 'sine', vol: 0.05 });
    },
    levelup() {
      // rising fanfare: the run pauses for the skill cards
      [392, 523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, dur: 0.11, type: 'triangle', vol: 0.15, delay: i * 0.06 }));
      tone({ freq: 1568, dur: 0.25, type: 'sine', vol: 0.08, delay: 0.32 });
    },
    skill() {
      tone({ freq: 784, dur: 0.07, type: 'square', vol: 0.11 });
      tone({ freq: 1175, dur: 0.12, type: 'triangle', vol: 0.13, delay: 0.07 });
    },
    combo(combo = 10) {
      const base = 440 + Math.min(combo, 40) * 6;
      [1, 1.26, 1.5].forEach((m, i) => tone({ freq: base * m, dur: 0.08, type: 'triangle', vol: 0.12, delay: i * 0.05 }));
    },
    medal() {
      [523, 659, 784, 1046].forEach((f, i) => tone({ freq: f, dur: 0.14, type: 'triangle', vol: 0.16, delay: i * 0.09 }));
    },
    over() {
      [392, 330, 262, 196].forEach((f, i) => tone({ freq: f, dur: 0.18, type: 'square', vol: 0.15, delay: i * 0.15 }));
    },
  };

  function play(name, arg) {
    if (muted) return;
    ensure();
    if (!ctx || !bank[name]) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    try { bank[name](arg); } catch { /* audio is best-effort */ }
  }

  function speak(text) {
    if (muted) return;
    try {
      const synth = globalThis.speechSynthesis;
      const Utterance = globalThis.SpeechSynthesisUtterance;
      if (!synth || !Utterance) return;
      const u = new Utterance(String(text));
      u.lang = 'zh-CN';
      u.rate = 1.15;
      u.volume = 0.9;
      synth.speak(u, 'enqueue');
    } catch { /* ignore */ }
  }

  return {
    play,
    speak,
    resume,
    unlock,
    revive,
    startMusic,
    stopMusic,
    state() {
      return `${ctx ? ctx.state : 'none'}${musicOn ? '+music' : ''}`;
    },
    setMuted(value) { muted = !!value; if (muted) stopMusic(); },
    get muted() { return muted; },
  };
}
