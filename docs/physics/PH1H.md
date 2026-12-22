# NitroX Vehicle Dynamics Engine (NVDE): Phase PH.1H

Highway integration acceptance and performance verification for the PH.1
NVDE mode. This is the engineering record that lives with the code; the
commissioned final report summarises it.

- Branch `feature/ph-1h-highway-acceptance`, based on the verified PH.1 head
  `23f78a23dc560c51e55e9fc01d6ecbc5fbf716ae` (PR #3), which sits on PH.0
  `d6bb4f4` and upstream `main` `9493ddc`.
- Legacy is still the default and unchanged in play; NVDE stays opt-in with
  `?physics=nvde` and leaderboard-ineligible.
- Evidence files: `docs/physics/ph1h-evidence/`.

## 1. How to run

```
npm test                                   # 195 tests (173 from PH.1 + 22 PH.1H)
npm run serve                              # http://127.0.0.1:8125
node scripts/ph1h-ramp-study.mjs           # ramp scenarios → ph1h-evidence/ramp-study.json
node scripts/ph1h-handling-study.mjs       # acceleration, braking, steering → handling-study.json
node --expose-gc scripts/ph1h-cpu-bench.mjs 10 out.json   # 10 min NVDE CPU benchmark
```

| URL | What runs |
| --- | --- |
| `/` | Legacy, exactly as before (no physics download) |
| `/?physics=legacy` · `/?physics=nvde` | the two modes with the comparison panel |
| `/?physics=nvde&diag=1` | NVDE with the diagnostics overlay open (F8 toggles it) |
| `/?physics=nvde&benchmark=1` · `/?physics=legacy&benchmark=1` | reproducible benchmark (§7) |
| `/?physics=nvde&scenario=ramp-left&speed=60` | reproducible test scenario (§5), Y repeats it |
| `/?physics=nvde&steerAssist=1.0` | NVDE with the optional digital-steering assist (§4) |
| `/?accept=1` (any mode) | opens the founder acceptance checklist (§11) |
| `/physics-lab.html` | the PH.0 laboratory, unchanged |

## 2. Verification of the PH.1 baseline

| PH.1 claim | Reproduced here | Note |
| --- | --- | --- |
| head 23f78a2, 173 tests pass | yes: 173/173 on the head | |
| step mean 0.058, p95 0.086, p99 0.14, max 0.89 ms | mean 0.066, p50 0.050, p95 0.094, p99 0.187, max 4.26 ms | same script, same machine class; **these percentiles cover only the last 60 s** (the simulation keeps a 3,600-step ring), not the whole 10 min / 31.7 km as PH.1's wording suggested. PH.1H's CPU benchmark records every step (§8). |
| 1.68 MB compressed physics download | Rapier 1.644 MB gzip-9 + NVDE modules ≈ 1.68 MB | brotli-11: 1.196 MB |
| ~107 ms Rapier initialisation | 110 ms (import 26 + init 84) | Node |
| 30 restarts, 71–72 colliders, 11 bodies | yes: 71–72 colliders, 11 bodies, heap 17.0–17.2 MB | |
| one-sided ramp: 3.5° at 20 km/h | **not reproduced**: 47–56° | PH.1's run lasted 6 s; at 20 km/h the car had only just reached the ramp. With time to cross it the car climbs to 47–56° of roll and stays on its wheels (§5). |
| one-sided ramp: ~180° at 40–120, ~365° at 160 km/h | yes: 178–202° and 400° | |

## 3. Issues found and corrective changes

| # | Issue (evidence) | Change |
| --- | --- | --- |
| 1 | A browser without WebGL 2, import maps or modules, or a failed module download, left a black page; NVDE load failures left "PHYSICS LOAD FAILED" on the countdown with no way forward. | `src/boot/bootGuard.js`: a classic script in `<head>` checks capabilities before the module graph loads, catches start-up errors and shows an explanation with *Reload* and *Play with Legacy physics*. A 60 s watchdog shows a dismissible "still loading" notice. NVDE failures (including a browser without WebAssembly) go to the same screen. Evidence: screenshots 01 and 02. |
| 2 | Chase camera heading came from a 'YXZ' Euler decomposition, which flips by 180° when the chassis pitches through ±90° (tumbles); camera roll flipped sign when the car rolled past 90°; after a teleport or recovery the camera glided from the old position. | `src/nvde/cameraMath.js`: heading from the chassis forward axis (held while the nose is vertical), roll from the right axis (continuous, level when upside down), pitch from the forward axis; the camera snaps when its target jumps more than 12 m in a frame, and on Recover. Tests: continuity through a full nose-over and a full barrel roll. |
| 3 | Frames longer than 50 ms are clamped before the fixed-step clock, so below 20 FPS the race runs in slow motion; that time was not reported anywhere (the clock's `droppedSec` only counts the 5-step cap). | Counted as `slowMotionLostSec` in diagnostics and benchmarks, with a warning. Behaviour unchanged (it is a Legacy rule shared by both modes). |
| 4a | NVDE diagnostics recorded the 50 ms-clamped `dt` as the frame time, so the overlay could never show a frame slower than 50 ms (found in the headless screenshot, which read "FPS 20, p95 50.0 ms" although software-rendered frames take far longer). The Legacy HUD FPS counter has the same clamp. | NVDE diagnostics and the benchmark use the real rAF interval. The Legacy HUD counter is unchanged (Legacy UI); use the diagnostics or benchmark figures on slow devices. |
| 4 | Diagnostics lacked average FPS, step median and maximum, dropped-step count, resource loading, capability facts, quality/governor state and derived warnings; the JSON could only be downloaded (blocked in some embedded browsers). | Overlay and report extended (§6); *Copy JSON* added. |
| 5 | No reproducible benchmark or controlled in-game scenarios. | Benchmark mode (§7) and scenarios (§5). |
| 6 | The repository is 113 MB (66 MB of docs/evidence); a whole-repo static deployment would exceed the Vercel Hobby upload limit and upload tooling. | `vercel.json` (no build, correct MIME for `.mjs`/`.wasm`/`.glb`, long cache for `vendor/`) and `.vercelignore` (deploys the 173 files / 43 MB the browser loads). |

Not changed, by design: the physics model, the ramps, the suspension and the
default steering. The studies below show where they stand; the decisions are
the founder's or belong to PH.2–PH.5.

## 4. Vehicle handling (measured, `scripts/ph1h-handling-study.mjs`)

Straight flat road, Aventador, inputs through the game's own key mapping.

| Measurement | NVDE | Published Aventador SVJ / LP 700-4 for reference |
| --- | --- | --- |
| 0–100 km/h | 2.73 s | ~2.8–2.9 s |
| 0–200 km/h | 7.38 s (nitro 5.67 s) | ~8.6–8.8 s |
| speed after 30 s full throttle | 336 km/h (nitro 407 km/h) | top speed 350 km/h |
| braking 100–0, dry | 34.6 m, peak 1.47 g | ~31–33 m |
| braking 200–0, dry | 131 m, 1.54 g | |
| braking 100–0 wet / snow | 47.8 m (1.19 g) / 71.9 m (0.79 g) | |
| braking 200–0 wet / snow | 181 m / 269 m | |
| handbrake + full left at 60 km/h | car rotates 101° (spins round) | |

Steering, digital key held from the right-hand edge (no spin in any case):

| Speed | Key held | PH.1 steering: heading, peak lateral g, sideways move | With `&steerAssist=1.0` |
| --- | --- | --- | --- |
| 60 km/h | 0.1 / 0.25 / 0.5 s | 2.0° 0.93 g 1.7 m / 9.5° 1.11 g 7.7 m / 17.4° 1.09 g 13.4 m | 0.8° 0.63 g 0.7 m / 5.1° 1.19 g 4.3 m / 14.1° 1.19 g 11.1 m |
| 120 km/h | 0.1 / 0.25 / 0.5 s | 1.8° 1.11 g 3.0 m / 5.1° 1.38 g 8.4 m / 9.7° 1.38 g 15.2 m | 0.4° 0.60 g 0.7 m / 3.0° 1.12 g 5.0 m / 7.6° 1.12 g 12.0 m |
| 200 km/h | 0.1 / 0.25 / 0.5 s | 0.7° 1.01 g 2.0 m / 2.9° 1.52 g 8.0 m / 5.8° 1.52 g 15.2 m | 0.4° 0.68 g 1.0 m / 2.1° 1.16 g 5.7 m / 4.8° 1.16 g 12.8 m |
| 290 km/h | 0.1 / 0.25 / 0.5 s | 0.5° 0.97 g 1.9 m / 2.1° 1.62 g 8.3 m / 4.2° 1.62 g 16.0 m | 0.3° 0.78 g 1.4 m / 1.6° 1.23 g 6.4 m / 3.5° 1.23 g 13.5 m |

Assessment:

- Acceleration and braking are in the right range for the car; 0–200 is
  about 1.3 s quicker than the published figure (drivetrain power curve is
  provisional until PH.3). Wet and snow lengthen braking by 38 % and 108 %.
- Keyboard and touch steering is a digital full-lock request. PH.1's
  speed-sensitive lock still allows about 4° of road-wheel angle at
  290 km/h, roughly 15× the angle a 1 g turn needs, so every key press
  saturates the tyres (peak 1.5–1.6 g); a 0.25 s tap moves the car 8 m
  sideways at any speed above 120 km/h. It does not spin on a straight road,
  but it is twitchy for lane changes. Combined hard braking and a steering
  pulse at 290 km/h did spin the car in the scripted benchmark drive.
- Nothing is changed by default. `&steerAssist=<g>` caps the digital lock at
  the angle that would demand that lateral acceleration (tan δ = L·a/v²); at
  1.0 g a 0.25 s tap moves the car 5–6 m and peaks at 1.1–1.2 g. Whether
  NVDE should ship with an assist, and at what value, is a founder decision
  (acceptance item 3). Analogue input (gamepad) is PH.5.
- Low-speed steering, suspension movement, weight transfer and steering
  recovery feel can only be judged by driving: acceptance items 2–6.

## 5. Ramps and airborne behaviour (measured, `scripts/ph1h-ramp-study.mjs`)

Geometry: launch ramp 5.4 m wide, 16 m long, deck 3.04 m high at the edge
(10.8° slope, vertical back face); mega ramp 9.6 × 34 × 7.8 m (12.9°).
Car: track 1.72/1.68 m, centre of mass 0.46 m high (estimate), suspension
travel ±0.15 m. Straight flat test road so only the ramp causes rotation;
car centre 45 m before the ramp centre, holding speed with throttle.

**Static rollover limit: 61.3°**, reached when one side is lifted
**1.47 m** with the other side on the road. A one-sided launch ramp lifts
one side by up to 3.04 m, twice that.

| Scenario | km/h | First wheel | Max roll on ramp | Total roll | Airtime s | Bump-stop steps FL/FR/RL/RR | Chassis–ramp contact steps | Landing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| full width | 20 / 60 / 120 | FL+FR | 0.1° / 0.1° / 0.1° | 2° / 1° / 0° | 0.42 / 1.00 / 1.53 | 0/0/5/5 · 7/6/11/11 · 11/10/8/7 | 2 | 0.39 / 0.35 / 1.88 g |
| left wheels on ramp | 20 | FL | 47° | 58° (upright) | 0 | 0 | 437 | — |
| left wheels on ramp | 40 / 60 / 80 | FL | 131° / 80° / 120° | 184° / 178° / 187° (on its roof) | 0.2–0.25 | 0 (rear 4 at 40, 60) | 15–21 | auto-recovered after 3 s |
| left wheels on ramp | 120 / 160 | FL | 110° / 101° | 202° / 400° | 0.68 / 1.27 | 0 / 6–10 | 21 / 17 | 0.77 / 0.79 g |
| right wheels on ramp | 20 / 60 / 120 | FR | 56° / 77° / 110° | 57° / 179° / 191° | 0 / 0.2 / 0.77 | 0 | 30 / 11 / 13 | — / 0.52 / 0.91 g |
| front-left wheel first, 6° approach | 20 / 60 / 120 | FL | 2.2° / 1.4° / 2.5° | 4° / 7° / 3° | 0.42 / 0.95 / 1.50 | up to 14 | 47 / 8 / 5 | 0.41 / 0.48 / 2.0 g |
| 2° approach across the deck (asymmetric landing) | 20 / 60 / 120 | FR / FR / FL+FR | ≤1.1° | 15° / 6° / 3° | 0.40 / 0.97 / 1.53 | up to 11 | 9 / 2 / 3 | 0.43 / 0.47 / 1.85 g |
| full-width mega ramp | 160 | FL+FR | 0.5° | 11° | 2.43 (peak 12.2 m) | 12–14 | 3 | 0.78 g |
| study wedge 0.5 m, one side | 60 / 120 | FL | 20° / 20° | 20° / 23° | 0 | 5–7 | 20 / 11 | — |
| study wedge 1.0 m, one side | 60 / 120 | FL | 21° / 20° | 43° / 55° | 0 | 6–9 | 45 / 13 | — |
| study wedge 1.5 m, one side | 60 / 120 | FL | 60° / 20° | 66° / 183° | 0 | 0–6 | 26 / 16 | — |
| study wedge 2.0 m, one side | 60 / 120 | FL | 71° / 20° | 182° / 193° | 0.2 / 0.5 | 0 | 18 / 13 | — |

Every run is deterministic (test: identical inputs → identical results) and
mirror runs agree.

Cause of the roll-overs:

1. **Ramp geometry (primary).** A one-sided hit lifts one side of the car
   to the 3 m deck while the other side stays on the road. Beyond 1.47 m
   of lift the centre of mass passes over the lower wheels: geometry alone
   rolls the car over. The sweep confirms the threshold: 0.5 m and 1.0 m
   wedges only tilt the car (20–55°), 1.5 m (just above the limit) rolls it
   at 120 km/h, 2 m rolls it at 60 km/h.
2. **Chassis edge contact (contributing).** With the car straddling the
   ramp's side edge, the body rests on the edge (15–437 contact steps): the
   edge becomes a pivot under the floor and adds roll moment. At 20 km/h it
   holds the car at 47–56° (just below the limit) on the edge.
3. **Roll momentum (contributing at speed).** At 120–160 km/h the car
   leaves the ramp already rolling at 200–370°/s; the air phase completes
   the rotation (400° at 160 km/h, constant angular momentum in flight).
4. **Suspension bottoming: not a factor in one-sided roll-overs** (0 bump
   stop steps on the climbing wheels). It is a factor in **landings**:
   full-width jumps at 60–160 km/h hit the bump stops for 6–14 steps on
   every wheel and land at up to 1.9–2.0 g. That is PH.2 (bump stops,
   progressive springs) and PH.4 (landing dynamics).

Assessment: the simulation is consistent with real physics for these ramp
shapes: a real car driven with one side onto a 3 m wedge would roll over
too. The roll-over is therefore not a solver artefact, and PH.1H adds no
upright assist and no scripted rotation. Whether the game wants it is a
design choice for the founder: lower or chamfered ramp side edges, wider
ramps that cannot be hit with one side, or accepting roll-overs (NVDE
recovers the car automatically after 3 s upside down).

In-game scenarios (`?physics=nvde&scenario=<id>&speed=<km/h>`, Y to repeat;
the car starts 45 m before the next suitable ramp at least 120 m ahead,
aligned with the road plus the scenario's yaw, at the given speed, and
holds speed with throttle; nothing is scripted afterwards):

| id | what | default km/h |
| --- | --- | --- |
| `ramp-full` | full-width launch ramp | 100 |
| `ramp-left` / `ramp-right` | left or right wheels on the launch ramp (±3.0 m) | 60 |
| `ramp-front-wheel` | front-left wheel first, 6° approach from 6 m right | 90 |
| `ramp-asym-landing` | 2° across the deck | 120 |
| `mega-full` | full-width mega ramp | 160 |
| `barricade` | roadwork barricade head on | 80 |
| `guardrail` | steer into the right guardrail | 140 |
| `kerb` | drift onto the kerb and apron | 60 |

The banner afterwards shows total roll and airtime; the diagnostics report
includes the full scenario record (contact sequence, bump-stop steps,
chassis contacts, landing). Verified in the real game in headless Chromium
(evidence 08, 09): `ramp-left` at 60 km/h on the real highway gave total roll
190°, peak roll rate 162°/s, airtime 0.2 s, front-left wheel first, 17
chassis contacts and one automatic recovery, against 178°, 164°/s, 0.2 s,
front-left first and 15 contacts in the Node study on a flat road. The
in-game "AIRBORNE" banner can show while the car tips over the ramp edge
with no wheel touching; the telemetry is right, the banner wording is
Legacy's.

## 6. Diagnostics (NVDE, F8 or `&diag=1`)

Overlay lines: FPS now / rolling 60 s average / whole-run average; frame
time p50, p95, p99, max; physics step p50, p95, p99, max; streaming time;
dropped steps and slow-motion seconds; graphics quality and governor rung;
renderer; page load time, files and MB; physics ready time; speed,
distance, wheels, suspension, attitude, velocities, airtime; colliders,
road segments, bodies, traffic bodies; floating-origin position and rebase
count; heap and WASM memory; Rapier init time; recoveries and invalid-state
recoveries; driver assist; derived warnings (software renderer, dropped
steps, slow motion, step p99 over the 2 ms budget, frame p95 under 30 FPS,
invalid states, governor quality changes).

JSON report (*Download JSON* or *Copy JSON*) adds: browser and graphics
capability facts (user agent, cores, device memory, screen, WebGL renderer
and max texture size, software-renderer flag), boot-guard results, Resource
Timing summary by file type, governor state and quality change log, fixed
clock state, camera snaps, the last scenario record, tuning parameters and
the full NVDE diagnostics. No user name, no identifiers, no saved settings.

Timer precision: browsers coarsen `performance.now()` (about 0.1 ms in
Chromium without cross-origin isolation, 1 ms in Safari). A ~0.1 ms
physics step therefore reads as 0, 0.1 or 1 ms depending on the browser;
the report and overlay show the measured timer resolution so step
percentiles are compared fairly (headless Chromium here: 0.1 ms ticks,
step p50 0.5 ms with SwiftShader competing for the same CPU).

Cost: the overlay text is rebuilt at most 5 times a second; sorting the
3,600-sample rings for percentiles takes well under 1 ms. Frame and step
sampling is a typed-array write.

## 7. Benchmark mode

`/?physics=nvde&benchmark=1` and `/?physics=legacy&benchmark=1`, optional
`&seed=` (default 1337), `&benchDuration=` (10–600 s, default 70),
`&governor=1`, `&quality=`.

- Reproducibility: the boot guard replaces `Math.random` with a seeded
  generator before any module runs (traffic, scenery and race seed follow
  the seed); the ramp layout already uses its own seeded generator.
- Driving profile on simulated time, through the game's keys: normal
  driving (17 %), high speed with nitro (17 %), lane-change slalom at about
  180 km/h (17 %), hard braking (9 %), then steering for the next ramp
  (40 %). Streaming, traffic, floating-origin shifts and asset recycling are
  exercised by the drive itself.
- Measures separately: **rendered frames** (rAF intervals: FPS and
  percentiles, GPU/display dependent), **frame work** (main-thread CPU per
  frame) and **simulation** (CPU time of every fixed step: the whole game
  update for that step, i.e. physics plus gameplay, traffic AI, scenery
  scrolling and HUD, same timer in both modes; the physics-only cost is in
  the NVDE diagnostics and the Node CPU benchmark), plus dropped steps, simulated-per-wall-second ratio,
  slow-motion seconds, quality changes, colliders/bodies (NVDE), heap, and
  per-phase figures.
- Never saves or submits a score: best-score writes are disabled while it
  is active, NVDE results are not recorded, and the run ends through the
  menu, never through the race-finish path. Legacy crashes, which end a
  normal run, are counted and the run continues after a 2.8 s grace
  (benchmark-only code path, solo only).
- Graphics quality is locked unless `&governor=1`; any change is reported.
- A software renderer is detected and the result says that its frame
  numbers do not represent real hardware.
- Output: results panel with *Download JSON*, *Copy JSON*, *Run again*;
  `window.__NHRX_BENCH__` for automation; the JSON is also logged.

Headless check (`ph1h-evidence/benchmark-legacy-headless.json`, screenshot
07): the Legacy benchmark completed the full 10 s profile (600 steps, all
five phases, 2 crashes counted and continued, quality locked at LOW, no
score saved) and flagged the software renderer. Its numbers (0.3 FPS,
Legacy step p50 6.5 ms with SwiftShader on the same 4 CPUs, 381 s of slow
motion) describe this VM, not any real device; they show the tool works.
The NVDE benchmark (`benchmark-nvde-headless.json`) also completed: 601
steps, all five phases, quality locked, timer resolution 0.1 ms, whole-step
p50 6.4 ms against Legacy's 6.5 ms on the same VM (so NVDE's complete game
step costs about the same as Legacy's here), max 61 colliders, 11 bodies,
no crash ends a run.

## 8. CPU and download measurements

NVDE CPU benchmark (`scripts/ph1h-cpu-bench.mjs`, Node 22, Intel Xeon
2.1 GHz shared cloud VM, other jobs running): 10 min simulated, the
benchmark profile repeated, ramps of the game's cycle, 10 traffic
stand-ins with their own speeds, **every step recorded**
(`ph1h-evidence/cpu-bench.json`):

| | value |
| --- | --- |
| steps | 36,000 (26.2 km, top 386 km/h, 66 take-offs) |
| physics step p50 / p95 / p99 | 0.083 / 0.290 / 0.788 ms |
| steps over 2 ms / over 5 ms | 165 (0.46 %) / 35 (0.10 %) |
| max step | 10.2 ms (segment build or GC; segment build max 5.0 ms) |
| per phase p99 | normal 1.2–2.2 ms (start-up builds), nitro 0.86, slalom 0.63, braking 0.46, ramps 0.58 ms |
| colliders / bodies | max 71 highway colliders (85 incl. car and traffic), 11 bodies |
| heap over 10 min | 16.2 → 17.3 MB; 30 restarts 17.1–17.2 MB, 71 colliders |
| invalid states | 0 |

Against the targets: the 1–2 ms physics budget holds for 99.5 % of steps
on this machine; the rare spikes come from building road segments and
garbage collection and stay well inside a 16.67 ms frame. Real-device
numbers are UNVERIFIED (§10).

Downloads: Rapier 4.34 MB raw, 1.64 MB gzip, 1.20 MB brotli (Vercel serves
brotli); NVDE modules about 0.04 MB gzip; PH.1H tooling modules
(benchmark, acceptance, perf stats) load only on request. Legacy downloads
no physics file (startup audit: 0 physics requests on `/`, `?physics=legacy`
and an invalid mode).

## 9. Browser loading and compatibility audit

`scripts/ph1h-startup-audit.mjs` against the exact static file set that
`.vercelignore` deploys (served by a static server), headless Chromium 158:
page load, Home Hub, Garage, car list, physics initialisation (NVDE), race
start, restart, return to the Home Hub, mode switch, invalid URL values;
every response's status and MIME type; console errors and page errors.
Results (`ph1h-evidence/startup-audit.json`):

| Run | Requests | Failed / 4xx-5xx | Wrong MIME | Console errors | Physics files | Lifecycle |
| --- | --- | --- | --- | --- | --- | --- |
| `/` | 116 | 0 | 0 | 0 | 0 | Home Hub |
| `?physics=legacy` | 119 | 0 | 0 | 0 | 0 | Hub, Garage, cars, race, pause, back to Hub |
| `?physics=nvde&diag=1` | 139 | 0 | 0 | 0 | 19 | Hub, Garage, physics ready, race, drives, end run, restart, back to Hub, switch link |
| invalid values | 116 | 0 | 0 | 0 | 0 | falls back to Legacy |

Only Chromium's autoplay warnings appear (audio contexts are created
suspended and resumed on the first input, as browsers require). Error
screens were captured without WebGL and with Rapier blocked (evidence 01,
02).

Not verifiable here and marked UNVERIFIED: Safari (macOS and iOS), real
GPUs, touch hardware, Android browsers, audio activation on real devices.
The code paths for them were reviewed: three.js `AudioListener` uses
`webkitAudioContext` where needed and audio is unlocked on the first input;
touch buttons write the same key map both modes read; Safari 16.4+ supports
import maps (an iPhone XR runs iOS 17/18), WebGL 2 and WebAssembly; the boot
guard explains any missing capability.

## 10. Founder hardware acceptance procedure

For each device: open the preview with `?physics=nvde&diag=1`, play two
minutes, then *Download/Copy JSON*; repeat with `?physics=legacy`. Then run
`?physics=nvde&benchmark=1` and `?physics=legacy&benchmark=1` once each and
keep both JSON results. Record: browser, quality, resolution, average FPS,
frame p95, physics step p95, load time (all in the JSON), plus control
response, heat and stability by hand.

| Device | Browser | Quality | Status |
| --- | --- | --- | --- |
| M5 Max MacBook Pro, 36 GB | Safari and Chrome | ULTRA / HIGH | UNVERIFIED |
| Acer Aspire, 4 GB | Chrome or Edge | LOW (`&quality=LOW`) | UNVERIFIED |
| iPhone XR | Safari | LOW / MEDIUM | UNVERIFIED |
| Android device | Chrome | LOW / MEDIUM | UNVERIFIED |

Targets: desktop stable 60 FPS (frame p95 ≤ 16.7 ms), mobile ≥ 30 FPS
(p95 ≤ 33 ms), physics step p95 ≤ 2 ms, slow-motion seconds 0.

## 11. Acceptance checklist

Panel button *Acceptance checklist* (both modes) or `&accept=1`. The 18
criteria of the commission, each *Not tested* until the founder rates it
*Accept*, *Needs work* or *Reject*, with notes, a device field and a
problem log. Stored only in this browser; *Download report* or *Copy
report* exports ratings, notes, browser facts, the latest NVDE diagnostics
and any benchmark result. Nothing is ever marked accepted automatically.

## 12. Audio integration (A.1 and PH.3)

Current integration points in `main.js` (NVDE): `sound.update({ speed,
maxSpeed, nitro, braking, steering, onGrass, isRain, airborne,
driftIntensity })` once per step with a speed derived from the physical
velocity; one-shot events from `sim.events`: take-off → `playRampLaunch`,
landing → `playLandingThud(intensity)`, heavy collision → `playCrash`.
The lobby uses `src/game/lobbyAudio.js`. The audio library is not loaded at
start-up beyond the existing three engine loops and effects.

Telemetry contract for authentic recorded audio: `src/physics/audioTelemetry.js`
(`nvde-audio-1`, tested):

| Field | Now | From |
| --- | --- | --- |
| engine RPM, gear, engine load, engine braking | **null** (never estimated) | PH.3 engine and transmission |
| throttle, brake, speed | real | PH.1 |
| wheel slip | slip angle (real); slip ratio null | PH.1 / PH.3 |
| tyre friction use (squeal) | real | PH.1 |
| surface under the wheels | real (asphalt / wet / snow / kerb / grass / ramp) | PH.1 |
| nitro state and power | real | PH.1 |
| airborne, airtime, landing intensity | real | PH.1 |
| collision intensity and what was hit | real | PH.1 |

A.1 should crossfade recorded layers on RPM and load once PH.3 provides
them, lazy-load the sample set when a race starts (not at boot), and keep
the A.1 prototype's sample choices (039 / 033 / 029, 016 as an alternative
low layer) provisional until the vehicle identities and the CC0 licence are
confirmed. No samples are integrated in PH.1H.

## 13. Branch reconciliation

| Branch | Head | Relative to upstream `main` 9493ddc |
| --- | --- | --- |
| upstream `main` | 9493ddc | — |
| fork `main` | bc08221 | 54 behind, 0 ahead |
| LB.1 `feature/lb-1-leaderboard` (fork) | 62af7de | 53 behind, 3 ahead (base 46d7a01) |
| PH.0 | d6bb4f4 | 2 ahead |
| PH.1 | 23f78a2 | 7 ahead |
| PH.1H | this branch | PH.1 + PH.1H |
| upstream `feature/4k-overhaul` | 1e88deb | 21 ahead (CDN 4K pack, service worker, PBR) |

Trial merges into PH.1H (not committed):

- LB.1 → conflicts in `index.html` and `style.css` (the same two reframe
  hunks LB.1 already has against upstream `main`); `main.js` merges. LB.1's
  `finishRace()` submission must add `isLeaderboardEligible(PHYSICS_MODE)`
  to its eligibility (see PH1.md §10) and should also exclude
  `BENCHMARK_REQUESTED`; NVDE and benchmark runs never reach
  `finishRace()` today.
- `feature/4k-overhaul` → conflicts in `main.js` (2 small hunks in
  `animate()`, both PH.1H lines next to 4K changes) and `package.json`.
  4K changes `rampAsset.js` (props), not the ramp wedge dimensions the NVDE
  colliders use; after merging, rerun `ramp hull geometry matches the
  rendered wedge` and the startup audit (4K adds a service worker and CDN
  loading that the audit should cover).

Suggested merge order (Omkumar's decision): bring fork `main` up to
upstream `main`; merge 4K into upstream when ready; rebase LB.1 onto it
with the explicit ruleset gate; then PH.0 → PH.1 → PH.1H as one
experimental-physics series, resolving the two `animate()` hunks. Tests to
update on convergence: the Legacy `stepSimulation` hash in
`test/ph1-modes.test.js` (if 4K or LB.1 touch it), the dynamic-import list
in `test/physics-isolation.test.js`, and the LB.1 eligibility test.

## 14. Known limitations

1. Real-device performance, Safari, iOS, Android and touch: UNVERIFIED.
2. Headless evidence uses SwiftShader: a frame takes seconds; screenshots
   show correctness, not speed.
3. Traffic is kinematic (infinite mass): it is not pushed by the player and
   a traffic car can shove the player. Two-way dynamic traffic is PH.5.
4. Only the Aventador has NVDE physics (PH.6).
5. Bump stops and landing loads (PH.2, PH.4); engine, gears and tyre slip
   ratio (PH.3); terrain beyond the apron (PH.5).
6. Below 20 FPS the whole game runs in slow motion (shared frame clamp);
   now reported, not changed.
7. Digital steering saturates the tyres at speed; optional assist only.
8. No hosted preview: Vercel refused project creation (§15).

## 15. Evidence files (`docs/physics/ph1h-evidence/`)

| File | What it shows |
| --- | --- |
| 01_no_webgl_error_screen.jpg | boot guard with WebGL disabled |
| 02_nvde_load_failure_screen.jpg | NVDE with the Rapier file blocked |
| 03_home_hub_legacy.jpg, 04_legacy_racing_with_mode_panel.jpg | Legacy Home Hub and racing, mode panel with the checklist button |
| 05_nvde_racing_diagnostics.jpg | NVDE racing with the extended overlay (real frame times, timer resolution) |
| 06_acceptance_checklist.jpg | the checklist, 18 items Not tested |
| 07_benchmark_result_legacy.jpg | Legacy benchmark result panel |
| 07_benchmark_result_nvde.jpg | NVDE benchmark result panel |
| 08_scenario_left_wheels_on_ramp.jpg, 09_scenario_result.jpg | `ramp-left` at 60 km/h in the real game |
| startup-audit.json, browser-evidence.json | audit and capture logs |
| benchmark-legacy-headless.json, benchmark-nvde-headless.json | full benchmark results (software renderer) |
| cpu-bench.json, ramp-study.json/.txt, handling-study.json | Node measurements |

All browser evidence is headless Chromium 158 with SwiftShader: frames take
seconds, so screenshots show behaviour and layout, never performance.
Weather changes, all camera modes, traffic collisions and mobile layout
were not captured as screenshots in the time available (a single scenario
takes about 8 minutes to render); they are covered by code review, tests
and the founder checklist.

## 16. Hosted preview

`create_project nitrox-ph1-highway` on the connected Vercel team returned
**403 forbidden: "You don't have permission to create the project."**
(request id `iad1:iad1:iad1:sfo1::8l25h-1797968169656-024240e5dc7a`). Not
retried; nothing purchased or changed.

To deploy (any Vercel account with access to the fork):

1. Vercel → Add New → Project → import `Shadow-lab228/NitroHighwayRacerX`.
2. Project name `nitrox-ph1-highway`; Framework Preset **Other**; Root
   Directory `./`; Build Command empty (override on, blank); Output
   Directory `.`; Install Command empty (override on, blank).
3. Production branch: `feature/ph-1h-highway-acceptance` (or deploy that
   branch as a preview). `vercel.json` and `.vercelignore` in the branch do
   the rest (173 files, 43 MB).
4. Check `/?physics=legacy`, `/?physics=nvde`, `/?physics=nvde&diag=1` and
   `/physics-lab.html`.

CLI alternative: `npx vercel deploy --name nitrox-ph1-highway` from a
checkout of the branch. Leave the existing `nitrox-physics-lab` project and
the production game untouched.
