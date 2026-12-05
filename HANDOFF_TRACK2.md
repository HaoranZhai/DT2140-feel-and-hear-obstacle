# Track 2 Handoff Guide — Audio, Haptics & Telemetry (`audio_haptics.js` & `logger.js`)

This document specifies everything needed to implement **Track 2** (`audio_haptics.js` and `logger.js`) and connect it to **Track 1** (`game.js`, `seeds.js`, `index.html`) with **zero merge conflicts**.

---

## 1. Architecture Boundary

- **Track 1 (`game.js`, `seeds.js`, `styles.css`, `index.html`) is complete and strictly decoupled**:
  - `game.js` contains **zero** calls to `AudioContext` or `navigator.vibrate`.
  - All multimodal cues and logging are triggered exclusively through the `GameHooks` callback object passed into `new GameEngine(canvas, config, hooks)`.
- **Track 2 owns**:
  1. `audio_haptics.js` — Web Audio 3-tier warning tones + Web Vibration 3-tier pulse patterns, gated by `config.condition` (`"V"`, `"V+A"`, `"V+H"`, `"V+A+H"`).
  2. `logger.js` — Event recorder, `localStorage` auto-persistence, and JSON/CSV export on trial completion.

---

## 2. How to Plug Track 2 into `index.html`

`index.html` already includes a clean hook resolver (`resolveGameHooks`) that checks `window.ExperimentHooks` before falling back to `MockHooks`.

Add your module script to `index.html` (right before the existing `<script type="module">` or inside it):

```html
<script type="module">
  import { createAudioHaptics } from "./audio_haptics.js";
  import { createLogger } from "./logger.js";

  const audioHaptics = createAudioHaptics();
  const logger = createLogger();

  window.ExperimentHooks = {
    onTrialStart(config, startTimestampMs) {
      audioHaptics.onTrialStart(config, startTimestampMs);
      logger.onTrialStart(config, startTimestampMs);
    },
    onWarningZoneChange(payload) {
      audioHaptics.onWarningZoneChange(payload);
      logger.onWarningZoneChange(payload);
    },
    onFogStateChange(payload) {
      logger.onFogStateChange(payload);
    },
    onPlayerSwitch(payload) {
      logger.onPlayerSwitch(payload);
    },
    onObstacleResolved(payload) {
      logger.onObstacleResolved(payload);
    },
    onTrialEnd(summaryStats, endTimestampMs) {
      audioHaptics.onTrialEnd(summaryStats, endTimestampMs);
      logger.onTrialEnd(summaryStats, endTimestampMs);
    }
  };
</script>
```

> **Note:** `index.html` always displays the Summary Overlay after `window.ExperimentHooks.onTrialEnd(...)` finishes, so you do not need to modify the UI state machine.

---

## 3. Standard Interface Contract (`TrialConfig` & `GameHooks`)

### 3.1 `TrialConfig` (passed to `onTrialStart`)
```js
{
  participantId: "P01",   // string
  orderGroup: 1,          // number: 1 | 2 | 3 | 4
  condition: "V+H",       // "V" | "V+A" | "V+H" | "V+A+H"
  seedId: "seed_1",       // "practice" | "seed_1" | "seed_2" | "seed_3" | "seed_4"
  runDurationMs: 120000   // 60000 for "practice", 120000 for formal seeds
}
```

### 3.2 Timebase Convention (Important)
- `onTrialStart(config, startTimestampMs)` & `onTrialEnd(summaryStats, endTimestampMs)`: `startTimestampMs` and `endTimestampMs` are `performance.now()` timestamps.
- **All mid-trial event fields** (`timestampMs`, `tWarnMs`, `tSwitchMs`): elapsed milliseconds since trial start (`0.0` → `120000.0`, rounded to `0.1 ms`), directly matching the JSON log schema.

### 3.3 Exact `GameHooks` Payloads

1. **`onTrialStart(config, startTimestampMs)`**
   - Fires synchronously inside the Start button click handler (**safe user gesture** to create/resume `AudioContext`).
   - Store `config.condition` to enable/disable audio (`"V+A"`, `"V+A+H"`) and haptics (`"V+H"`, `"V+A+H"`).

2. **`onWarningZoneChange({ obstacleId, zone, ttcMs, visualState, timestampMs })`**
   - Edge-triggered: fires **only** when `zone` or `obstacleId` changes.
   - `zone`:
     - `0`: Safe / threat dodged / obstacle collided (`obstacleId: null`, `ttcMs: null`) → **immediately stop all audio & call `navigator.vibrate(0)`**.
     - `1` (Far): `1000 < ttcMs <= 1500 ms` → slow pulse / low-frequency tone.
     - `2` (Mid): `500 < ttcMs <= 1000 ms` → medium pulse / mid-frequency tone.
     - `3` (Imminent): `0 < ttcMs <= 500 ms` → rapid pulse / high-frequency tone.
   - Guaranteed to emit `zone: 0` right before `onTrialEnd` if a threat is still active at trial end.

3. **`onFogStateChange({ visualState, fogOpacity, timestampMs })`**
   - `visualState`: `"clear" | "foggy"`.
   - Fires at the midpoint of each 1.5s fade transition (~15.75s, ~30.75s, ~45.75s, ...).

4. **`onPlayerSwitch({ fromLane, toLane, activeThreatObstacleId, activeThreatZone, visualState, timestampMs })`**
   - `fromLane`, `toLane`: `0` (left) or `1` (right).
   - If `activeThreatObstacleId === null`, log this event into `premature_switches`:
     ```json
     { "timestamp_ms": 22310.2, "visual_state": "foggy", "from_lane": 1, "to_lane": 0 }
     ```

5. **`onObstacleResolved({ obstacleId, lane, outcome, wasEverThreat, tWarnMs, tSwitchMs, rtMs, visualState, timestampMs })`**
   - `outcome`: `"avoided" | "collided" | "non_threat_passed"`.
   - `tWarnMs`: elapsed ms when obstacle first entered `zone >= 1` in player's lane (`null` if `non_threat_passed`).
   - `tSwitchMs`: elapsed ms of player's first avoidance switch (`null` if never switched).
   - `rtMs`: `tSwitchMs - tWarnMs` for `"avoided"` trials; `null` for `"collided"` or `"non_threat_passed"`.
   - `visualState`: attributed to the visual state when the threat entered `zone >= 1` (`warnVisualState`), ensuring consistent Clear/Foggy attribution near block boundaries.

6. **`onTrialEnd(summaryStats, endTimestampMs)`**
   - **Audio/Haptics**: Immediately cancel any repeating timers, stop oscillators, and call `navigator.vibrate(0)`.
   - **Logger**: Save full JSON payload to `localStorage` (key e.g. `dt2140_${participantId}_${condition}_${seedId}_${Date.now()}`) and trigger automatic `.json` file download.
   - `summaryStats` already contains all required summary fields:
     ```js
     {
       total_threat_obstacles,
       collisions_clear,
       collisions_foggy,
       avoided_clear,
       avoided_foggy,
       mean_rt_clear_ms,
       mean_rt_foggy_ms,
       premature_actions_clear,
       premature_actions_foggy,
       total_obstacles_resolved,
       elapsed_ms
     }
     ```

---

## 4. Target JSON Export Schema (for Track 4 Python Analysis)

```json
{
  "participant_id": "P01",
  "order_group": 1,
  "condition": "V+A+H",
  "seed_id": "seed_1",
  "user_agent": "Mozilla/5.0 ...",
  "screen_size": "393x873",
  "start_time_iso": "2026-12-09T10:15:00.000Z",
  "summary": {
    "total_threat_obstacles": 36,
    "collisions_clear": 1,
    "collisions_foggy": 3,
    "mean_rt_clear_ms": 482.5,
    "mean_rt_foggy_ms": 615.2,
    "premature_actions_clear": 1,
    "premature_actions_foggy": 2
  },
  "events": [
    {
      "obstacle_id": 12,
      "lane": 0,
      "visual_state": "foggy",
      "was_ever_threat": true,
      "t_warn_ms": 14250.4,
      "t_switch_ms": 14710.8,
      "rt_ms": 460.4,
      "outcome": "avoided"
    }
  ],
  "premature_switches": [
    { "timestamp_ms": 22310.2, "visual_state": "foggy", "from_lane": 1, "to_lane": 0 }
  ]
}
```

---

## 5. Pilot Calibration Checklist

- [ ] **Fog opacity**: Adjust `MAX_FOG_ALPHA` at the top of `game.js` (default `0.78`) if obstacles in `V` (Visual-only) Foggy blocks are too easy or completely invisible on the test Android screen.
- [ ] **Vibration hardware test**: Verify minimum perceivable pulse width (`T_on`) and distinguishable `T_off` intervals for Zones 1 / 2 / 3 on the target Android phone in Chrome.
- [ ] **Condition isolation**: Confirm `V` triggers neither sound nor vibration; `V+A` triggers audio only; `V+H` triggers vibration only; `V+A+H` triggers both synchronized on `onWarningZoneChange`.
- [ ] **Clean stop**: Confirm tapping `Stop` in the Debug HUD or completing the 120s timer immediately halts both vibration and audio.
- [ ] **Participant mode**: Uncheck `Show Debug HUD` on the start screen before formal data collection.
