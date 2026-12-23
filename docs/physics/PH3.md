# PH.3 — Drivetrain, gearbox and recorded engine audio (with A.1)

Branch `feature/ph-3-drivetrain-authentic-audio`, stacked on PH.2
(`feature/ph-2-advanced-vehicle-dynamics` @ `5a5ab91`). Physics version
`nvde-0.4.0-ph3`. Legacy stays the default page and still never downloads
Rapier or recorded audio.

## What changed

| Area | PH.2 | PH.3 |
| --- | --- | --- |
| Drive | Power-limited force on the driven contact patches | Engine → automatic gearbox → clutch → axle torque → wheel angular velocity → slip-ratio tyre force |
| RPM | Derived from speed for the HUD | Engine state (`engine.state.omega`), coupled to the wheels through the clutch |
| Gear | Cosmetic | 7-speed automated single clutch (ISR style) with real torque interruption |
| Wheel spin | None (no wheel inertia) | Per-wheel inertia, implicit spin solve, slip ratio, traction control, ABS |
| AWD | Fixed split | Active split (traction-proportional, 10–50 % front) |
| Engine sound | Procedural oscillators | Recorded-sample bank (infrastructure ready; the Muted.io pack was not received, so the legacy sound still plays) |

`&drivetrain=ph2` runs the PH.2 force drivetrain on the same chassis for A/B
comparison. PH.3 results are stored under `nhrx_nvde_ph3_<profile>_*` with
`physicsVersion: nvde-0.4.0-ph3`; PH.2 records are untouched.

## Modules

- `src/physics/engine.js` — crank inertia, WOT torque curve, throttle-plate lag,
  friction/pumping drag (engine braking), idle P-controller, hard-cut rev
  limiter with 150 rpm hysteresis plus a look-ahead soft cut so the engine does
  not overshoot the limiter in one 60 Hz step.
- `src/physics/transmission.js` — ratios, final drive, shift scheduler
  (throttle-interpolated up/down points, 700 rpm hysteresis, minimum time in
  gear, kickdown, road-speed downshift safety, no shifts while airborne and for
  0.3 s after landing), shift phases `cut → engage`, manual mode
  (`requestShift`, refuses over-revving downshifts).
- `src/physics/powertrain.js` — couples the two to the wheel solver: Coulomb
  clutch with lock/unlock, reflected engine inertia on locked wheels, launch
  control, traction control (torque limit from driven-axle traction plus slip
  feedback), ABS release, active AWD split, over-speed protection (the clutch
  never drags the engine past the limiter; a gearbox input far above the
  limiter unlocks the clutch instead), top-speed governor.
- `src/physics/powertrainSpec.js` — the Aventador data and the three profiles.
- `src/physics/wheelSolver.js` — torque-mode wheels: implicit spin solve
  (14-step bisection on the slip-ratio force curve
  `F = μ·Fz·sin(1.65·atan(14·κ))`), brake friction and lock, slipping-clutch
  speed limit. PH.2 force mode is unchanged.

## Parameter provenance

| Parameter | Value | Source |
| --- | --- | --- |
| Peak torque | 690 Nm @ 5,500 rpm | Published (LP700-4) |
| Peak power | 515 kW (700 PS) @ 8,250 rpm (596 Nm) | Published |
| Redline / limiter | 8,500 rpm | Cited in press road tests |
| Gear ratios | 3.909 / 2.438 / 1.810 / 1.458 / 1.185 / 0.967 / 0.844 | Cited (ISR gearbox) |
| Final drive | 2.867 | Cited |
| Rest of the torque curve | 1,000–8,500 rpm points | **Estimate** shaped through the published points |
| Idle 950 rpm, crank inertia 0.18 kg·m², drag, throttle lag | | **Estimate** |
| Reverse 2.9, driveline efficiency 0.88 | | **Estimate** |
| Shift points, shift times (cut 50 ms, engage 100 ms), clutch 1,400 Nm | | **Estimate** (ISR is known for ~50 ms shifts) |
| Wheel inertia F 0.85 / R 1.1 kg·m² | | **Estimate** |

## Profiles

| Profile | Torque × | Shift cut / engage | Up-shift (full throttle) | Clutch × | Launch | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| authentic | 1.0 | 50 / 100 ms | 8,150 rpm | 1.0 | 4,800 rpm | Published engine and gearing |
| sport | 1.36 (arcade) | 40 / 70 ms | 8,200 rpm | 1.6 | 4,800 rpm | Tuned |
| nitrox (default) | 3.5 (arcade) | 30 / 50 ms | 8,250 rpm | 3.6 | 6,000 rpm | Tuned; engine inertia 0.15, faster throttle |

Arcade tuning is the torque multiplier, faster shifts and the clutch and
launch settings. Displayed speed is the body's real speed; nothing is scaled.

## Acceleration (`scripts/ph3-accel-study.mjs`, 60 Hz, flat road, W held)

Seconds of simulated time. Output: `docs/physics/ph3-bench/accel-study.json`.

| Profile | Drivetrain | 0–50 | 0–100 | 0–160 | 0–200 | 0–250 | 0–300 | 80–120 | 100–200 | Throttle latency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| nitrox | PH.3 | 0.93 | 1.77 | 2.77 | 3.45 | 4.53 | **5.92** | 0.82 | 1.67 | 0.02 |
| nitrox | PH.2 A/B | 0.87 | 1.73 | 2.77 | 3.57 | 4.68 | 6.23 | 0.70 | 1.85 | 0.02 |
| nitrox + nitro | PH.3 | 0.92 | 1.77 | 2.77 | 3.42 | 4.20 | 4.98 | | | |
| nitrox + nitro | PH.2 A/B | 0.87 | 1.73 | 2.77 | 3.45 | 4.33 | 5.28 | | | |
| sport | PH.3 | 1.40 | 2.73 | 4.77 | 6.55 | 9.65 | 14.35 | 1.20 | 3.90 | 0.05 |
| sport | PH.2 A/B | 1.17 | 2.33 | 4.03 | 5.67 | 8.53 | 12.85 | 0.98 | 3.37 | 0.02 |
| authentic | PH.3 | 1.60 | 3.10 | 5.88 | 8.43 | 13.10 | 20.95 | 1.62 | 5.42 | 0.07 |
| authentic | PH.2 A/B | 1.40 | 2.82 | 5.28 | 7.80 | 12.45 | 20.70 | 1.27 | 5.00 | 0.02 |

NitroX stays within 0.04 s of PH.2 to 100 km/h and is faster from 200 km/h up
(0–300 5.92 s vs 6.23 s). Authentic 0–100 in 3.10 s is a little slower than the
published 2.9 s; real launch control and tyre heat are not modelled.

## Ten-minute integrated benchmark (`scripts/ph1h-cpu-bench.mjs`)

36,000 steps each, Node 22, headless (not a real device). Every step timed.

| Profile | Step p50 | p95 | p99 | max | Steps > 2 ms | NaN | Shifts | Max rpm | Steps > limiter + 200 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| nitrox | 0.086 ms | 0.248 ms | 0.618 ms | 16.5 ms | 136 | 0 | 464 | 9,290 | 32 |
| authentic | 0.086 ms | 0.230 ms | 0.512 ms | 9.5 ms | 21 | 0 | 192 | 8,840 | 2 |

The remaining over-limiter steps are wheel-spin spikes in low gears during the
slalom and brief airborne moments at top speed (locked clutch, wheels free).
Heap stays at 16.7–18.4 MB with no growth across ten minutes and 30 restarts.

## Payload (Brotli quality 11)

| Group | Raw | Brotli |
| --- | --- | --- |
| `src/physics` (23 files) | 213.7 KB | 54.4 KB |
| of which new PH.3 modules (4 files) | 49.6 KB | 13.4 KB |
| `src/nvde` | 44.3 KB | 13.4 KB |
| Rapier (vendored) | 4.25 MB | 1.17 MB |
| **Physics total** | 4.40 MB | **1.21 MB** (limit 2 MB) |
| `src/audio` | 42.8 KB | 12.3 KB |
| Audio lab | 23.7 KB | 7.0 KB |

## Known limitations

- The Muted.io pack was not received (its free download goes through a
  checkout), so no engine layer files exist yet and the legacy engine sound
  plays. `scripts/catalogue-engine-pack.mjs` and `scripts/prepare-engine-bank.mjs`
  do the rest once the zip is supplied.
- Tyre temperature, clutch wear and turbo/boost are not modelled.
- Manual shifting is implemented in the gearbox (`requestShift`) but has no
  keys yet.
- Only the Aventador (`nitro-xgt`) has a powertrain definition; the other four
  cars use the same registry shape when their data is added.
- Real-device performance and founder acceptance have not been done.
