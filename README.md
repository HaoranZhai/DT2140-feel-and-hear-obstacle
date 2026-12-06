# Feel and Hear the Obstacle — DT2140 Prototype

Portrait **Two-Lane Tap-to-Switch Runner** prototype for the KTH **DT2140 Multimodal Interaction and Interfaces** experiment.

The prototype investigates how **progressive distance-mapped audio and haptic warnings** affect obstacle-avoidance performance (reaction time, collision rate, premature actions) and cognitive workload (NASA-TLX) across **Clear** and **Visually Degraded (Foggy)** segments.

---

## Project Structure & Ownership

```text
runner-prototype/
├── index.html          # [Track 1 · Done] Start config UI, Canvas, Debug HUD, Summary overlay, MockHooks
├── styles.css          # [Track 1 · Done] Portrait 100dvh mobile layout (no zoom / no overscroll)
├── seeds.js            # [Track 1 · Done] Mulberry32 deterministic level generator (Practice + Seeds 1–4)
├── game.js             # [Track 1 · Done] Delta-time physics, fog state machine, Canvas renderer, GameHooks bus
├── audio_haptics.js    # [Track 2 · TODO] Web Audio 3-tier tones + Web Vibration 3-tier pulse patterns
├── logger.js           # [Track 2 · TODO] Event telemetry, localStorage backup, JSON/CSV export
├── README.md           # Project overview & quick start
└── HANDOFF_TRACK2.md   # Detailed integration & handoff guide for Track 2 teammate
```

---

## Quick Start (Local Testing)

Pure vanilla HTML5 + CSS3 + ES6 Modules — **no build tools or npm install required**.

### 1. Start a local static server
```bash
cd runner-prototype
python3 -m http.server 8000
```

### 2. Open in browser
- **MacBook / Desktop**: Open `http://localhost:8000` (use Chrome DevTools Device Toolbar for mobile viewport, or test with mouse clicks / `Space` / `ArrowLeft` / `ArrowRight`).
- **Phone on same Wi-Fi**: Open `http://<your-mac-lan-ip>:8000` on iPhone Safari or Android Chrome.
  - *Note*: Web Vibration API (`navigator.vibrate`) requires **Android Chrome** over **HTTPS** or `localhost` (GitHub Pages provides HTTPS automatically).

---

## Core Experimental Design (Track 1)

| Parameter | Value / Rule |
| :--- | :--- |
| **Controls** | Tap anywhere on canvas (`pointerdown`) to toggle between Left (`0`) and Right (`1`) lane; `120 ms` debounce cooldown prevents accidental double-tap snap-back. |
| **Resolution Independence** | Normalized vertical space (`y = 0.0` top → `1.0` bottom); player fixed at `y = 0.80`; all warning thresholds computed via **Time-to-Contact (`ttcMs`)**. |
| **Frame-Rate Independence** | `requestAnimationFrame` + `performance.now()` delta-time physics (identical behavior on 60Hz / 90Hz / 120Hz phones). |
| **Warning Zones ($D_{\text{warn}}$)** | Evaluated only for the nearest upcoming obstacle in the player's **current lane**:<br>• `zone 0`: `ttcMs > 1500 ms` or no obstacle ahead (Safe)<br>• `zone 1` (Far): `1000 < ttcMs <= 1500 ms` (records baseline $t_0$)<br>• `zone 2` (Mid): `500 < ttcMs <= 1000 ms`<br>• `zone 3` (Imminent): `0 < ttcMs <= 500 ms` |
| **Visual Degradation (Fog)** | Alternating `15s Clear` / `15s Foggy` blocks with `1.5s` smoothstep alpha fade. `MAX_FOG_ALPHA = 0.78` (exported top-level constant in `game.js` for Pilot calibration). |
| **Collision Behavior** | Subtle edge red flash + brief horizontal shake; **does not pause or stop** the run so every participant completes the exact same obstacle count. |
| **Deterministic Seeds** | `practice` (60s, 20 obstacles: 10 Clear / 10 Foggy) and `seed_1`–`seed_4` (120s each, 40 obstacles: 20 Clear / 20 Foggy, 20 Left / 20 Right, min spacing `> 2.1s`). |

---

## Deploying to GitHub Pages (For Android Testing)

1. Push this repository to GitHub.
2. Go to **Settings → Pages → Build and deployment**.
3. Set **Source** to `Deploy from a branch`, select `main` and `/ (root)`, then click **Save**.
4. Open the generated `https://<username>.github.io/<repo>/` URL directly in Android Chrome (HTTPS enabled for Web Audio + Vibration + full-screen PWA testing).

---

## Handoff to Track 2

See **[HANDOFF_TRACK2.md](./HANDOFF_TRACK2.md)** for the complete `GameHooks` contract, timebase specification, integration snippet, and JSON log schema.

## Track 2: Audio, Haptics & Telemetry

The repository includes `audio_haptics.js` and `logger.js`. No build step or
dependency installation is required.

Run locally with a static server:

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000` in desktop Chrome. Completed trials automatically
download a JSON file and are also retained in `localStorage`. The Summary
overlay's **Export CSV** button exports all saved trials as one CSV, with
participant, condition, seed, obstacle, and premature-switch fields linked in
each row. Storage keys include participant, condition, seed, and a unique trial
ID, so completed trials do not overwrite each other.

### Android pilot checklist

- Use Android Chrome over HTTPS (GitHub Pages is suitable); iPhone Safari is
  not a valid vibration test target for this project.
- On the setup screen, tap **Test vibration (0.5 s)**. If the API is unavailable
  or rejects the request, use Android Chrome directly. If the request is
  accepted but no pulse is felt, check system vibration and Do Not Disturb
  settings; a `true` return value does not prove the hardware moved.
- Test each condition: `V` = no sound/no vibration, `V+A` = sound only,
  `V+H` = vibration only, and `V+A+H` = both.
- Verify Zone 1/2/3 vibration pulses are respectively slow, medium, and fast
  and remain distinguishable while holding the phone normally. Calibrate
  `FEEDBACK_CONFIG.haptics` in `audio_haptics.js` if needed; the API cannot
  control vibration amplitude.
- Calibrate `FEEDBACK_CONFIG.audio.masterGain`, tone duration, frequencies,
  and intervals so the tones are audible but comfortable and distinguishable.
- Confirm Zone 0, the Debug HUD Stop button, and trial completion stop both
  feedback channels immediately.
- Confirm JSON contains participant, order group, condition, seed, screen, all
  hook event arrays, obstacle outcomes, avoided-only RTs, and Clear/Foggy
  summary values. Refresh after completing a trial and verify it remains
  available through Export CSV.
- For formal data collection, turn off **Show Debug HUD** before starting.
