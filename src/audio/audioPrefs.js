/**
 * PH.2 persistent audio preferences (soundtrack and engine-start sound).
 * Stored in this browser only; invalid stored data falls back to defaults.
 */
export const AUDIO_PREFS_KEY = 'nhrx_audio_prefs_v1';
export const AUDIO_PREF_DEFAULTS = Object.freeze({ musicEnabled: true, musicVolume: 0.6, startupEnabled: true });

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
    if (Number.isFinite(raw.musicVolume)) p.musicVolume = Math.max(0, Math.min(1, raw.musicVolume));
    if (typeof raw.startupEnabled === 'boolean') p.startupEnabled = raw.startupEnabled;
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
