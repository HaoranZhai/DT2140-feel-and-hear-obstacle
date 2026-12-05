/**
 * game.js — Core Gameplay & Visual Engine (Track 1)
 *
 * KTH DT2140 Multimodal HCI Experiment: "Feel and Hear the Obstacle"
 * Two-Lane Tap-to-Switch Portrait Runner Game.
 *
 * STRICT DECOUPLING:
 *   This module contains ZERO Web Audio or Vibration calls.
 *   All multimodal feedback and telemetry logging are driven exclusively
 *   through the injected `hooks` (GameHooks) interface.
 *
 * TIMEBASE CONVENTION:
 *   - `onTrialStart(config, startTimestampMs)` receives `performance.now()` at start.
 *   - `onTrialEnd(summaryStats, endTimestampMs)` receives `performance.now()` at end.
 *   - All mid-trial event timestamps (`timestampMs`, `tWarnMs`, `tSwitchMs`) are
 *     elapsed milliseconds since trial start (`now - trialStartPerfMs`), rounded to 0.1 ms,
 *     so they align directly with the standard JSON log schema.
 */

import {
  generateLevel,
  PLAYER_Y,
  PLAYER_HALF_H,
  OBSTACLE_HALF_H,
  HIT_CONTACT_Y,
  SPAWN_Y
} from "./seeds.js";

/**
 * Top-level calibration constant for Pilot testing.
 * Controls maximum fog veil opacity during Foggy blocks so obstacles remain
 * faintly discernible rather than 100% invisible.
 */
export const MAX_FOG_ALPHA = 0.78;

/**
 * Input debounce cooldown (ms) to prevent accidental double-tap snap-back.
 */
export const SWITCH_COOLDOWN_MS = 120;

/**
 * Warning zone thresholds based strictly on Time-to-Contact (ms).
 * Resolution-independent across all smartphone screen heights.
 */
export const WARNING_ZONES = {
  FAR_MAX_MS: 1500,       // zone 1: 1000 < ttcMs <= 1500
  MID_MAX_MS: 1000,       // zone 2:  500 < ttcMs <= 1000
  IMMINENT_MAX_MS: 500    // zone 3:    0 < ttcMs <=  500
};

const PASS_CLEAR_Y = PLAYER_Y + PLAYER_HALF_H + OBSTACLE_HALF_H;
const LANE_CENTER_X = [0.28, 0.72]; // Normalized X centers for lane 0 (left) and lane 1 (right)

function round1(n) {
  return Math.round(n * 10) / 10;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function meanOrNull(arr) {
  if (!arr.length) return null;
  const sum = arr.reduce((acc, v) => acc + v, 0);
  return round1(sum / arr.length);
}

function computeZoneFromTtc(ttcMs) {
  if (ttcMs === null || ttcMs <= 0 || ttcMs > WARNING_ZONES.FAR_MAX_MS) return 0;
  if (ttcMs <= WARNING_ZONES.IMMINENT_MAX_MS) return 3;
  if (ttcMs <= WARNING_ZONES.MID_MAX_MS) return 2;
  return 1;
}

export class GameEngine {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} config - TrialConfig { participantId, orderGroup, condition, seedId, runDurationMs }
   * @param {object} hooks  - GameHooks implementation (Track 2 or MockHooks)
   * @param {object} [options] - Optional local UI callbacks (e.g., onHudUpdate)
   */
  constructor(canvas, config, hooks = {}, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.config = { ...config };
    this.hooks = hooks || {};
    this.options = options || {};

    // Generate deterministic level
    this.level = generateLevel(this.config.seedId);
    this.runDurationMs = this.config.runDurationMs || this.level.runDurationMs;

    // Runtime state
    this.running = false;
    this.rafId = null;
    this.trialStartPerfMs = 0;
    this.lastFramePerfMs = 0;
    this.elapsedMs = 0;

    // Player state
    this.playerLane = 0;
    this.playerVisualX = LANE_CENTER_X[0];
    this.lastSwitchPerfMs = -Infinity;

    // Obstacles state
    this.nextSpawnIndex = 0;
    this.activeObstacles = [];

    // Fog state machine
    this.fogOpacity = 0.0;
    this.visualState = "clear";

    // Warning zone state (for edge-triggered onWarningZoneChange)
    this.currentWarningZone = 0;
    this.currentWarningObstacleId = null;
    this.currentWarningTtcMs = null;

    // Visual effects
    this.roadScrollOffset = 0;
    this.collisionFlashAlpha = 0;
    this.shakeTimeLeft = 0;
    this.lastRtMs = null;

    // Trial summary accumulators
    this.stats = {
      totalThreatObstacles: 0,
      collisionsClear: 0,
      collisionsFoggy: 0,
      avoidedClear: 0,
      avoidedFoggy: 0,
      rtClearList: [],
      rtFoggyList: [],
      prematureClear: 0,
      prematureFoggy: 0,
      totalObstaclesResolved: 0
    };

    // Bound event listeners
    this._onPointerDown = this._handlePointerDown.bind(this);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onResize = this._resizeCanvas.bind(this);
    this._loop = this._tick.bind(this);

    this._resizeCanvas();
  }

  /**
   * Start the trial. Call directly inside the user's Start button click handler
   * so Track 2's `onTrialStart` can unlock Web Audio Context within a user gesture.
   */
  start() {
    if (this.running) return;

    this.running = true;
    this.trialStartPerfMs = performance.now();
    this.lastFramePerfMs = this.trialStartPerfMs;
    this.elapsedMs = 0;

    this._attachListeners();
    this._resizeCanvas();

    // Notify Track 2 / logger
    this._callHook("onTrialStart", { ...this.config, runDurationMs: this.runDurationMs }, this.trialStartPerfMs);

    // Kick off animation loop
    this.rafId = requestAnimationFrame(this._loop);
  }

  /**
   * Manually abort/stop the trial early (e.g., from Debug HUD).
   * Still emits onWarningZoneChange(zone: 0) and onTrialEnd cleanly.
   */
  stop() {
    if (!this.running) return;
    this._finishTrial(performance.now());
  }

  /**
   * Cleanly detach listeners and cancel animation frames.
   */
  destroy() {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._detachListeners();
  }

  /**
   * Read-only snapshot for the optional Debug HUD.
   */
  getLiveState() {
    return {
      elapsedMs: this.elapsedMs,
      remainingMs: Math.max(0, this.runDurationMs - this.elapsedMs),
      playerLane: this.playerLane,
      zone: this.currentWarningZone,
      ttcMs: this.currentWarningTtcMs,
      visualState: this.visualState,
      fogOpacity: this.fogOpacity,
      lastRtMs: this.lastRtMs,
      collisions: this.stats.collisionsClear + this.stats.collisionsFoggy,
      collisionsClear: this.stats.collisionsClear,
      collisionsFoggy: this.stats.collisionsFoggy,
      premature: this.stats.prematureClear + this.stats.prematureFoggy
    };
  }

  // ---------------------------------------------------------------------------
  // Event Listeners & Input Handling
  // ---------------------------------------------------------------------------

  _attachListeners() {
    this.canvas.addEventListener("pointerdown", this._onPointerDown, { passive: false });
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("resize", this._onResize);
  }

  _detachListeners() {
    this.canvas.removeEventListener("pointerdown", this._onPointerDown);
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("resize", this._onResize);
  }

  _resizeCanvas() {
    const rect = this.canvas.parentElement
      ? this.canvas.parentElement.getBoundingClientRect()
      : { width: window.innerWidth, height: window.innerHeight };

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);

    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _handlePointerDown(e) {
    if (!this.running) return;
    e.preventDefault();
    this._attemptLaneSwitch(performance.now());
  }

  _handleKeyDown(e) {
    if (!this.running || e.repeat) return;
    if (e.code === "Space" || e.code === "ArrowLeft" || e.code === "ArrowRight") {
      e.preventDefault();
      if (e.code === "ArrowLeft" && this.playerLane === 0) return;
      if (e.code === "ArrowRight" && this.playerLane === 1) return;
      this._attemptLaneSwitch(performance.now());
    }
  }

  _attemptLaneSwitch(nowPerfMs) {
    // 120ms debounce cooldown to prevent accidental double-tap snap-back
    if (nowPerfMs - this.lastSwitchPerfMs < SWITCH_COOLDOWN_MS) {
      return;
    }
    this.lastSwitchPerfMs = nowPerfMs;

    const elapsedMs = nowPerfMs - this.trialStartPerfMs;
    const fromLane = this.playerLane;
    const toLane = fromLane === 0 ? 1 : 0;

    // Identify whether an obstacle in `fromLane` is currently in warning zone 1-3
    const threatInfo = this._findNearestThreatInLane(fromLane);
    let activeThreatObstacleId = null;
    let activeThreatZone = 0;

    if (threatInfo && threatInfo.zone >= 1) {
      const obs = threatInfo.obstacle;
      activeThreatObstacleId = obs.id;
      activeThreatZone = threatInfo.zone;

      // Ensure objective baseline tWarnMs is recorded
      if (obs.tWarnMs === null) {
        obs.wasEverThreat = true;
        obs.tWarnMs = round1(elapsedMs);
        obs.warnVisualState = this.visualState;
      }

      // Record first valid avoidance switch for this threat
      if (obs.tSwitchMs === null) {
        obs.tSwitchMs = round1(elapsedMs);
        obs.rtMs = round1(Math.max(0, obs.tSwitchMs - obs.tWarnMs));
        this.lastRtMs = obs.rtMs;
      }
    } else {
      // Premature / false-alarm switch (no threat in warning window in current lane)
      if (this.visualState === "foggy") {
        this.stats.prematureFoggy += 1;
      } else {
        this.stats.prematureClear += 1;
      }
    }

    // Apply logical lane switch instantaneously
    this.playerLane = toLane;

    // Dispatch onPlayerSwitch hook
    this._callHook("onPlayerSwitch", {
      fromLane,
      toLane,
      activeThreatObstacleId,
      activeThreatZone,
      visualState: this.visualState,
      timestampMs: round1(elapsedMs)
    });

    // Immediately check if player switched into an overlapping obstacle & update warning zone
    this._checkCollisionsAndResolutions(elapsedMs);
    this._updateWarningZone(elapsedMs);
  }

  // ---------------------------------------------------------------------------
  // Main Frame-Rate Independent Loop
  // ---------------------------------------------------------------------------

  _tick(nowPerfMs) {
    if (!this.running) return;

    // Strictly delta-time physics (seconds), capped at 100ms for background-tab safety
    const rawDt = (nowPerfMs - this.lastFramePerfMs) / 1000;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    this.lastFramePerfMs = nowPerfMs;

    this.elapsedMs = nowPerfMs - this.trialStartPerfMs;

    // End of trial check
    if (this.elapsedMs >= this.runDurationMs) {
      this._finishTrial(nowPerfMs);
      return;
    }

    this._updateFogState(this.elapsedMs);
    this._spawnObstacles(this.elapsedMs);
    this._updatePhysics(dt);
    this._checkCollisionsAndResolutions(this.elapsedMs);
    this._updateWarningZone(this.elapsedMs);
    this._render();

    if (typeof this.options.onHudUpdate === "function") {
      this.options.onHudUpdate(this.getLiveState());
    }

    this.rafId = requestAnimationFrame(this._loop);
  }

  // ---------------------------------------------------------------------------
  // Fog State Machine (15s Clear / 15s Foggy + 1.5s Smooth Fade)
  // ---------------------------------------------------------------------------

  _updateFogState(elapsedMs) {
    const blockDuration = this.level.blockDurationMs;
    const fadeDuration = this.level.fogFadeMs;
    const blockIdx = Math.floor(elapsedMs / blockDuration);
    const timeInBlock = elapsedMs - blockIdx * blockDuration;
    const isFoggyBlock = blockIdx % 2 === 1;

    let opacity;
    if (blockIdx === 0) {
      // Trial always begins cleanly in Clear state
      opacity = 0.0;
    } else if (timeInBlock < fadeDuration) {
      // Smoothstep interpolation during the 1.5s transition window
      const t = timeInBlock / fadeDuration;
      const smoothT = t * t * (3 - 2 * t);
      opacity = isFoggyBlock
        ? smoothT * MAX_FOG_ALPHA
        : (1 - smoothT) * MAX_FOG_ALPHA;
    } else {
      opacity = isFoggyBlock ? MAX_FOG_ALPHA : 0.0;
    }

    this.fogOpacity = opacity;
    const nextVisualState = opacity >= MAX_FOG_ALPHA * 0.5 ? "foggy" : "clear";

    if (nextVisualState !== this.visualState) {
      this.visualState = nextVisualState;
      this._callHook("onFogStateChange", {
        visualState: this.visualState,
        fogOpacity: round3(this.fogOpacity),
        timestampMs: round1(elapsedMs)
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Obstacle Spawning, Physics & Resolution
  // ---------------------------------------------------------------------------

  _spawnObstacles(elapsedMs) {
    const schedule = this.level.obstacles;
    while (
      this.nextSpawnIndex < schedule.length &&
      elapsedMs >= schedule[this.nextSpawnIndex].spawnTimeMs
    ) {
      const spec = schedule[this.nextSpawnIndex++];
      const overshootSec = Math.max(0, (elapsedMs - spec.spawnTimeMs) / 1000);

      this.activeObstacles.push({
        id: spec.id,
        lane: spec.lane,
        speed: spec.speed,
        y: SPAWN_Y + overshootSec * spec.speed,
        resolved: false,
        outcome: null,
        wasEverThreat: false,
        tWarnMs: null,
        tSwitchMs: null,
        rtMs: null,
        warnVisualState: null,
        collidedFlash: false
      });
    }
  }

  _updatePhysics(dt) {
    // Advance obstacles using delta-time (normalized units/sec)
    for (let i = 0; i < this.activeObstacles.length; i++) {
      this.activeObstacles[i].y += this.activeObstacles[i].speed * dt;
    }

    // Prune obstacles that are completely below the viewport
    this.activeObstacles = this.activeObstacles.filter((obs) => obs.y < 1.15);

    // Smoothly glide player visual X toward target lane center (~18x/s exponential ease)
    const targetX = LANE_CENTER_X[this.playerLane];
    const lerpFactor = 1 - Math.exp(-22 * dt);
    this.playerVisualX += (targetX - this.playerVisualX) * lerpFactor;

    // Scroll subtle road lane markers at exact obstacle speed
    this.roadScrollOffset = (this.roadScrollOffset + this.level.obstacleSpeed * dt) % 0.12;

    // Decay collision visual feedback
    if (this.collisionFlashAlpha > 0) {
      this.collisionFlashAlpha = Math.max(0, this.collisionFlashAlpha - dt * 3.4);
    }
    if (this.shakeTimeLeft > 0) {
      this.shakeTimeLeft = Math.max(0, this.shakeTimeLeft - dt);
    }
  }

  _checkCollisionsAndResolutions(elapsedMs) {
    for (let i = 0; i < this.activeObstacles.length; i++) {
      const obs = this.activeObstacles[i];
      if (obs.resolved) continue;

      // 1. Check collision overlap
      if (
        obs.lane === this.playerLane &&
        obs.y >= HIT_CONTACT_Y &&
        obs.y <= PASS_CLEAR_Y
      ) {
        obs.resolved = true;
        obs.outcome = "collided";
        obs.wasEverThreat = true;
        obs.rtMs = null; // RT is only valid on successful avoidance
        obs.collidedFlash = true;

        const attrState = obs.warnVisualState || this.visualState;
        this.stats.totalThreatObstacles += 1;
        this.stats.totalObstaclesResolved += 1;
        if (attrState === "foggy") {
          this.stats.collisionsFoggy += 1;
        } else {
          this.stats.collisionsClear += 1;
        }

        // Subtle visual feedback without pausing/stopping the run
        this.collisionFlashAlpha = 1.0;
        this.shakeTimeLeft = 0.22;

        this._callHook("onObstacleResolved", {
          obstacleId: obs.id,
          lane: obs.lane,
          outcome: "collided",
          wasEverThreat: true,
          tWarnMs: obs.tWarnMs,
          tSwitchMs: obs.tSwitchMs,
          rtMs: null,
          visualState: attrState,
          timestampMs: round1(elapsedMs)
        });
        continue;
      }

      // 2. Check clean pass behind player
      if (obs.y > PASS_CLEAR_Y) {
        obs.resolved = true;
        this.stats.totalObstaclesResolved += 1;

        const attrState = obs.warnVisualState || this.visualState;
        if (obs.wasEverThreat) {
          obs.outcome = "avoided";
          this.stats.totalThreatObstacles += 1;
          if (attrState === "foggy") {
            this.stats.avoidedFoggy += 1;
            if (obs.rtMs !== null) this.stats.rtFoggyList.push(obs.rtMs);
          } else {
            this.stats.avoidedClear += 1;
            if (obs.rtMs !== null) this.stats.rtClearList.push(obs.rtMs);
          }
        } else {
          obs.outcome = "non_threat_passed";
        }

        this._callHook("onObstacleResolved", {
          obstacleId: obs.id,
          lane: obs.lane,
          outcome: obs.outcome,
          wasEverThreat: obs.wasEverThreat,
          tWarnMs: obs.tWarnMs,
          tSwitchMs: obs.tSwitchMs,
          rtMs: obs.outcome === "avoided" ? obs.rtMs : null,
          visualState: attrState,
          timestampMs: round1(elapsedMs)
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // TTC-Based Warning Zone Evaluation
  // ---------------------------------------------------------------------------

  _findNearestThreatInLane(lane) {
    let nearestObs = null;
    let minTtcMs = Infinity;

    for (let i = 0; i < this.activeObstacles.length; i++) {
      const obs = this.activeObstacles[i];
      if (obs.resolved || obs.lane !== lane) continue;
      if (obs.y >= HIT_CONTACT_Y) continue;

      const ttcMs = ((HIT_CONTACT_Y - obs.y) / obs.speed) * 1000;
      if (ttcMs > 0 && ttcMs < minTtcMs) {
        minTtcMs = ttcMs;
        nearestObs = obs;
      }
    }

    if (!nearestObs) {
      return { obstacle: null, ttcMs: null, zone: 0 };
    }

    const zone = computeZoneFromTtc(minTtcMs);
    return {
      obstacle: zone >= 1 ? nearestObs : null,
      ttcMs: round1(minTtcMs),
      zone
    };
  }

  _updateWarningZone(elapsedMs) {
    const info = this._findNearestThreatInLane(this.playerLane);
    const nextZone = info.zone;
    const nextObstacleId = info.obstacle ? info.obstacle.id : null;

    // Record objective baseline t0 (tWarnMs) the FIRST time an obstacle enters zone >= 1
    if (info.obstacle && nextZone >= 1 && info.obstacle.tWarnMs === null) {
      info.obstacle.wasEverThreat = true;
      info.obstacle.tWarnMs = round1(elapsedMs);
      info.obstacle.warnVisualState = this.visualState;
    }

    this.currentWarningTtcMs = info.ttcMs;

    // Fire hook ONLY when zone or obstacleId changes
    if (
      nextZone !== this.currentWarningZone ||
      nextObstacleId !== this.currentWarningObstacleId
    ) {
      this.currentWarningZone = nextZone;
      this.currentWarningObstacleId = nextObstacleId;

      this._callHook("onWarningZoneChange", {
        obstacleId: nextObstacleId,
        zone: nextZone,
        ttcMs: nextZone >= 1 ? info.ttcMs : null,
        visualState: this.visualState,
        timestampMs: round1(elapsedMs)
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Trial Completion
  // ---------------------------------------------------------------------------

  _finishTrial(endPerfMs) {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._detachListeners();

    const finalElapsedMs = round1(endPerfMs - this.trialStartPerfMs);

    // Ensure Track 2 stops any active audio/haptic alert before onTrialEnd
    if (this.currentWarningZone !== 0 || this.currentWarningObstacleId !== null) {
      this.currentWarningZone = 0;
      this.currentWarningObstacleId = null;
      this.currentWarningTtcMs = null;
      this._callHook("onWarningZoneChange", {
        obstacleId: null,
        zone: 0,
        ttcMs: null,
        visualState: this.visualState,
        timestampMs: finalElapsedMs
      });
    }

    const summaryStats = {
      total_threat_obstacles: this.stats.totalThreatObstacles,
      collisions_clear: this.stats.collisionsClear,
      collisions_foggy: this.stats.collisionsFoggy,
      avoided_clear: this.stats.avoidedClear,
      avoided_foggy: this.stats.avoidedFoggy,
      mean_rt_clear_ms: meanOrNull(this.stats.rtClearList),
      mean_rt_foggy_ms: meanOrNull(this.stats.rtFoggyList),
      premature_actions_clear: this.stats.prematureClear,
      premature_actions_foggy: this.stats.prematureFoggy,
      total_obstacles_resolved: this.stats.totalObstaclesResolved,
      elapsed_ms: finalElapsedMs
    };

    this._callHook("onTrialEnd", summaryStats, endPerfMs);
  }

  _callHook(name, ...args) {
    const fn = this.hooks && this.hooks[name];
    if (typeof fn === "function") {
      try {
        fn(...args);
      } catch (err) {
        console.error(`[GameEngine] Hook "${name}" threw an error:`, err);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // High-Contrast Minimalist Canvas Renderer
  // ---------------------------------------------------------------------------

  _render() {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.save();

    // Subtle horizontal shake on collision
    if (this.shakeTimeLeft > 0) {
      const mag = (this.shakeTimeLeft / 0.22) * 5;
      const dx = (Math.random() * 2 - 1) * mag;
      ctx.translate(dx, 0);
    }

    // 1. Background
    ctx.fillStyle = "#0b101b";
    ctx.fillRect(0, 0, w, h);

    // 2. Track geometry (centered portrait corridor)
    const trackMarginX = w * 0.06;
    const trackW = w - trackMarginX * 2;
    const midX = w * 0.5;

    // Subtle lane fills (slightly highlight current lane)
    const activeLaneX = this.playerLane === 0 ? trackMarginX : midX;
    ctx.fillStyle = "rgba(56, 189, 248, 0.045)";
    ctx.fillRect(activeLaneX, 0, trackW / 2, h);

    // Track side rails
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(trackMarginX, 0);
    ctx.lineTo(trackMarginX, h);
    ctx.moveTo(w - trackMarginX, 0);
    ctx.lineTo(w - trackMarginX, h);
    ctx.stroke();

    // Scrolling dashed center divider
    ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
    ctx.lineWidth = 2;
    ctx.setLineDash([h * 0.055, h * 0.065]);
    ctx.lineDashOffset = -this.roadScrollOffset * h;
    ctx.beginPath();
    ctx.moveTo(midX, 0);
    ctx.lineTo(midX, h);
    ctx.stroke();
    ctx.setLineDash([]);

    // Player horizontal reference line at y = 0.80
    const playerPy = PLAYER_Y * h;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(trackMarginX, playerPy);
    ctx.lineTo(w - trackMarginX, playerPy);
    ctx.stroke();

    // 3. Obstacles
    const obsW = Math.min(trackW * 0.36, 130);
    const obsH = OBSTACLE_HALF_H * 2 * h;

    for (let i = 0; i < this.activeObstacles.length; i++) {
      const obs = this.activeObstacles[i];
      const cx = LANE_CENTER_X[obs.lane] * w;
      const cy = obs.y * h;
      const x = cx - obsW / 2;
      const y = cy - obsH / 2;

      ctx.save();
      this._roundRect(ctx, x, y, obsW, obsH, 10);
      ctx.fillStyle = obs.collidedFlash ? "#ef4444" : "#f97316";
      ctx.fill();

      // High-contrast top highlight & hazard stripe
      ctx.strokeStyle = obs.collidedFlash ? "#fecaca" : "#ffedd5";
      ctx.lineWidth = 2;
      ctx.stroke();

      // Inner dark chevron bar for shape distinction
      ctx.fillStyle = "rgba(11, 16, 27, 0.38)";
      ctx.fillRect(x + 10, cy - 3, obsW - 20, 6);
      ctx.restore();
    }

    // 4. Periodic Fog Veil (covers lanes and approaching obstacles uniformly)
    if (this.fogOpacity > 0.002) {
      ctx.fillStyle = `rgba(186, 198, 212, ${this.fogOpacity.toFixed(4)})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 5. Player Avatar (drawn crisp above fog so player always knows their lane)
    const playerPx = this.playerVisualX * w;
    const playerW = Math.min(trackW * 0.24, 78);
    const playerH = PLAYER_HALF_H * 2 * h;

    ctx.save();
    // Subtle outer glow
    ctx.shadowColor = "rgba(56, 189, 248, 0.55)";
    ctx.shadowBlur = 14;
    this._roundRect(
      ctx,
      playerPx - playerW / 2,
      playerPy - playerH / 2,
      playerW,
      playerH,
      playerH * 0.45
    );
    ctx.fillStyle = "#38bdf8";
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Forward direction nose indicator
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.moveTo(playerPx, playerPy - playerH * 0.26);
    ctx.lineTo(playerPx - 7, playerPy + playerH * 0.12);
    ctx.lineTo(playerPx + 7, playerPy + playerH * 0.12);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 6. Subtle Collision Flash Overlay (edge vignette)
    if (this.collisionFlashAlpha > 0.01) {
      const grad = ctx.createRadialGradient(
        w / 2,
        h / 2,
        Math.min(w, h) * 0.25,
        w / 2,
        h / 2,
        Math.max(w, h) * 0.72
      );
      grad.addColorStop(0, "rgba(239, 68, 68, 0)");
      grad.addColorStop(1, `rgba(239, 68, 68, ${(this.collisionFlashAlpha * 0.55).toFixed(3)})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    // 7. Minimal top progress bar
    const progress = Math.min(1, Math.max(0, this.elapsedMs / this.runDurationMs));
    ctx.fillStyle = "rgba(15, 23, 42, 0.5)";
    ctx.fillRect(0, 0, w, 4);
    ctx.fillStyle = "#38bdf8";
    ctx.fillRect(0, 0, w * progress, 4);

    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
}
