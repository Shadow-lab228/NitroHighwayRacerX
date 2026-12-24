# PH.4 — All five cars on NVDE, and a rev limiter that holds

Branch `feature/ph-4-all-vehicles`, stacked on PH.3
(`feature/ph-3-drivetrain-authentic-audio` @ `1fe0cb8`, which already contains
all of Omkumar's current `main`). Physics version `nvde-0.5.0-ph4`. Legacy is
still the default page and never downloads Rapier; NVDE still needs
`?physics=nvde`.

## What changed

| Area | PH.3 | PH.4 |
| --- | --- | --- |
| Cars on NVDE | Aventador only; picking another car showed "AVENTADOR ONLY" and swapped it back | All five. The lobby car is the car you drive; the banner is gone |
| Rev limiter | NitroX peaked at 9,290 rpm (limit 8,500) in the 10-minute bench, 32 steps more than 200 rpm over | Never above the limit in any of the 15 ten-minute runs (5 cars × 3 profiles) |
| Rear-wheel drive | n/a | Limited-slip differential, stability control, traction control tuned for a driven rear axle |
| Engines | Naturally aspirated | Plus optional turbo lag and a hybrid motor (P1 GTR) |
| Records | `nhrx_nvde_ph3_<profile>_*` | `nhrx_nvde_ph4_<profile>_<car>_*`, version `nvde-0.5.0-ph4`; PH.3 records untouched |

## The rev limiter

Two causes were left in PH.3:

1. **Clutch locked, a wheel spun up.** With the clutch locked the engine is set
   to the gearbox speed, which comes from the driven wheels. When a wheel was
   spun past the limiter speed (wheel spin in low gears, a kerb, an airborne
   wheel) it dragged the engine with it, up to 8,973 rpm.
2. **Clutch slipping, engine free-revving.** NitroX makes ~4,000 N·m with
   nitro on a 0.15 kg·m² crank: about 1,000 rpm per engine sub-step. The
   limiter only looked at the start of each sub-step, so the crank went past it
   before the cut (9,011 rpm).

Fixes (`engine.js`, `powertrain.js`, `wheelSolver.js`):

- The fuel cut acts inside the sub-step: the engine's own torque can carry it
  to the limit but not past.
- With the clutch locked, a driven wheel cannot be spun past the limiter speed
  under drive (the wheel solver stops it there, and the tyre only passes the
  force of the slip it actually reached).
- If the road drives the wheels past the limiter speed anyway (landing, kerb,
  collision), the clutch slips instead of dragging the engine over; the
  slipping clutch then brakes those wheels down. Counted as
  `overspeedUnlocks`.
- The clutch only re-locks at or below the limiter.
- A last guard clamps the engine at the limit and counts it
  (`limiterClamps`); it fired 0 to 1 times per 36,000-step run.

Tests: `test/ph4-vehicles.test.js` (engine-level, clutch-level, and 70 s of the
benchmark drive on the real road with ramps for every car and profile).

## The four new cars

Data in `src/physics/vehicleCatalog.js`; each number is labelled published,
cited, estimate or tuning, as in PH.3. Sources read: Porsche's 992 911 GT3 PDK
technical data (EU, 06/2021); Wikipedia "Ferrari 458"; Old Cars Weekly "1970
LS6 Chevelle"; carsales.com.au "McLaren P1 GTR full details".

| Car (game id) | Layout | Engine | Gearbox | Mass | Character |
| --- | --- | --- | --- | --- | --- |
| Porsche 911 GT3 992 (`apex-rs`) | Rear engine, RWD | 4.0 flat-six, 375 kW at 8,400, 470 N·m, 9,000 limit (published) | 7-speed PDK, published ratios and 4.19 final drive | 1,435 kg (published) | Light, sharpest steering, quickest shifts; tail can step out on a lift |
| Chevrolet Chevelle SS 454 LS6 1970 (`viper-gtr`) | Front engine, RWD | 7.4 V8, 450 hp gross / 678 N·m gross (cited), 6,500 ceiling | Authentic: Muncie M22 4-speed + 3.77 axle (cited). Sport/NitroX: Tremec T-56 Magnum 6-speed restomod (tuning) | 1,740 kg (estimate) | Heavy, soft, slow steering, big low-down torque, slow shifts, smoky launches |
| Ferrari 458 Italia (`solaris-v10`) | Mid engine, RWD | 4.5 V8, 570 PS at 9,000, 540 N·m at 6,000 (cited) | 7-speed dual clutch, cited ratios and 5.14 final drive (4.3 in Sport/NitroX, tuning) | 1,485 kg (estimate) | Screams to 9,000, quick rack, E-Diff lets it rotate on the throttle |
| McLaren P1 GTR (`hyperion-450`) | Mid engine, RWD | 3.8 twin-turbo V8 + motor, 1,000 hp combined (cited) | 7-speed dual clutch (estimate, 12C family) | 1,490 kg (cited) | Turbo surge with the motor filling the lag; slicks; 660 kg downforce at 150 mph (cited) |

Profiles work as on the Aventador: **Authentic** is the real car (real top
speed); **Sport** has more power, grip and brakes with assisted steering;
**NitroX** is the arcade tune. Sport and NitroX top and nitro speeds are the
Legacy game's numbers for each car, so the five cars keep the Legacy balance.

### New physics options (absent on the Aventador, so its behaviour is PH.3's)

- **Limited-slip differential** (`drivetrain.lsd`): clutch-type, moves torque
  from the faster wheel to the slower one up to a preload plus a fraction of
  the axle torque.
- **Stability control** (`drivetrain.stability`): cuts engine torque when the
  driven axle's slip angle passes a threshold or the car yaws faster than the
  steering asks for. Without it, a rear-drive car at full throttle spun on a
  straight: a rear tyre at its peak drive force has almost no side grip left.
- **Rear-drive traction control**: aims below the tyre's peak slip and, in a
  corner, keeps part of the grip for side force (`cornerReserve`).
- **Turbo** (`engine.turbo`) and **hybrid motor** (`engine.electric`).
- The gearbox's road-speed reference is capped at the road speed (+15 %), so a
  spinning rear axle can no longer trigger an upshift.
- After a gear change, a slipping clutch can always pull the engine down to the
  new gear's speed (a rear-drive car sat at the limiter in 2nd otherwise).

The Chevelle's Authentic profile has no ABS and no stability control (1970).
Its traction control is a loose player assist (slip target 0.18) that stands
in for the driver's right foot, because keyboard and touch throttle are all or
nothing.

## Vehicle study (`scripts/ph4-vehicle-study.mjs`)

60 Hz, flat straight road, W held through `mapControls`, lane-keeping driver.
Seconds of simulated time. Output: `docs/physics/ph4-bench/vehicle-study.json`.

| Car | Profile | 0–100 | 0–200 | 0–300 | Top after 50 s | Nitro 0–200 | Nitro 0–300 | Nitro top | 100–0 m | Hands-off peak yaw (rad/s) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aventador | authentic | 3.1 | 8.43 | 20.93 | 345 | 6.18 | 12.25 | 415 | 36.9 | 0.02 |
| Aventador | sport | 2.67 | 6.48 | 14.2 | 351 | 5.15 | 9.32 | 416 | 33.1 | 0.04 |
| Aventador | nitrox | 1.78 | 3.42 | 5.88 | 353 | 3.43 | 5.02 | 418 | 22.8 | 0.03 |
| 911 GT3 | authentic | 3.63 | 10.28 | 32.6 | 313 | 7.22 | 14.85 | 317 | 33.3 | 0.02 |
| 911 GT3 | sport | 2.92 | 7.47 | – | 262 | 5.7 | 10.55 | 318 | 29.2 | 0.03 |
| 911 GT3 | nitrox | 1.98 | 4.57 | – | 263 | 3.7 | 6.3 | 319 | 23.4 | 0.04 |
| Chevelle SS 454 | authentic | 6.72 | 20.4 | – | 211 | – | – | (spun) | 51.4 | 0.01 |
| Chevelle SS 454 | sport | 4.58 | 12.32 | – | 290 | 11.13 | 26.52 | 345 | 38.7 | 0.03 |
| Chevelle SS 454 | nitrox | 2.37 | 4.88 | – | 293 | 4.9 | 7.7 | 353 | 29.0 | 0.01 |
| 458 Italia | authentic | 3.9 | 9.78 | 25.28 | 320 | 7.9 | 14.45 | 335 | 34.5 | 0.00 |
| 458 Italia | sport | 3.17 | 7.1 | 15.4 | 321 | 6.2 | 10.3 | 387 | 30.2 | 0.04 |
| 458 Italia | nitrox | 1.85 | 3.5 | 6.08 | 324 | 3.48 | 5.02 | 389 | 23.8 | 0.01 |
| P1 GTR | authentic | 2.82 | 6.32 | 14.25 | 345 | 5.33 | 9.28 | 427 | 27.2 | 0.13 |
| P1 GTR | sport | 2.38 | 5.4 | 11.73 | 375 | 4.53 | 7.85 | 444 | 24.8 | 0.08 |
| P1 GTR | nitrox | 1.52 | 2.92 | 5.0 | 377 | 2.8 | 4.1 | 447 | 21.0 | 0.06 |

Published 0–100 km/h: GT3 3.4 s, 458 3.4 s, P1 (road car) 2.8 s; the 1970
Chevelle road test did 0–60 mph in 5.4 s. NVDE Authentic is within 0.5 s of
each, slower where the real car's launch control and tyre heat are not
modelled. The Aventador's numbers are PH.3's (unchanged).

The Authentic Chevelle with nitro held through a slide spins: it has no
stability control. Lifting off saves it.

## Ten-minute integrated benchmark (`scripts/ph1h-cpu-bench.mjs`, now with a car argument)

36,000 steps each, Node 22, headless (shared cloud VM, not a real device).
Files: `docs/physics/ph4-bench/cpu-10min-<car>-<profile>.json`.

| Car | Profile | Step p50 | p95 | p99 | max | Steps > 2 ms | Max rpm / limit | Steps above limit | Guard clamps | Distance km |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aventador | authentic | 0.107 | 0.279 | 0.642 | 8.3 | 16 | 8,407 / 8,500 | 0 | 0 | 30.2 |
| Aventador | sport | 0.113 | 0.311 | 0.600 | 11.5 | 17 | 8,500 / 8,500 | 0 | 0 | 29.1 |
| Aventador | nitrox | 0.086 | 0.292 | 0.649 | 7.8 | 8 | 8,500 / 8,500 | 0 | 1 | 30.7 |
| 911 GT3 | authentic | 0.106 | 0.285 | 0.614 | 10.5 | 10 | 8,920 / 9,000 | 0 | 0 | 25.1 |
| 911 GT3 | sport | 0.087 | 0.253 | 0.578 | 8.9 | 9 | 8,900 / 9,000 | 0 | 0 | 25.3 |
| 911 GT3 | nitrox | 0.083 | 0.282 | 0.613 | 9.7 | 15 | 9,000 / 9,000 | 0 | 0 | 26.4 |
| Chevelle | authentic | 0.090 | 0.245 | 0.585 | 7.9 | 17 | 6,500 / 6,500 | 0 | 0 | 14.3 |
| Chevelle | sport | 0.101 | 0.227 | 0.489 | 9.1 | 12 | 6,440 / 6,500 | 0 | 0 | 21.8 |
| Chevelle | nitrox | 0.099 | 0.248 | 0.536 | 8.0 | 7 | 6,500 / 6,500 | 0 | 0 | 27.7 |
| 458 Italia | authentic | 0.078 | 0.263 | 0.624 | 8.3 | 14 | 9,000 / 9,000 | 0 | 1 | 25.5 |
| 458 Italia | sport | 0.103 | 0.264 | 0.587 | 7.7 | 13 | 9,000 / 9,000 | 0 | 0 | 30.4 |
| 458 Italia | nitrox | 0.077 | 0.255 | 0.579 | 7.9 | 11 | 9,000 / 9,000 | 0 | 1 | 30.9 |
| P1 GTR | authentic | 0.108 | 0.297 | 0.638 | 9.4 | 18 | 8,395 / 8,500 | 0 | 0 | 29.8 |
| P1 GTR | sport | 0.107 | 0.316 | 0.672 | 11.4 | 11 | 8,500 / 8,500 | 0 | 0 | 32.0 |
| P1 GTR | nitrox | 0.108 | 0.301 | 0.611 | 8.3 | 12 | 8,500 / 8,500 | 0 | 0 | 34.5 |

No NaN in any run; heap stays at 17–18.8 MB with no growth. The rare steps over
2 ms (at most 18 of 36,000) are the same broad-phase spikes PH.3 had; p99 stays
under 0.7 ms.

## Smaller changes

- `recover()` puts the car at most 12.5 m from the centre line (was 15 m), so
  Recover never restarts a car against the barrier. A wide, rear-drive car
  could otherwise be pinned there and recovered back into the same spot.
- The recorded engine bank stays the Aventador's; the other cars keep their
  own Legacy engine sound under NVDE.
- The NVDE panel now reads `PH.4` and names the selected car.

## Desktop sharpness (founder report, 24 Dec)

The car looked sharp on a phone and blurry on a laptop. Cause: the desktop
quality presets capped the renderer at 1.05x (HIGH) or 1.35x (ULTRA) pixel
ratio while laptop screens are 2x (Retina MacBook) or 1.25–1.5x (Windows
scaling), so the browser stretched a lower-resolution picture to the screen;
and the post-processing chain had no MSAA (the composer's targets had 0
samples), with ULTRA's SMAA softening textures. Phones use LOW, which draws
straight to the screen with the canvas's own anti-aliasing, so they looked
fine.

Fix (`src/config/graphics.js`, `src/core/renderer.js`): MEDIUM, HIGH, ULTRA
and EXTREME now follow the screen's pixel ratio (up to 1.5x on MEDIUM, 2x on
the others) and use 4x MSAA on both composer targets instead of SMAA. LOW
(phones and tablets) is unchanged. The quality governor still lowers the
resolution under load, to at most 0.8–0.85 of native. Tests:
`test/desktop-sharpness.test.js`. Not measured on a real laptop here: a slower
laptop may now drop a quality tier sooner.

## Payload (Brotli quality 11)

| Group | Raw | Brotli |
| --- | --- | --- |
| `src/physics` (24 files) | 260.8 KB | 74.9 KB |
| of which `vehicleCatalog.js` | 33.1 KB | 6.7 KB |
| Rapier (vendored, unchanged) | 4.25 MB | 1.17 MB |
| **Physics total** | ~4.5 MB | **~1.25 MB** (limit 2 MB) |

## Known limitations

- Not test-driven by the founder yet, and no browser or real-device run in this
  phase (no browser in this environment). The physics is covered in Node.
- Gear ratios for the P1 GTR, and several suspension, tyre and aero values for
  all four cars, are estimates (labelled in the catalogue).
- The benchmark's scripted driver was tuned on the Aventador, so distances in
  the table are not a handling ranking (the Chevelle Authentic is simply slow).
- NVDE multiplayer, the one-sided ramp roll-over, the Muted.io engine pack and
  the Lamborghini start-up licence are unchanged from PH.3.
