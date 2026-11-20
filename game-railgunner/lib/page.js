// AIUI page adapter: sensor lifecycle, calibration, frame loop, canvas wiring, temple input.
// Only this file touches host APIs; game-core / render / pose stay pure.

import wx from 'wx';
import { createGame } from './game-core.js';
import { draw } from './render.js';
import { isValidQuaternion, relativePose } from './pose.js';
import { createAuth } from './auth.js';
import { createLeaderboard } from './leaderboard.js';
import { createSfx } from './audio.js';
import { createTutorial } from './tutorial.js';
import { DEFAULT_SENS, createSensitivity } from './sensitivity.js';
import { MEDALS, emptyLifetime, evaluate, medalSummary, mergeLifetime } from './achievements.js';
import { GAME_MODE, LEADERBOARD_ENDPOINT, MODE_LABEL, VOICE_CALLOUTS } from './config.js';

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

const FRAME_MS = 33;
const now = () => Date.now();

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
      this.timer = null;
      this.status = '';
      this.calibrationAt = 0;
      this.paused = false;
      this.focused = true;

      // leaderboard / account authorization
      this.screen = 'game';
      this.lastPhase = 'ready';
      this.rankText = '';
      this.storage = makeStorage();
      this.sfx = createSfx();
      this.best = Number(this.storage.get('railgunner.best.front60') || 0) || 0;
      this.game.best = this.best;
      this.auth = createAuth(this.storage);
      this.auth.load();
      this.lb = createLeaderboard({
        endpoint: LEADERBOARD_ENDPOINT,
        mode: GAME_MODE,
        storage: this.storage,
      });
      this.medals = [];
      try { this.medals = JSON.parse(this.storage.get('railgunner.medals.front60') || '[]') || []; } catch { this.medals = []; }
      this.lifetime = emptyLifetime();
      try { this.lifetime = { ...emptyLifetime(), ...(JSON.parse(this.storage.get('railgunner.lifetime.front60') || '{}') || {}) }; } catch { /* ignore */ }
      // first play: home -> tap -> sensitivity test -> tutorial -> run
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
      this.board = {
        loading: false,
        entries: [],
        me: null,
        error: '',
        message: '',
        signedIn: !!this.auth.state.profile,
        online: this.lb.online,
        modeLabel: MODE_LABEL,
      };
    },

    onReady() {
      try {
        this.ctx = wx.createCanvasContext('scene');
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
      this.startSensor();
      this.loop();
    },

    onHide() { this.release(); },
    onUnload() { this.release(); this.ctx = null; },

    // ------------------------------------------------------------- sensor --

    startSensor() {
      if (this.sensor) return;
      const Ctor = typeof AbsoluteOrientationSensor === 'function'
        ? AbsoluteOrientationSensor
        : globalThis.AbsoluteOrientationSensor;
      if (typeof Ctor !== 'function') {
        this.status = '未检测到姿态 · 可用电脑模拟';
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
            if (now() - this.calibrationAt >= 800) {
              this.base = this.latest.slice();
              this.status = '头部追踪正常';
            }
          } else {
            this.status = '头部追踪正常';
          }
        };
        this.onSensorError = () => {
          if (this.sensor !== sensor) return;
          this.status = '姿态不可用 · 游戏已暂停';
          this.stopSensor();
        };
        sensor.addEventListener('reading', this.onReading);
        sensor.addEventListener('error', this.onSensorError);
        sensor.start();
      } catch (err) {
        this.stopSensor();
        this.status = '姿态不可用 · 可用电脑模拟';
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
      if (!this.base || !this.latest || now() - this.readingAt > 300) return null;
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
      this.continueFirstRun();
      this.paint();
    },

    /** After each first-play step, move on to the next one, then start the run. */
    continueFirstRun() {
      if (!this.pendingStart) return;
      if (!this.sensStored) { this.startSensitivity(); return; }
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

    loop() {
      if (!this.visible) return;
      const t = now();
      const dt = Math.max(0, Math.min(0.1, (t - this.last) / 1000));
      this.last = t;

      if (this.screen === 'board') {
        this.game.update(0, {});
        this.paint();
        this.timer = setTimeout(() => { this.timer = null; this.loop(); }, Math.max(0, FRAME_MS - (now() - t)));
        return;
      }
      if (this.screen === 'sens') {
        const raw = this.readRawLook();
        if (this.sensState) this.sensState.update({ pose: raw, dt });
        // camera stays still during calibration so the marker doesn't drift
        this.game.update(0, {});
        this.paint();
        this.timer = setTimeout(() => { this.timer = null; this.loop(); }, Math.max(0, FRAME_MS - (now() - t)));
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
            this.game.update(dt, { look, headYaw: this.lastPose ? this.lastPose.yaw : undefined });
          } else {
            // never fake a pose: freeze the world instead of guessing
            this.game.update(0, {});
            this.status = '姿态丢失 · 请保持不动';
          }
        } else {
          this.game.update(dt, {}); // home / result screens keep animating
        }
      }
      this.devFrames += 1;
      const events = this.game.drainEvents();
      if (events.length) this.handleEvents(events);
      if (this.game.phase === 'over' && this.lastPhase !== 'over') {
        this.lastPhase = 'over';
        this.submitRun();
      }
      this.paint();
      this.devFrameMs = this.devFrameMs * 0.9 + (now() - t) * 0.1;
      if (now() - this.devFpsAt >= 1000) {
        this.devFps = this.devFrames;
        this.devFrames = 0;
        this.devFpsAt = now();
        if (DEV_CAPTURE) this.devInfo = `fps ${this.devFps} ${Math.round(this.devFrameMs)}ms sprites ${this.sprites ? Object.keys(this.sprites).length : 0} audio ${this.sfx.state()}`;
      }
      this.timer = setTimeout(() => { this.timer = null; this.loop(); }, Math.max(0, FRAME_MS - (now() - t)));
    },

    paint() {
      if (!this.ctx || !this.visible) return;
      draw(this.ctx, this.game, {
        status: this.status,
        paused: this.paused,
        calibrating: this.game.phase === 'ready' && !this.base && this.screen === 'game',
        board: this.screen === 'board' ? this.board : null,
        medals: this.screen === 'medals' ? this.medalView : null,
        rankText: this.rankText,
        newMedals: this.newMedals,
        medalCount: { unlocked: this.medals.length, total: MEDALS.length },
        tutorial: this.tutorial && this.tutorial.state.active ? this.tutorial.state : null,
        sensitivity: this.screen === 'sens' ? this.sensState : null,
        firstRun: !this.sensStored || this.needsTutorial,
        sens: this.sens,
        sprites: this.sprites,
        lowFx: true,
        devInfo: this.devInfo,
      });
      this.ctx.flush?.();
    },

    release() {
      this.visible = false;
      if (this.timer !== null) clearTimeout(this.timer);
      this.timer = null;
      this.stopSensor();
      try { this.sfx.stopMusic(); } catch { /* ignore */ }
    },

    // -------------------------------------------------------------- input --
    //
    // Temple only: no voice, no nod, no shake (fast head turns would trigger
    // false shakes). Tap = confirm / pulse. Swipe (ArrowUp/Down) = pause in a
    // run, recalibrate while paused, and page through the menus elsewhere.

    beginRun() {
      if (this.game.phase === 'over') this.game.restart();
      else this.game.start();
      this.sfx.unlock();
      this.sfx.startMusic();
      this.status = '开始';
      this.rankText = '';
      this.lastPhase = 'playing';
      this.newMedals = [];
    },

    onTap() {
      if (!this.visible) return;
      const t = now();
      if (t - (this.lastTapAt || 0) < 250) return; // a temple tap may arrive as both GlobalHook and Enter
      this.lastTapAt = t;
      this.sfx.revive();
      if (this.screen === 'sens') {
        const st = this.sensState;
        if (st && st.state.done) this.finishSensitivity();
        return;
      }
      if (this.tutorial && this.tutorial.state.active) {
        this.tutorial.update({ tap: true });
        if (this.tutorial.state.done) this.finishTutorial();
        this.paint();
        return;
      }
      if (this.screen === 'medals') { this.screen = 'game'; this.paint(); return; }
      if (this.screen === 'board') {
        if (!this.auth.state.profile) this.doLogin();
        else this.refreshBoard();
        return;
      }
      if (this.paused) {
        this.paused = false;
        this.last = now();
        this.sfx.resume();
        if (this.game.phase === 'playing') this.sfx.startMusic();
        this.status = '头部追踪正常';
        return;
      }
      if (!this.base) { this.status = '等待姿态数据'; return; }
      if (this.game.phase === 'ready' || this.game.phase === 'over') {
        this.pendingStart = true;
        this.continueFirstRun();
      } else if (!this.game.pulse()) {
        this.sfx.play('empty'); // not charged yet: a short dull click, nothing else
      }
    },

    onSwipe() {
      if (!this.visible) return;
      if (this.screen === 'sens') {
        if (this.sensState) this.sensState.skip();
        this.finishSensitivity();
        return;
      }
      if (this.tutorial && this.tutorial.state.active) {
        this.tutorial.skip();
        this.finishTutorial();
        return;
      }
      if (this.game.phase === 'playing' && this.screen === 'game') {
        if (!this.paused) {
          this.paused = true;
          this.sfx.stopMusic();
          this.status = '已暂停';
        } else {
          this.recalibrate();
          this.sfx.play('calibrate');
          this.status = '已重新校准 · 轻拍继续';
        }
        return;
      }
      // title / result screens: page through board -> medals -> sensitivity -> back
      if (this.screen === 'game') {
        this.screen = 'board';
        this.refreshBoard();
        return;
      }
      if (this.screen === 'board') {
        this.screen = 'medals';
        this.medalView = medalSummary(this.medals);
        this.paint();
        return;
      }
      if (this.screen === 'medals') {
        this.pendingStart = false; // retaking the test from the menu goes back home
        this.startSensitivity();
        return;
      }
      this.screen = 'game';
      this.status = '';
      this.paint();
    },

    onKeyUp(event) {
      const code = event.code || event.key;
      if (code === 'GlobalHook' || code === 'Enter') {
        if (event.preventDefault) event.preventDefault();
        this.onTap();
      } else if (code === 'ArrowUp' || code === 'ArrowDown') {
        if (event.preventDefault) event.preventDefault();
        this.onSwipe(code === 'ArrowUp' ? -1 : 1);
      }
      // Backspace is left to the host: it exits the game cleanly.
    },

    onHostBlur() {
      this.focused = false;
      if (this.game.phase === 'playing') this.paused = true;
      this.sfx.stopMusic();
      this.status = '已暂停';
    },

    onHostFocus() {
      this.focused = true;
      this.last = now();
      this.sfx.resume();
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

    // ------------------------------------------------------- leaderboard --

    refreshBoard() {
      if (this.board.loading) return;
      this.board.loading = true;
      this.board.error = '';
      this.board.signedIn = !!this.auth.state.profile;
      this.paint();
      this.lb.top(7)
        .then((res) => {
          this.board.entries = res.entries || [];
          this.board.me = res.me || null;
          this.board.online = !!res.online;
          this.board.error = res.error || '';
        })
        .catch((err) => { this.board.error = String(err.message || err); })
        .finally(() => {
          this.board.loading = false;
          this.paint();
        });
    },

    doLogin() {
      if (this.loggingIn) return;
      this.loggingIn = true;
      this.board.message = '正在请求账号授权…';
      this.paint();
      this.auth.login()
        .then(async (profile) => {
          this.board.signedIn = true;
          this.board.message = profile.notification ? String(profile.notification) : '';
          if (this.lb.online) {
            try {
              const res = await this.lb.login(profile);
              this.board.message = res.dev ? '开发模式登录（未校验 Rokid 账号）' : '已登录 Rokid 账号';
            } catch (err) {
              this.board.message = `登录失败：${String(err.message || err).slice(0, 24)}`;
            }
          } else if (!this.board.message) {
            this.board.message = '本地模式：配置服务器后才可上榜';
          }
        })
        .catch((err) => { this.board.message = `授权失败：${String(err.message || err).slice(0, 24)}`; })
        .finally(() => {
          this.loggingIn = false;
          this.refreshBoard();
        });
    },

    submitRun() {
      const run = {
        score: this.game.score,
        dist: Math.round(this.game.timeAlive), // seconds held; the board shows it as mm:ss
        kills: this.game.kills,
        mode: GAME_MODE,
      };
      this.rankText = '成绩上传中…';
      this.paint();
      this.lb.submit(run)
        .then((res) => {
          if (res.online && res.rank) {
            this.rankText = `本次第 ${res.rank} 名 / 共 ${res.total} 人`;
          } else if (res.online === false && res.local) {
            this.rankText = this.lb.online ? '上传失败 · 已保存本地成绩' : '本地成绩 · 登录后上榜';
          } else {
            this.rankText = '成绩已提交';
          }
        })
        .catch((err) => { this.rankText = `上传失败：${String(err.message || err).slice(0, 18)}`; })
        .finally(() => this.paint());
    },
  };
}
