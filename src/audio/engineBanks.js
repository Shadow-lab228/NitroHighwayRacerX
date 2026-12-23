/**
 * A.1 engine sound banks per vehicle. Only the selected vehicle's bank is
 * ever loaded. A bank is playable only when every layer's asset is
 * 'integrated' in the manifest; otherwise the game keeps its legacy engine
 * sound (and says so in the settings and diagnostics).
 *
 * The Aventador-class bank below is PROVISIONAL: it uses the five recordings
 * the founder auditioned earlier (039 low, 033 mid, 029 high, 016 alternative
 * low, 046 acceleration) with nominal rpm values ASSIGNED for the layout, not
 * measured. When the pack is supplied the catalogue script estimates each
 * recording's engine speed and this file is updated with the measured values
 * (nominalRpmSource 'measured' / 'estimated').
 */
import { AUDIO_ASSETS } from './audioManifest.js';

export const ENGINE_BANKS = Object.freeze({
  'aventador-mutedio-provisional': Object.freeze({
    id: 'aventador-mutedio-provisional',
    label: 'Aventador-class bank (Muted.io CC0 recordings, provisional selection)',
    vehicle: 'nitro-xgt',
    status: 'provisional',
    identityNote: 'Recordings are from the Muted.io Performance Cars pack; the cars recorded are not identified, so this is not claimed to be an Aventador.',
    idleRpm: 950,
    idleBlendRpm: 700,
    minRate: 0.8, // conservative: ±25 % keeps the recordings' character
    maxRate: 1.25,
    crossfadeRpm: 1400,
    offLoadGainDb: -7,
    levelOffDb: -4,
    limiterDipDb: -5,
    masterGainDb: 0,
    layers: Object.freeze([
      Object.freeze({ id: 'idle', assetId: 'engine.mutedio.016', role: 'idle', nominalRpm: 1000, nominalRpmSource: 'assigned', gainDb: 0 }),
      Object.freeze({ id: 'low', assetId: 'engine.mutedio.039', role: 'on', nominalRpm: 2600, nominalRpmSource: 'assigned', gainDb: 0 }),
      Object.freeze({ id: 'mid', assetId: 'engine.mutedio.033', role: 'on', nominalRpm: 4600, nominalRpmSource: 'assigned', gainDb: 0 }),
      Object.freeze({ id: 'accel', assetId: 'engine.mutedio.046', role: 'on', nominalRpm: 6300, nominalRpmSource: 'assigned', gainDb: 0 }),
      Object.freeze({ id: 'high', assetId: 'engine.mutedio.029', role: 'on', nominalRpm: 7900, nominalRpmSource: 'assigned', gainDb: 0 }),
    ]),
  }),
});

export const DEFAULT_ENGINE_BANK = Object.freeze({ 'nitro-xgt': 'aventador-mutedio-provisional' });

/** The bank for a vehicle, with its integration state. */
export function engineBankFor(carId) {
  const id = DEFAULT_ENGINE_BANK[carId];
  const bank = id ? ENGINE_BANKS[id] : null;
  if (!bank) return { bank: null, playable: false, missing: [], reason: 'no recorded bank for this vehicle' };
  const missing = bank.layers.filter((l) => AUDIO_ASSETS[l.assetId]?.status !== 'integrated').map((l) => l.assetId);
  return {
    bank,
    playable: missing.length === 0,
    missing,
    reason: missing.length ? `recorded engine assets not integrated (${missing.length}/${bank.layers.length} missing)` : null,
  };
}
