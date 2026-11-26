// AIUI page adapter: sensor lifecycle, calibration, frame loop, canvas wiring, temple input.
// Only this file touches host APIs; game-core / render / pose stay pure.

import wx from 'wx';
import { createGame } from './game-core.js';
import { draw } from './render.js';
import { createTempleInput } from './temple.js';
import { lookAt, wrapAngle } from './math3d.js';
import { isValidQuaternion, relativePose } from './pose.js';
import { createSfx } from './audio.js';
import { createTutorial } from './tutorial.js';
import { DEFAULT_SENS, createSensitivity } from './sensitivity.js';
import { MEDALS, emptyLifetime, evaluate, medalSummary, mergeLifetime } from './achievements.js';
import { VOICE_CALLOUTS } from './config.js';

function makeStorage() {
  try {
    const ls = globalThis.localStorage;
    if (ls) {
      return {
        get: (k) => ls.getItem(k),
        set: (k, v) => ls.setItem(k, v),
        remove: (k) => ls.removeItem(k),
      };
    }
  } catch { /* private mode / host without storage */ }
  const mem = new Map();
  return { get: (k) => mem.get(k) ?? null, set: (k, v) => mem.set(k, v), remove: (k) => mem.delete(k) };
}

// Frame pacing. With requestAnimationFrame (AIUI runtime 0.14+) the game aims
// for 60 fps and drops to a steady 30 fps when a frame costs too much; without
// it, a 30 fps timer. Static screens (home, medals, pause) only redraw when
// something changed.
export const FRAME_FAST_MS = 1000 / 60;
export const FRAME_SLOW_MS = 1000 / 30;
const SLOW_IF_AVG_MS = 9;   // average JS time per frame above this -> 30 fps
const FAST_IF_AVG_MS = 4.5; // ...and below this for 4 s -> back to 60 fps
const STATIC_MS = 1000;     // idle keep-alive redraw for static screens
const HOST_SLOW_MS = 22;    // host frames arrive slower than this -> a steady 30 fps
const RETRY_FAST_MS = 15000; // ...and wait this long before trying 60 fps again
const SETTLE_MS = 500;      // the head must face forward this long before it is zeroed
const POSE_STALE_MS = 1500; // some hosts only report when the head moves
const NO_POSE_MS = 2500;    // no head data for this long -> swipe to aim instead
const LOWER_Q_IF_AVG_MS = 20; // even at 30 fps a frame costs more than this -> less monster detail
const RAISE_Q_IF_AVG_MS = 8;
const raf = () => (typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame : null);
const caf = () => (typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame : null);
const now = () => Date.now();

/** Sound is best-effort: an audio error must never stop input or the frame loop. */
function safeAudio(sfx) {
  const out = {};
  for (const name of ['play', 'speak', 'resume', 'unlock', 'revive', 'startMusic', 'stopMusic', 'state']) {
    out[name] = (...args) => { try { return sfx[name](...args); } catch { return undefined; } };
  }
  return out;
}

const DEV_CAPTURE = false; // set true only for on-device capture runs

export function createRailGunner() {
  return {
    data: { error: '', hint: '' },

    onLoad(query = {}) {
      // dev-only hooks used for on-device capture: --params '{"dev":"1","autostart":"1"}'
      this.devInfo = DEV_CAPTURE ? 'dev: boot' : '';
      this.devFrames = 0;
      this.devFps = 0;
      this.devFrameMs = 0;
      this.devFpsAt = 0;
      this.devSkipTutorial = DEV_CAPTURE ? true : !!(query && (query.dev === '1' || query.skipTutorial === '1'));
      this.devAutostart = DEV_CAPTURE ? true : !!(query && query.autostart === '1');
      this.game = createGame({ seed: (now() >>> 0) || 1 });
      this.view = this.game.view;
      this.ctx = null;
      this.visible = false;
      this.sensor = null;
      this.base = null;
      this.latest = null;
      this.readingAt = 0;
      this.lastYaw = 0;
      this.look = { yaw: 0, pitch: 0, roll: 0 };
      this.timer = null;      // pending frame: { raf } or { timeout }
      this.menuIndex = 0;
      this.menu = null;          // pause / result options: { kind, items, index, openedAt }
      // temple gestures: tap / double tap / swipe / back, from the key event sequences
      this.temple = createTempleInput({
        onTap: () => this.onTap(),
        onDoubleTap: () => this.onDoubleTap(),
        onSwipe: (dir) => this.onSwipe(dir),
        onBack: (act) => this.onBack(act),
        now,
      });
      this.choiceOpenedAt = 0;
      this.frameMs = raf() ? FRAME_FAST_MS : FRAME_SLOW_MS;
      this.frameCost = 0;     // moving average of JS time per frame (ms)
      this.fastSince = 0;
      this.quality = 2;       // monster detail budget: 2 high, 1 medium, 0 low
      this.qualitySince = 0;
      this.lastFrameAt = 0;
      this.dirty = true;
      this.status = '';
      this.calibrationAt = 0;
      this.paused = false;
      this.focused = true;

      this.screen = 'game';
      this.lastPhase = 'ready';
      this.unloaded = false;
      this.poseWaitFrom = 0;  // when the current wait for head data began
      this.manual = false;    // no head data: swipes pick the target
      this.manualTarget = null;
      this.rafAt = 0;         // last host frame
      this.hostGap = 0;       // moving average of the host frame interval
      this.slowedAt = -Infinity;
      this.storage = makeStorage();
      this.sfx = safeAudio(createSfx());
      this.best = Number(this.storage.get('railgunner.best.front60') || 0) || 0;
      this.game.best = this.best;
      this.medals = [];
      try { this.medals = JSON.parse(this.storage.get('railgunner.medals.front60') || '[]') || []; } catch { this.medals = []; }
      this.lifetime = emptyLifetime();
      try { this.lifetime = { ...emptyLifetime(), ...(JSON.parse(this.storage.get('railgunner.lifetime.front60') || '{}') || {}) }; } catch { /* ignore */ }
      // first play: home -> tap -> tutorial -> run (the sensitivity test is optional, from the menu)
      this.needsTutorial = !(this.devSkipTutorial || this.storage.get('railgunner.tutorial.front60'));
      this.tutorial = null;
      this.pendingStart = false;
      this.tutorialFallback = false;
      this.loadedAt = now();
      this.sprites = null;
      this.spritesLoading = false;
      this.sens = { ...DEFAULT_SENS };
      this.sensStored = false;
      this.sensState = null;
      try {
        const rawSens = this.storage.get('railgunner.sens.v3');
        if (rawSens) { this.sens = { ...DEFAULT_SENS, ...JSON.parse(rawSens) }; this.sensStored = true; }
      } catch { /* ignore */ }
      this.newMedals = [];
      this.medalView = null;
    },

    onReady() {
      try {
        this.acquireCtx();
        this.paint();
        this.loadSprites();
        if (this.devAutostart) {
          setTimeout(() => {
            if (this.game.phase === 'ready') this.beginRun();
          }, 800);
        }
      } catch (err) {
        this.setData({ error: '画布暂不可用，请返回重试' });
      }
    },

    /** The canvas can be missing on the first try (returns null): keep asking until it is there. */
    acquireCtx() {
      if (!this.ctx && !this.unloaded) {
        try { this.ctx = wx.createCanvasContext('scene') || null; } catch { this.ctx = null; }
      }
      return this.ctx;
    },

    // Generated art is optional: load after the first frame so it never delays
    // startup, and fall back to the vector renderer if anything fails.
    loadSprites() {
      if (this.spritesLoading || this.sprites) return;
      this.spritesLoading = true;
      if (DEV_CAPTURE) { this.devInfo = 'import sprite-assets'; this.paint(); }
      import('./sprite-assets.js')
        .then(async (mod) => {
          const map = {};
          for (const [id, data] of Object.entries(mod.SPRITE_IMAGES || {})) {
            try {
              const bmp = await createImageBitmap(data);
              map[id] = { id, img: bmp, w: bmp.width, h: bmp.height };
            } catch { /* skip broken sprite */ }
          }
          this.sprites = {
            drone: map.enemy_drone,
            armor: map.enemy_armor,
            barrel: map.enemy_barrel,
            blocker: map.enemy_blocker,
            pickup: map.pickup_shield,
            pickup_score: map.pickup_score,
            boss: map.boss_mothership,
            ...Object.fromEntries(Object.entries(map).filter(([key]) => key.startsWith('medal_'))),
          };
          // medals renamed for this mode reuse the closest existing artwork
          this.sprites.medal_pulse_3 = this.sprites.medal_pulse_3 || map.medal_overdrive_3;
          this.sprites.medal_heal_2 = this.sprites.medal_heal_2 || map.medal_accuracy_90;
          if (DEV_CAPTURE) this.devInfo = 'sprites ok ' + Object.keys(map).length;
          if (DEV_CAPTURE) console.log('[railgunner] sprites loaded', Object.keys(map).length);
          this.paint();
        })
        .catch((err) => { if (DEV_CAPTURE) { this.devInfo = 'sprite fail: ' + ((err && err.message) || err); this.paint(); } })
        .finally(() => { this.spritesLoading = false; });
    },

    onShow() {
      if (this.visible) return;
      this.visible = true;
      this.last = now();
      this.lastFrameAt = 0;
      this.dirty = true;
      if (this.needsHead()) this.startSensor();
      this.loop();
    },

    onHide() { this.release(); },
    onUnload() { this.unloaded = true; this.release(); this.ctx = null; },

    // ------------------------------------------------------------- sensor --

    /** The home menu, medals and result screens never use the gyroscope. */
    needsHead() {
      return this.screen === 'sens' || this.game.phase === 'playing' || !!(this.tutorial && this.tutorial.state.active);
    },

    startSensor() {
      this.poseWaitFrom = now();
      if (this.sensor) return;
      const Ctor = typeof AbsoluteOrientationSensor === 'function'
        ? AbsoluteOrientationSensor
        : globalThis.AbsoluteOrientationSensor;
      if (typeof Ctor !== 'function') {
        this.status = '未检测到姿态';
        return;
      }
      try {
        const sensor = new Ctor({ frequency: 60 });
        this.sensor = sensor;
        this.onReading = () => {
          if (!this.visible || this.sensor !== sensor) return;
          const q = sensor.quaternion;
          if (!isValidQuaternion(q)) return;
          this.latest = Array.from(q);
          this.readingAt = now();
          if (!this.base) {
            // give the wearer a moment to face forward, then zero on a settled pose
            if (!this.calibrationAt) this.calibrationAt = now();
            if (now() - this.calibrationAt >= SETTLE_MS) {
              this.base = this.latest.slice();
              this.status = '头部追踪正常';
            }
          } else {
            this.status = '头部追踪正常';
          }
        };
        this.onSensorError = () => {
          if (this.sensor !== sensor) return;
          this.status = '姿态不可用';
          this.stopSensor();
        };
        sensor.addEventListener('reading', this.onReading);
        sensor.addEventListener('error', this.onSensorError);
        sensor.start();
      } catch (err) {
        this.stopSensor();
        this.status = '姿态不可用';
      }
    },

    stopSensor() {
      const sensor = this.sensor;
      this.sensor = null;
      this.latest = null;
      this.readingAt = 0;
      if (!sensor) return;
      try {
        sensor.removeEventListener?.('reading', this.onReading);
        sensor.removeEventListener?.('error', this.onSensorError);
        sensor.stop();
      } catch (err) { /* host already tore it down */ }
    },

    /** Re-zero the heading: shake your head or call this from the UI. */
    recalibrate() {
      if (this.latest) {
        this.base = this.latest.slice();
        this.look = { yaw: 0, pitch: 0, roll: 0 };
        this.lastYaw = 0;
        this.calibrationAt = 0;
        this.status = '已重新校准';
      }
    },

    readRawLook() {
      if (!this.base || !this.latest || now() - this.readingAt > POSE_STALE_MS) return null;
      const pose = relativePose(this.base, this.latest, this.lastYaw);
      this.lastYaw = pose.yaw;
      this.lastPose = { yaw: pose.yaw, pitch: pose.pitch, roll: pose.roll };
      return this.lastPose;
    },

    readLook() {
      const raw = this.readRawLook();
      if (!raw) return null;
      const g = this.sens || DEFAULT_SENS;
      // calibrated gain: less head turn for the same on-screen angle when > 1
      // gain > 1 could push the view past the back of the head and make it jump to
      // the other side; hold it just short of 180° instead (that area is empty).
      const yaw = Math.max(-Math.PI + 0.02, Math.min(Math.PI - 0.02, raw.yaw * g.yaw));
      this.look = { yaw, pitch: raw.pitch * g.pitch, roll: raw.roll };
      return this.look;
    },

    startSensitivity() {
      this.sensState = createSensitivity();
      this.screen = 'sens';
      this.status = '灵敏度测试';
      this.paint();
    },

    finishSensitivity() {
      const st = this.sensState;
      if (!st) return;
      const result = st.state.result || DEFAULT_SENS;
      // a skip still keeps whatever the reach steps measured
      if (!st.state.skipped || result.yaw !== DEFAULT_SENS.yaw) this.sens = { yaw: result.yaw, pitch: result.pitch };
      else if (!this.sensStored) this.sens = { ...DEFAULT_SENS };
      this.sensStored = true;
      try { this.storage.set('railgunner.sens.v3', JSON.stringify({ yaw: this.sens.yaw, pitch: this.sens.pitch })); } catch { /* ignore */ }
      this.sensState = null;
      this.screen = 'game';
      this.status = `灵敏度 ${this.sens.yaw.toFixed(2)}× 已保存`;
      if (this.pendingStart) this.continueFirstRun(); else this.goHome();
      this.paint();
    },

    // ---------------------------------------------------------- home menu --

    menuItems() {
      return [
        { id: 'start', label: '开始游戏', sub: '' },
        { id: 'medals', label: '勋章', sub: `${this.medals.length} / ${MEDALS.length}` },
        { id: 'sens', label: '灵敏度', sub: `${Number(this.sens.yaw).toFixed(2)}×` },
      ];
    },

    isHome() {
      return this.screen === 'game' && this.game.phase === 'ready' && !(this.tutorial && this.tutorial.state.active) && !this.paused && !this.menu;
    },

    activateMenu() {
      const item = this.menuItems()[this.menuIndex] || this.menuItems()[0];
      this.sfx.play('calibrate');
      if (item.id === 'start') {
        this.pendingStart = true;
        this.continueFirstRun();
      } else if (item.id === 'medals') {
        this.screen = 'medals';
        this.medalView = medalSummary(this.medals);
      } else if (item.id === 'sens') {
        this.startSensor();
        this.pendingStart = false; // retaking the test from the menu goes back home
        this.startSensitivity();
      }
      this.paint();
    },

    goHome() {
      if (this.game.phase === 'over') this.game.reset();
      this.stopSensor();
      this.base = null; // zeroed again when the next run starts
      this.calibrationAt = 0;
      this.pendingStart = false;
      this.menuIndex = 0; // a plain tap starts a game: no head movement needed
      this.screen = 'game';
      this.status = '';
      this.paint();
    },

    /** After each first-play step, move on to the next one, then start the run. */
    continueFirstRun() {
      if (!this.pendingStart) return;
      this.startSensor();
      if (this.needsTutorial) { this.startTutorial(); return; }
      this.pendingStart = false;
      this.beginRun();
    },

    startTutorial() {
      this.tutorial = createTutorial();
      this.tutorialStartedAt = now();
      this.tutorialFallback = false;
      this.paint();
    },

    // --------------------------------------------------------------- loop --

    /** Schedule the next frame (rAF when the host has it, otherwise a timer). */
    schedule(delay = 0) {
      if (!this.visible || this.timer !== null) return;
      const r = raf();
      if (r && delay <= 0) {
        this.timer = { raf: r(() => { this.timer = null; this.loop(); }) };
      } else {
        this.timer = { timeout: setTimeout(() => { this.timer = null; this.loop(); }, Math.max(0, delay)) };
      }
    },

    cancelFrame() {
      const tm = this.timer;
      this.timer = null;
      if (!tm) return;
      if (tm.raf !== undefined && caf()) caf()(tm.raf);
      if (tm.timeout !== undefined) clearTimeout(tm.timeout);
    },

    /** True on screens that don't animate: draw them only when they change. */
    isStaticScreen() {
      return this.screen === 'medals' || this.isHome() || !!(this.menu && this.menu.kind === 'pause');
    },

    loop() {
      if (!this.visible) return;
      const t = now();
      const usingRaf = !!raf();
      // pace: under rAF skip host frames until our interval has passed
      const overlay = !!this.menu || this.game.choosing || this.game.phase !== 'playing'; // frozen world + cards: 30 fps is plenty
      const interval = this.isStaticScreen() ? STATIC_MS : overlay ? Math.max(this.frameMs, FRAME_SLOW_MS) : this.frameMs;
      if (usingRaf && this.rafAt && t - this.rafAt < 100) this.hostGap = this.hostGap ? this.hostGap * 0.95 + (t - this.rafAt) * 0.05 : t - this.rafAt;
      this.rafAt = t;
      if (this.lastFrameAt && t - this.lastFrameAt < interval - 2 && !(this.isStaticScreen() && this.dirty)) {
        this.schedule(usingRaf && !this.isStaticScreen() ? 0 : interval - (t - this.lastFrameAt));
        return;
      }
      this.lastFrameAt = t;
      // one bad frame must never end the loop (that would freeze the whole screen)
      try { this.frame(t); } catch (err) { if (DEV_CAPTURE) console.log('[railgunner] frame', err); }
      // adapt the frame rate to what this device can actually sustain
      const cost = now() - t;
      this.frameCost = this.frameCost ? this.frameCost * 0.92 + cost * 0.08 : cost;
      if (usingRaf && !this.isStaticScreen() && !overlay) {
        if (this.frameMs === FRAME_FAST_MS && (this.frameCost > SLOW_IF_AVG_MS || this.hostGap > HOST_SLOW_MS)) {
          if (this.hostGap > HOST_SLOW_MS) this.slowedAt = t;
          this.frameMs = FRAME_SLOW_MS;
          this.hostGap = 0;
          this.fastSince = 0;
        } else if (this.frameMs === FRAME_SLOW_MS && this.frameCost < FAST_IF_AVG_MS && t - this.slowedAt > RETRY_FAST_MS) {
          if (!this.fastSince) this.fastSince = t;
          else if (t - this.fastSince > 4000) { this.frameMs = FRAME_FAST_MS; this.fastSince = 0; }
        } else this.fastSince = 0;
      }
      // still too slow at 30 fps: trade monster detail for smoothness
      if (!this.isStaticScreen() && (this.frameMs === FRAME_SLOW_MS || !usingRaf)) {
        if (this.frameCost > LOWER_Q_IF_AVG_MS && this.quality > 0 && t - this.qualitySince > 1500) {
          this.quality -= 1; this.qualitySince = t;
        } else if (this.frameCost < RAISE_Q_IF_AVG_MS && this.quality < 2 && t - this.qualitySince > 5000) {
          this.quality += 1; this.qualitySince = t;
        }
      }
      if (usingRaf && !this.isStaticScreen()) this.schedule(0);
      else this.schedule((this.isStaticScreen() ? STATIC_MS : this.frameMs) - (now() - t));
    },

    frame(t) {
      const dt = Math.max(0, Math.min(0.1, (t - this.last) / 1000));
      this.last = t;

      if (this.isStaticScreen()) {
        if (this.dirty || t - (this.drawnAt || 0) >= STATIC_MS) this.render();
        return;
      }
      if (this.screen === 'sens') {
        const raw = this.readRawLook();
        if (this.sensState) this.sensState.update({ pose: raw, dt });
        // camera stays still during calibration so the marker doesn't drift
        this.game.update(dt, {});
        this.render();
        return;
      }
      const look = this.readLook();
      if (this.tutorial && this.tutorial.state.active) {
        this.tutorial.update({ yaw: look?.yaw ?? 0 });
        // hosts without head tracking (desktop preview) can still finish the
        // tutorial: satisfy look/lean after 1.5s, leave the tap step to the user.
        if (!look && !this.tutorialFallback && now() - (this.tutorialStartedAt || this.loadedAt) > 1500) {
          this.tutorialFallback = true;
          this.tutorial.update({ yaw: -0.7 });
          this.tutorial.update({ yaw: 0.7 });
        }
        if (this.tutorial.state.done) this.finishTutorial();
      }
      if (!this.paused) {
        if (this.game.phase === 'playing') {
          if (look) {
            this.manual = false;
            this.poseWaitFrom = t;
            this.game.update(dt, { look, headYaw: this.lastPose ? this.lastPose.yaw : undefined });
          } else {
            this.updateWithoutHead(dt);
          }
        } else {
          this.game.update(dt, look ? { look } : {});
        }
      }
      this.devFrames += 1;
      const events = this.game.drainEvents();
      if (events.length) this.handleEvents(events);
      if (this.game.phase === 'over' && this.lastPhase !== 'over') {
        this.lastPhase = 'over';
      }
      this.render();
      this.devFrameMs = this.devFrameMs * 0.9 + (now() - t) * 0.1;
      if (now() - this.devFpsAt >= 1000) {
        this.devFps = this.devFrames;
        this.devFrames = 0;
        this.devFpsAt = now();
        if (DEV_CAPTURE) {
          this.devInfo = `fps ${this.devFps} ${this.devFrameMs.toFixed(1)}ms ${Math.round(1000 / this.frameMs)}Hz audio ${this.sfx.state()}`;
          // per-stage render cost over the last second (ms per frame)
          const p = this.devProfile || {}, n = Math.max(1, this.devFps);
          const parts = Object.keys(p).map((k) => `${k}=${(p[k] / n).toFixed(1)}`).join(' ');
          console.log('[railgunner] perf', `fps=${this.devFps} q=${this.quality} choice=${!!this.game.choosing}`, parts);
          this.devProfile = {};
        }
      }
    },

    /** Ask for a redraw: the loop picks it up next frame (or draws now if it isn't running). */
    paint() {
      this.dirty = true;
      if (!this.visible) return;
      if (this.timer === null || this.isStaticScreen()) {
        try { this.render(); } catch (err) { if (DEV_CAPTURE) console.log('[railgunner] paint', err); }
        // leaving a static screen: don't wait out its long idle timer
      }
      if (this.timer && this.timer.timeout !== undefined && !this.isStaticScreen()) { this.cancelFrame(); this.schedule(0); }
    },

    render() {
      if (!this.visible || !this.acquireCtx()) return; // stays dirty: drawn as soon as the canvas exists
      this.dirty = false;
      this.drawnAt = now();
      draw(this.ctx, this.game, {
        status: this.status,
        paused: this.paused,
        calibrating: this.game.phase === 'playing' && !this.base && !this.manual && !this.menu,
        manual: this.manual,
        medals: this.screen === 'medals' ? this.medalView : null,
        newMedals: this.newMedals,
        medalCount: { unlocked: this.medals.length, total: MEDALS.length },
        tutorial: this.tutorial && this.tutorial.state.active ? this.tutorial.state : null,
        sensitivity: this.screen === 'sens' ? this.sensState : null,
        sens: this.sens,
        sprites: this.sprites,
        lowFx: true,
        quality: this.quality,
        menu: this.isHome() ? { items: this.menuItems(), index: this.menuIndex } : null,
        optionMenu: this.menu,
        toast: this.toast && now() < this.toast.until ? this.toast.text : '',
        devInfo: this.devInfo,
        // script-owned Canvas for the ruins cache (absent in Node tests / old hosts)
        Canvas: typeof globalThis.Canvas === 'function' ? globalThis.Canvas : null,
        profile: DEV_CAPTURE ? (this.devProfile || (this.devProfile = {})) : null,
      });
      if (DEV_CAPTURE) {
        const f0 = now();
        this.ctx.flush?.();
        this.devProfile.flush = (this.devProfile.flush || 0) + now() - f0;
      } else this.ctx.flush?.();
    },

    release() {
      this.visible = false;
      this.temple.reset();
      this.cancelFrame();
      this.stopSensor();
      try { this.sfx.stopMusic(); } catch { /* ignore */ }
    },

    // -------------------------------------------------------------- input --
    //
    // Temple only: no voice, no nod, no shake (fast head turns would trigger
    // false shakes). Tap = confirm / pulse. Swipe (ArrowUp/Down) = pause in a
    // run, recalibrate while paused, and page through the menus elsewhere.

    /** No head data: wait a moment, then let swipes pick the target so the run stays playable. */
    updateWithoutHead(dt) {
      if (!this.manual) {
        if (now() - this.poseWaitFrom < NO_POSE_MS) { this.game.update(0, {}); this.status = '等待头部追踪'; return; }
        this.manual = true;
        this.toast = { text: '未检测到陀螺仪 · 滑动切换目标', until: now() + 3000 };
      }
      const o = this.manualTarget;
      if (o && !o.alive) this.manualTarget = null;
      if (!this.manualTarget && !this.game.choosing) this.aimNext(1);
      const target = this.manualTarget;
      this.game.update(dt, target ? { look: { ...lookAt([target.x, target.y, target.z]), roll: 0 } } : {});
    },

    /** Swipe aiming: the next enemy to the right (+1) or left (-1), wrapping. */
    aimNext(dir) {
      const alive = this.game.objects.filter((o) => o.alive).sort((a, b) => a.a - b.a);
      if (!alive.length) { this.manualTarget = null; return; }
      const i = alive.indexOf(this.manualTarget);
      if (i >= 0) { this.manualTarget = alive[(i + dir + alive.length) % alive.length]; return; }
      const gap = (o) => Math.abs(wrapAngle(o.a - this.game.yaw));
      this.manualTarget = alive.reduce((best, o) => (gap(o) < gap(best) ? o : best));
    },

    beginRun() {
      if (this.game.phase === 'over') this.game.restart();
      else this.game.start();
      this.sfx.unlock();
      this.sfx.startMusic();
      this.status = '开始';
      this.manual = false;
      this.manualTarget = null;
      this.poseWaitFrom = now();
      if (this.sensor === null) this.startSensor();
      this.lastPhase = 'playing';
      this.newMedals = [];
    },

    /** Double tap during a run (or on the result screen): Continue / Home. */
    onDoubleTap() {
      if (!this.visible) return;
      const inRun = this.screen === 'game' && this.game.phase === 'playing' && !this.game.choosing
        && !this.menu && !(this.tutorial && this.tutorial.state.active);
      if (inRun) { this.openMenu('pause'); return; }
      if (this.screen === 'game' && this.game.phase === 'over' && !this.menu) { this.openMenu('over'); return; }
      this.onTap(); // elsewhere a double tap simply confirms
    },

    /**
     * Back (Backspace; the host also sends it for a slow double tap). Returns
     * true when the page takes it over; on the home screen the host default
     * (leave the agent) runs. `act` is false for the second phase of one press.
     */
    onBack(act) {
      if (!this.visible) return false;
      if (this.menu) { if (act && this.menu.kind === 'pause') { this.menu.index = 0; this.selectMenu(); } return true; }
      if (this.game.choosing) return true; // cards stay until a skill is picked
      if (this.tutorial && this.tutorial.state.active) { if (act) this.tutorial.skip(); return true; }
      if (this.screen === 'sens') {
        if (act) { if (this.sensState && !this.sensState.state.done && this.sensStored && !this.pendingStart) { this.sensState = null; this.goHome(); } else { if (this.sensState) this.sensState.skip(); this.finishSensitivity(); } }
        return true;
      }
      if (this.screen === 'medals') { if (act) this.goHome(); return true; }
      if (this.game.phase === 'playing') { if (act) this.openMenu('pause'); return true; }
      if (this.game.phase === 'over') { if (act) this.goHome(); return true; }
      return false; // home: let the host close the agent
    },

    openMenu(kind) {
      this.menu = {
        kind,
        items: kind === 'pause'
          ? [{ id: 'continue', label: '继续' }, { id: 'home', label: '返回主页' }]
          : [{ id: 'continue', label: '再来一局' }, { id: 'home', label: '返回主页' }],
        index: 0,
        openedAt: now(),
      };
      if (kind === 'pause') { this.paused = true; this.sfx.stopMusic(); }
      this.sfx.play('calibrate');
      this.paint();
    },

    selectMenu() {
      const m = this.menu;
      if (!m) return;
      const item = m.items[m.index];
      this.menu = null;
      this.sfx.play('calibrate');
      if (m.kind === 'pause' && item.id === 'continue') {
        this.paused = false;
        this.last = now();
        this.sfx.resume();
        this.sfx.startMusic();
        this.game.invuln = Math.max(this.game.invuln, 0.6);
        this.status = '继续';
      } else if (item.id === 'continue') {
        this.pendingStart = true;
        this.continueFirstRun();
      } else {
        // home: an abandoned run is dropped
        this.paused = false;
        this.sfx.stopMusic();
        this.game.reset();
        this.lastPhase = 'ready';
        this.goHome();
      }
      this.paint();
    },

    onTap() {
      if (!this.visible) return;
      this.sfx.revive();
      // option menus (pause / result)
      if (this.menu) {
        this.selectMenu();
        return;
      }
      // level-up cards
      if (this.game.choosing) {
        if (now() - this.choiceOpenedAt < 450) return; // don't pick by accident mid-burst
        this.game.chooseSkill();
        this.paint();
        return;
      }
      if (this.screen === 'sens') {
        // tap leaves the test: save a finished result, otherwise keep the old one
        const st = this.sensState;
        if (st && !st.state.done) {
          if (this.pendingStart || !this.sensStored) st.skip(); // first play: skip keeps what was measured
          else { this.sensState = null; this.goHome(); return; }
        }
        this.finishSensitivity();
        return;
      }
      if (this.tutorial && this.tutorial.state.active) {
        this.tutorial.update({ tap: true });
        // a tap always moves on: it stands in for the look step on show
        if (this.tutorial.state.index === 0) this.tutorial.update({ yaw: -1 });
        else if (this.tutorial.state.index === 1) this.tutorial.update({ yaw: 1 });
        if (this.tutorial.state.done) this.finishTutorial();
        this.paint();
        return;
      }
      if (this.screen === 'medals') { this.goHome(); return; }
      if (this.isHome()) {
        this.activateMenu();
        return;
      }
      if (this.paused && this.game.phase === 'playing') { this.openMenu('pause'); return; }
      if (this.game.phase === 'over') {
        this.openMenu('over'); // single or double tap on the result screen shows the options
      } else if (!this.game.pulse()) {
        this.sfx.play('empty'); // not charged yet: a short dull click, nothing else
      }
    },

    onSwipe(dir = 1) {
      if (!this.visible) return;
      if (this.menu) {
        const n = this.menu.items.length;
        this.menu.index = (this.menu.index + (dir < 0 ? -1 : 1) + n) % n;
        this.sfx.play('warn', dir < 0 ? -1 : 1);
        this.paint();
        return;
      }
      if (this.game.choosing) {
        this.game.moveChoice(dir);
        this.sfx.play('warn', dir < 0 ? -1 : 1);
        this.paint();
        return;
      }
      if (this.screen === 'sens') { this.onTap(); return; } // skip, as the screen says
      if (this.screen === 'medals') { this.goHome(); return; }
      if (this.tutorial && this.tutorial.state.active) {
        this.tutorial.skip();
        this.finishTutorial();
        return;
      }
      if (this.game.phase === 'playing' && this.screen === 'game') {
        if (this.manual) { this.aimNext(dir < 0 ? -1 : 1); return; }
        // during a run a swipe re-centres "straight ahead" on where you look now
        this.recalibrate();
        this.sfx.play('calibrate');
        this.toast = { text: '已校准正前方', until: now() + 1200 };
        return;
      }
      if (this.game.phase === 'over') return; // tap or double tap opens the options
      if (this.isHome()) {
        const n = this.menuItems().length;
        this.menuIndex = (this.menuIndex + (dir < 0 ? -1 : 1) + n) % n;
        this.sfx.play('warn', dir < 0 ? -1 : 1); // the left/right tick doubles as a menu click
        this.paint();
        return;
      }
    },

    /** Every temple / hardware key goes through the gesture gate (lib/temple.js). */
    handleKey(event, phase) {
      // the host only sends keys to the page on screen: if it skipped onShow, catch up
      if (!this.visible && !this.unloaded) this.onShow();
      const code = event && (event.code || event.key);
      if (this.temple.handle(code, phase)) {
        try { if (event.preventDefault) event.preventDefault(); } catch { /* ignore */ }
      }
    },

    onKeyDown(event) { this.handleKey(event, 'down'); },

    onKeyUp(event) { this.handleKey(event, 'up'); },

    /** Native tap on the canvas (the host may fire it for a temple tap too). */
    onCanvasTap() {
      if (!this.visible && !this.unloaded) this.onShow();
      this.temple.handle('Tap', 'up');
    },

    // The host can send focus/blur before onLoad has built the game and audio.
    onHostBlur() {
      this.focused = false;
      if (!this.game || !this.sfx) return;
      if (this.game.phase === 'playing' && !this.menu && !this.game.choosing) this.openMenu('pause');
      this.sfx.stopMusic();
    },

    onHostFocus() {
      this.focused = true;
      this.last = now();
      if (this.sfx) this.sfx.resume();
      // stay paused after an interruption; the player taps to continue
    },

    // ------------------------------------------------- tutorial & medals --

    finishTutorial() {
      this.tutorial = null;
      this.needsTutorial = false;
      try { this.storage.set('railgunner.tutorial.front60', '1'); } catch { /* ignore */ }
      this.continueFirstRun();
      this.paint();
    },

    unlockMedals() {
      const run = {
        score: this.game.score,
        kills: this.game.kills,
        comboMax: this.game.comboMax,
        level: this.game.level,
        time: this.game.timeAlive,
        pulses: this.game.pulses,
        hitsTaken: this.game.breaches,
        heals: this.game.healsGained,
      };
      this.lifetime = mergeLifetime(this.lifetime, run);
      const fresh = evaluate(run, this.lifetime, this.medals);
      if (fresh.length) {
        this.medals = [...this.medals, ...fresh.map((m) => m.id)];
        this.newMedals = fresh.map((m) => m.name);
        try { this.storage.set('railgunner.medals.front60', JSON.stringify(this.medals)); } catch { /* ignore */ }
        this.sfx.play('medal');
        if (VOICE_CALLOUTS) this.sfx.speak(`获得勋章 ${this.newMedals.join('、')}`);
      }
      try { this.storage.set('railgunner.lifetime.front60', JSON.stringify(this.lifetime)); } catch { /* ignore */ }
    },

    // ----------------------------------------------------------- feedback --

    handleEvents(events) {
      for (const e of events) {
        switch (e.type) {
          case 'shot': this.sfx.play('shot'); break;
          case 'kill': this.sfx.play(e.cause === 'pulse' ? 'pulseKill' : 'kill', e.combo); break;
          case 'boom': this.sfx.play('boom'); break;
          case 'combo': this.sfx.play('combo', e.combo); break;
          case 'hurt': this.sfx.play('hurt'); break;
          case 'heal': this.sfx.play('heal'); break;
          case 'healBonus': this.sfx.play('heal'); break;
          case 'pulseReady': this.sfx.play('ready'); break;
          case 'pulse': this.sfx.play('pulse'); break;
          case 'warn': this.sfx.play('warn', e.side); break;
          case 'level': this.sfx.play('level', e.widened); break;
          case 'levelup': this.choiceOpenedAt = now(); this.sfx.play('levelup'); break;
          case 'skill': this.sfx.play('skill'); break;
          case 'hover': this.sfx.play('hover'); break;
          case 'over':
            this.sfx.stopMusic();
            this.sfx.play('over');
            this.unlockMedals();
            if (this.game.score > this.best) {
              this.best = this.game.score;
              this.game.best = this.best;
              try { this.storage.set('railgunner.best.front60', String(this.best)); } catch { /* ignore */ }
            }
                  break;
          default: break;
        }
      }
    },
  };
}
