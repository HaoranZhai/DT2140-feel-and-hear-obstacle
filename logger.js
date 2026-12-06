const STORAGE_INDEX_KEY = "dt2140_trial_index_v1";
const STORAGE_PREFIX = "dt2140_trial_v1_";
const ACTIVE_KEY = "dt2140_active_trial_v1";

function round1(value) {
  return value === null || value === undefined ? null : Math.round(Number(value) * 10) / 10;
}

function safeString(value) {
  return String(value ?? "").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 80) || "unknown";
}

function readIndex() {
  try { return JSON.parse(localStorage.getItem(STORAGE_INDEX_KEY) || "[]"); }
  catch (_) { return []; }
}

function writeIndex(index) {
  try { localStorage.setItem(STORAGE_INDEX_KEY, JSON.stringify(index)); }
  catch (err) { console.warn("[Logger] Could not persist trial index:", err); }
}

function downloadText(filename, text, mimeType) {
  if (typeof document === "undefined") return;
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function allSavedTrials() {
  return readIndex().map((key) => {
    try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; }
  }).filter(Boolean);
}

export function exportAllTrialsCsv() {
  const trials = allSavedTrials();
  const columns = [
    "participant_id", "order_group", "condition", "seed_id", "start_time_iso",
    "user_agent", "screen_size", "event_type", "obstacle_id", "lane",
    "visual_state", "was_ever_threat", "outcome", "t_warn_ms", "t_switch_ms",
    "rt_ms", "timestamp_ms", "from_lane", "to_lane", "summary_json"
  ];
  const rows = [columns];
  for (const trial of trials) {
    const common = [trial.participant_id, trial.order_group, trial.condition, trial.seed_id,
      trial.start_time_iso, trial.user_agent, trial.screen_size];
    for (const event of trial.events || []) {
      rows.push([...common, "obstacle", event.obstacle_id, event.lane, event.visual_state,
        event.was_ever_threat, event.outcome, event.t_warn_ms, event.t_switch_ms,
        event.rt_ms, event.timestamp_ms, "", "", JSON.stringify(trial.summary)]);
    }
    for (const action of trial.premature_switches || []) {
      rows.push([...common, "premature_switch", "", "", action.visual_state, "", "",
        "", "", "", action.timestamp_ms, action.from_lane, action.to_lane,
        JSON.stringify(trial.summary)]);
    }
  }
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  downloadText(`dt2140_trials_${new Date().toISOString().slice(0, 10)}.csv`, `\uFEFF${csv}`, "text/csv;charset=utf-8");
  return csv;
}

export function createLogger() {
  let trial = null;
  let startPerfMs = null;

  function persistActive() {
    if (!trial) return;
    try { localStorage.setItem(ACTIVE_KEY, JSON.stringify(trial)); }
    catch (err) { console.warn("[Logger] Could not persist active trial:", err); }
  }

  function persistEvent() { persistActive(); }

  return {
    onTrialStart(config, startTimestampMs) {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      startPerfMs = Number(startTimestampMs);
      trial = {
        trial_id: id,
        participant_id: String(config.participantId),
        order_group: Number(config.orderGroup),
        condition: String(config.condition),
        seed_id: String(config.seedId),
        user_agent: typeof navigator === "undefined" ? "unknown" : navigator.userAgent,
        screen_size: typeof window === "undefined" ? "unknown" : `${window.innerWidth}x${window.innerHeight}`,
        start_time_iso: new Date().toISOString(),
        start_timestamp_perf_ms: startPerfMs,
        events: [],
        fog_state_changes: [],
        warning_zone_changes: [],
        player_switches: [],
        premature_switches: [],
        summary: null
      };
      persistActive();
    },

    onWarningZoneChange(payload) {
      if (!trial) return;
      trial.warning_zone_changes.push({
        obstacle_id: payload.obstacleId ?? null,
        zone: Number(payload.zone),
        ttc_ms: payload.ttcMs == null ? null : round1(payload.ttcMs),
        visual_state: payload.visualState,
        timestamp_ms: round1(payload.timestampMs)
      });
      persistEvent();
    },

    onFogStateChange(payload) {
      if (!trial) return;
      trial.fog_state_changes.push({
        visual_state: payload.visualState,
        fog_opacity: payload.fogOpacity,
        timestamp_ms: round1(payload.timestampMs)
      });
      persistEvent();
    },

    onPlayerSwitch(payload) {
      if (!trial) return;
      const action = {
        timestamp_ms: round1(payload.timestampMs),
        from_lane: payload.fromLane,
        to_lane: payload.toLane,
        active_threat_obstacle_id: payload.activeThreatObstacleId ?? null,
        active_threat_zone: payload.activeThreatZone ?? 0,
        visual_state: payload.visualState
      };
      trial.player_switches.push(action);
      if (action.active_threat_obstacle_id === null) {
        trial.premature_switches.push({
          timestamp_ms: action.timestamp_ms,
          visual_state: action.visual_state,
          from_lane: action.from_lane,
          to_lane: action.to_lane
        });
      }
      persistEvent();
    },

    onObstacleResolved(payload) {
      if (!trial) return;
      trial.events.push({
        obstacle_id: payload.obstacleId,
        lane: payload.lane,
        visual_state: payload.visualState,
        was_ever_threat: Boolean(payload.wasEverThreat),
        t_warn_ms: round1(payload.tWarnMs),
        t_switch_ms: round1(payload.tSwitchMs),
        rt_ms: payload.outcome === "avoided" && payload.rtMs != null ? round1(payload.rtMs) : null,
        outcome: payload.outcome,
        timestamp_ms: round1(payload.timestampMs)
      });
      persistEvent();
    },

    onTrialEnd(summaryStats, endTimestampMs) {
      if (!trial) return null;
      trial.summary = { ...summaryStats };
      trial.end_timestamp_perf_ms = Number(endTimestampMs);
      trial.end_time_iso = new Date().toISOString();
      trial.elapsed_ms = round1(Number(endTimestampMs) - startPerfMs);
      const storageKey = `${STORAGE_PREFIX}${safeString(trial.participant_id)}_${safeString(trial.condition)}_${safeString(trial.seed_id)}_${trial.trial_id}`;
      try {
        localStorage.setItem(storageKey, JSON.stringify(trial));
        const index = readIndex();
        index.push(storageKey);
        writeIndex(index);
        localStorage.removeItem(ACTIVE_KEY);
      } catch (err) {
        console.warn("[Logger] Could not persist completed trial:", err);
      }
      downloadText(`${storageKey}.json`, `${JSON.stringify(trial, null, 2)}\n`, "application/json");
      const completed = trial;
      trial = null;
      startPerfMs = null;
      return completed;
    },

    exportCsv: exportAllTrialsCsv,
    getSavedTrials: allSavedTrials
  };
}
