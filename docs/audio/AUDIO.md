# Recorded audio (PH.2)

No procedural engine synth was added. The existing procedural idle and run
loops stay until A.1 (after PH.3) brings recorded dynamic engine audio.

## Manifest (src/audio/audioManifest.js)

| Id | Status | Runtime files | Source master |
| --- | --- | --- | --- |
| `music.nitrox-racing` | integrated | `assets/audio/music/nitrox_racing.opus` 949,462 B; `.m4a` 1,261,724 B | `nitrox_racing.wav`, 60 s, supplied by the founder on 22 Dec 2026 |
| `startup.lamborghini` | pending-licence | none committed (opus 321,493 B and m4a 450,699 B built and held outside the repo) | `Lambo Startup.wav`, 22.2 s, 24-bit 48 kHz, supplied by the founder on 22 Dec 2026 |
| `library.muted-io-performance-cars` | missing | none | not received |

WAV masters are excluded from deployment (`.vercelignore`: `audio-masters`,
`*.wav`) and are not committed.

## Licensing

- **Soundtrack**: generated with Stable Audio 3 Medium according to the
  commission. Stability AI's Community License lets the user own outputs and
  use them commercially while annual revenue is under USD 1M, subject to the
  Acceptable Use Policy. The file carries no metadata, so the model used was
  not independently confirmed.
- **Lamborghini startup**: licence **unresolved**. The file has no metadata and
  no source was given, so it stays out of the runtime bundle.
- **Muted.io Performance Cars**: the publisher's page states CC0, 68 samples,
  96 kHz / 24-bit (checked 22 Dec 2026). The pack itself was not received.

## Runtime behaviour

- Lazy loader with request dedupe and an LRU cache of decoded buffers. Picks
  Opus where `canPlayType` allows, AAC (m4a) otherwise.
- Music starts only after the first user gesture (autoplay rules), loops with a
  4 s crossfade from 54.0 s, and changes level by scene (menu 1.0, race 0.7,
  pause 0.3). It suspends when the tab is hidden.
- Settings → "SOUNDTRACK & ENGINE START": soundtrack on/off, volume (default
  60%), engine start on/off. Stored in `localStorage` key
  `nhrx_audio_prefs_v1`.
- Engine start plays once per run, never overlaps itself, ducks the idle loop
  for 3 s and blends it back over 4 s.

## Importing the engine start once its licence is confirmed

1. Run `node scripts/import-audio.mjs "<path to Lambo Startup.wav>" startup.lamborghini`
   (needs ffmpeg), or copy the held derivatives to
   `assets/audio/vehicles/aventador/lamborghini_startup.opus` and `.m4a`.
2. In `src/audio/audioManifest.js` set `startup.lamborghini.status` to
   `'integrated'` and record the licence.
3. Run `npm test`.
