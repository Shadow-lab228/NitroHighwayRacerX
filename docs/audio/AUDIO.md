# Recorded audio (PH.2, A.1)

No procedural engine synth was added in either phase. A.1 adds a
recorded-sample engine player; until its sample files exist, the legacy
procedural idle and run loops stay as the fallback.

## Manifest (src/audio/audioManifest.js)

| Id | Status | Runtime files | Source master |
| --- | --- | --- | --- |
| `music.nitrox-racing` | integrated | `assets/audio/music/nitrox_racing.opus` 949,462 B; `.m4a` 1,261,724 B | `nitrox_racing.wav`, 60 s, supplied by the founder on 22 Dec 2026 |
| `startup.lamborghini` | pending-licence | none committed (opus 321,493 B and m4a 450,699 B built and held outside the repo) | `Lambo Startup.wav`, 22.2 s, 24-bit 48 kHz, supplied by the founder on 22 Dec 2026 |
| `library.muted-io-performance-cars` | missing | none | not received |
| `engine.mutedio.016` / `039` / `033` / `046` / `029` | missing (`kind: engine-layer`, `vehicleIdentity: unverified`) | none yet | Muted.io Performance Cars recordings 016, 039, 033, 046, 029 (not received) |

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

## A.1 recorded engine

### Architecture

- `src/audio/engineBanks.js` — bank `aventador-mutedio-provisional`: idle 016
  (1,000 rpm), low 039 (2,600), mid 033 (4,600), accel 046 (6,300), high 029
  (7,900). The rpm values are **assigned** for blending, not measured from the
  recordings. The recordings are not claimed to be an Aventador.
- `src/audio/engineBank.js` — pure mixer: equal-power crossfade between the
  two nearest layers of each role (idle / on-load / off-load), playback rate
  clamped to 0.8–1.25, load crossfade between on- and off-load layers, idle
  blend, level by throttle and load. `createEngineAudioSmoother` smooths rpm
  and load and dips the level during a shift's cut phase.
- `src/audio/recordedEngine.js` — Web Audio player: one looping
  `AudioBufferSourceNode` per layer, `setTargetAtTime` for every change,
  shared decoded buffers, nodes released on stop/dispose. It creates no
  oscillators.
- `src/audio/mixer.js` — master → limiter (DynamicsCompressor, −3 dB
  threshold, ratio 20, 2 ms attack) with engine, environment, collision and
  music buses.
- Telemetry `nvde-audio-2` (compatible with `nvde-audio-1`) adds engine rpm,
  idle/redline/limiter rpm, load, torque, power, gear, shift phase and
  progress, clutch engagement and slip, engine braking, rev limiter, traction
  control, ABS and per-wheel speed and slip ratio. Fields are `null` when the
  PH.2 drivetrain is running; nothing is invented.
- While the recorded engine plays, the legacy idle/run loops and engine
  oscillators are silenced (`SoundEngine.setRecordedEngineActive`). The
  recorded engine runs in NVDE only. Settings → Engine Sound switches
  Recorded / Legacy; `&engineAudio=legacy|recorded` overrides it for one page.
- Settings → AUDIO MIX: master, engine, effects and collision volume, stored
  in `nhrx_audio_prefs_v1` alongside the PH.2 soundtrack settings.

### Installing the pack (once the zip is supplied)

1. Keep the zip and its 96 kHz WAVs outside the repository
   (for example `/mnt/project-files/audio-masters/mutedio/`).
2. `node scripts/catalogue-engine-pack.mjs <zip-or-folder> docs/audio/mutedio-catalogue`
   writes a JSON and Markdown catalogue (duration, levels, steadiness,
   estimated pitch and rpm, character) and copies the licence text.
3. Choose a steady section of each layer and write a bank config, then
   `node scripts/prepare-engine-bank.mjs <config.json> <masters-folder> assets/audio/engines/aventador`.
   It trims, resamples to 48 kHz, peak-normalises to −3 dBFS, crossfades the
   loop seam over 0.15 s and encodes Opus 112 kb/s and AAC 128 kb/s, and prints
   the manifest entries. Copy each layer's `loop.endSec` into the bank as
   `loopEndSec`: AAC adds padding frames at the end.
4. Set the five `engine.mutedio.*` entries to `integrated` in
   `src/audio/audioManifest.js` and run `npm test`.
5. Audition in `/audio-lab.html` before shipping.

Expected size: a 2.5 s stereo test loop encoded to 49.9 KB (Opus) and
41.5 KB (AAC), so five 3 s layers come to roughly 0.25 MB per format, and a
browser loads one format only.

### Audio lab (`/audio-lab.html`)

Audition local files (decoded in the browser, never uploaded), build a bank,
drive it with manual sliders (labelled *MANUAL LAB TELEMETRY*) or with the
real PH.3 powertrain on a simple one-dimensional car (labelled *LAB DRIVE
MODEL*, not gameplay), switch to the legacy engine for comparison, play the
soundtrack, set master / engine / music volume, watch the peak meter and the
active layers, and export the bank JSON. It downloads none of the 68 masters.

### Startup sound

`Lambo Startup.wav` is still **not distributed**: its licence is unresolved.
No startup sound plays in PH.3. The import path above is unchanged.
