/**
 * Track 2 feedback controller.
 *
 * All values below are intentionally centralised: calibrate these on the target
 * Android phone during the pilot. Vibration has no amplitude/intensity control;
 * only pulse on/off durations can be specified by navigator.vibrate().
 */
export const FEEDBACK_CONFIG = Object.freeze({
  audio: Object.freeze({
    masterGain: 0.08,
    oscillatorType: "sine",
    toneDurationMs: 110,
    zones: Object.freeze({
      1: Object.freeze({ frequencyHz: 280, intervalMs: 900 }),
      2: Object.freeze({ frequencyHz: 520, intervalMs: 560 }),
      3: Object.freeze({ frequencyHz: 880, intervalMs: 280 })
    })
  }),
  haptics: Object.freeze({
    zones: Object.freeze({
      1: Object.freeze({ onMs: 45, offMs: 900 }),
      2: Object.freeze({ onMs: 70, offMs: 490 }),
      3: Object.freeze({ onMs: 95, offMs: 185 })
    })
  })
});

const AUDIO_CONDITIONS = new Set(["V+A", "V+A+H"]);
const HAPTIC_CONDITIONS = new Set(["V+H", "V+A+H"]);

export function createAudioHaptics() {
  let audioContext = null;
  let masterGain = null;
  let config = null;
  let audioTimer = null;
  let hapticTimer = null;
  let activeOscillators = new Set();
  let activeZone = 0;
  let running = false;

  function canVibrate() {
    return typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
  }

  function stopAudio() {
    if (audioTimer !== null) {
      clearTimeout(audioTimer);
      audioTimer = null;
    }
    for (const oscillator of activeOscillators) {
      try { oscillator.stop(); } catch (_) { /* already stopped */ }
      try { oscillator.disconnect(); } catch (_) { /* already disconnected */ }
    }
    activeOscillators.clear();
  }

  function stopHaptics() {
    if (hapticTimer !== null) {
      clearTimeout(hapticTimer);
      hapticTimer = null;
    }
    // Do not even call the API in Visual-only or audio-only conditions. This
    // keeps condition isolation strict; haptic trials still receive the
    // required cancel pulse when their alert is stopped.
    if (canVibrate() && (hapticTimer !== null || (config && HAPTIC_CONDITIONS.has(config.condition)))) {
      try { navigator.vibrate(0); } catch (_) { /* unsupported/blocked */ }
    }
  }

  function stopFeedback() {
    stopAudio();
    stopHaptics();
    activeZone = 0;
  }

  function scheduleTone(zone) {
    if (!running || !config || !AUDIO_CONDITIONS.has(config.condition)) return;
    const settings = FEEDBACK_CONFIG.audio.zones[zone];
    if (!settings || !audioContext || audioContext.state === "closed") return;

    const now = audioContext.currentTime;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = FEEDBACK_CONFIG.audio.oscillatorType;
    oscillator.frequency.setValueAtTime(settings.frequencyHz, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(1, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + FEEDBACK_CONFIG.audio.toneDurationMs / 1000);
    oscillator.connect(gain);
    gain.connect(masterGain);
    activeOscillators.add(oscillator);
    oscillator.onended = () => {
      activeOscillators.delete(oscillator);
      try { oscillator.disconnect(); gain.disconnect(); } catch (_) { /* cleanup best effort */ }
    };
    oscillator.start(now);
    oscillator.stop(now + FEEDBACK_CONFIG.audio.toneDurationMs / 1000 + 0.02);
    audioTimer = setTimeout(() => scheduleTone(zone), settings.intervalMs);
  }

  function scheduleHaptic(zone) {
    if (!running || !config || !HAPTIC_CONDITIONS.has(config.condition) || !canVibrate()) return;
    const settings = FEEDBACK_CONFIG.haptics.zones[zone];
    if (!settings) return;
    try { navigator.vibrate(settings.onMs); } catch (_) { return; }
    hapticTimer = setTimeout(() => scheduleHaptic(zone), settings.onMs + settings.offMs);
  }

  return {
    onTrialStart(nextConfig) {
      stopFeedback();
      config = { ...nextConfig };
      running = true;
      if (AUDIO_CONDITIONS.has(config.condition) && typeof window !== "undefined" && window.AudioContext) {
        try {
          if (!audioContext || audioContext.state === "closed") {
            audioContext = new window.AudioContext();
            masterGain = audioContext.createGain();
            masterGain.gain.value = FEEDBACK_CONFIG.audio.masterGain;
            masterGain.connect(audioContext.destination);
          }
          // Called from the Start button gesture. Do not wait for this promise
          // before returning to the game loop.
          void audioContext.resume();
        } catch (err) {
          console.warn("[AudioHaptics] Web Audio unavailable:", err);
          audioContext = null;
          masterGain = null;
        }
      }
    },

    onWarningZoneChange(payload) {
      const zone = Number(payload?.zone) || 0;
      if (!running || zone === 0 || zone > 3) {
        stopFeedback();
        return;
      }
      if (zone === activeZone) return;
      stopFeedback();
      activeZone = zone;
      scheduleTone(zone);
      scheduleHaptic(zone);
    },

    onTrialEnd() {
      running = false;
      stopFeedback();
    },

    stop() {
      running = false;
      stopFeedback();
    }
  };
}
