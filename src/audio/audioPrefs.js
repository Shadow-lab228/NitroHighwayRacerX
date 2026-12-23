/**
 * Persistent audio preferences (PH.2 soundtrack / engine start, A.1 mixer
 * volumes and engine-sound source). Stored in this browser only; invalid
 * stored data falls back to defaults. The key is unchanged from PH.2, so
 * existing soundtrack settings carry over; new fields get defaults.
 */
export const AUDIO_PREFS_KEY = 'nhrx_audio_prefs_v1';
export const ENGINE_AUDIO_SOURCES = Object.freeze(['recorded', 'legacy']);
export const AUDIO_PREF_DEFAULTS = Object.freeze({
  musicEnabled: true,
  musicVolume: 0.6,
  startupEnabled: true,
  masterVolume: 0.9,
  engineVolume: 0.9,
  effectsVolume: 0.8, // environment: road, wind, rain, traffic, scenery
  collisionVolume: 0.9,
  engineAudio: 'recorded', // falls back to legacy when the recorded bank is unavailable
});
const VOLUME_KEYS = ['musicVolume', 'masterVolume', 'engineVolume', 'effectsVolume', 'collisionVolume'];

export function readAudioPrefs(storage = globalThis.localStorage) {
  let raw = null;
  try {
    raw = JSON.parse(storage?.getItem(AUDIO_PREFS_KEY) || 'null');
  } catch {
    raw = null;
  }
  const p = { ...AUDIO_PREF_DEFAULTS };
  if (raw && typeof raw === 'object') {
    if (typeof raw.musicEnabled === 'boolean') p.musicEnabled = raw.musicEnabled;
    for (const k of VOLUME_KEYS) if (Number.isFinite(raw[k])) p[k] = Math.max(0, Math.min(1, raw[k]));
    if (typeof raw.startupEnabled === 'boolean') p.startupEnabled = raw.startupEnabled;
    if (ENGINE_AUDIO_SOURCES.includes(raw.engineAudio)) p.engineAudio = raw.engineAudio;
  }
  return p;
}

export function writeAudioPrefs(prefs, storage = globalThis.localStorage) {
  const p = { ...readAudioPrefs(storage), ...prefs };
  try {
    storage?.setItem(AUDIO_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* storage unavailable: preferences last for this session only */
  }
  return p;
}
