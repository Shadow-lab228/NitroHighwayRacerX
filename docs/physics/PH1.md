# NitroX Vehicle Dynamics Engine (NVDE): Phase PH.1

Integration of the PH.0 rigid-body car into the real endless highway as an
opt-in experimental physics mode. This is the engineering record that lives
with the code; the commissioned final report summarises it.

- Branch `feature/ph-1-highway-integration`, based on PH.0 `d6bb4f4`
  (itself on upstream `main` `9493ddc`).
- Physics engine: Rapier 3D 0.21.0 (vendored compat build, unchanged from PH.0).
- Default game: **Legacy, unchanged**. NVDE only with `?physics=nvde`.

## 1. How to run

```
npm test                       # 173 tests (PH.0 + PH.1 + upstream)
npm run serve                  # http://127.0.0.1:8125
```

| URL | What runs |
| --- | --- |
| `/` | Legacy, exactly as before (no badge, no physics download) |
| `/?physics=legacy` | Legacy with the comparison panel |
| `/?physics=nvde` | NVDE Experimental on the real highway (Aventador) |
| `/?physics=nvde&diag=1` | as above with the diagnostics overlay open |
| `/?physics=nvde&car=nitro-xgt&weather=3&quality=LOW` | comparison settings (honoured only with an explicit `physics=`) |
| `/physics-lab.html` | the PH.0 laboratory, unchanged |

NVDE keys: the game's usual keys plus **R** recover, **F8** or **`** diagnostics.
The panel bottom-left has *Switch to Legacy/NVDE* (keeps car, weather and
quality), *Recover*, *Diagnostics* and *End run*.

## 2. Architecture

```
src/game/physicsMode.js   mode parsing, rulesets, storage keys, switch URLs.
                          Tiny, no imports. The only new module Legacy loads.
src/physics/              (DOM-free, THREE-free, runs in Node tests)
  highway.js              streamed road / kerb / apron / guardrail trimeshes,
                          ramp hulls, barricades, floating origin
  trafficBodies.js        pooled kinematic stand-ins for nearby traffic
  highwaySim.js           the car + highway + traffic; events, pickups,
                          recovery, render pose, timing rings
  (PH.0 modules; additive changes only: handbrake and power scale in the
   drivetrain, vehicle.shiftFrame, physicsWorld.refreshQueries)
src/nvde/                 (browser; loaded with dynamic import() only in NVDE)
  nvdeGame.js             Rapier load, car visuals at real scale, wheel
                          suspension/steer/spin, NVDE camera, NVDE traffic,
                          statistics
  nvdeDiagnostics.js      overlay + downloadable JSON report
  nvdeRules.js            NVDE scoring + saved experimental results
main.js                   PHYSICS_MODE switch; bootNvde() (dynamic imports
                          inside `if (IS_NVDE)`); stepSimulationNvde();
                          presentNvdeFrame(); comparison panel
```

The fixed 60 Hz clock (`src/core/fixedStep.js`) still drives both modes: each
fixed step runs `stepSimulation()` (Legacy, byte-identical to the base) or
`stepSimulationNvde()`. One Rapier step per fixed step; the car is drawn once
per frame from poses interpolated with `simClock.alpha`.

### Authority

The solver owns the car. Nothing in the NVDE path writes the chassis pose
except: race start / restart, the player's *Recover*, automatic recovery
(beyond the guardrail for 0.6 s, or upside down and slower than 3 m/s for 3 s)
and the PH.0 NaN guard. No legacy road banking is applied to the chassis, no
scripted launch velocity, no flight trajectory, no upright assist.

## 3. Frames and the floating origin

The Legacy renderer places road distance *s* and lateral offset *u* at render
position `(X(s) + u, Y(s), -(s - roadDistance))`. NVDE uses the same layout
with its own origin: `physics z = -(s - sOrigin)`. Road geometry, ramps and
traffic are therefore static in physics space and the car moves; after each
step `roadDistance = car s`, so the car still renders at z ≈ 0 and every
existing world asset follows it unchanged.

`sOrigin` is rebased when the car is 256 m from it (`physicsWorld.shiftOrigin`,
then `vehicle.shiftFrame` for the stored render/safe poses). Rapier refreshes
its broad phase only inside `world.step()`, so right after a spawn or a shift
the wheel rays would see stale bounds for one step (measured: one airborne
step per rebase). `physicsWorld.refreshQueries()` runs a 1 µs step to refresh
them (not counted as simulated time; a car at 100 m/s moves 0.1 mm). Physics
coordinates stay within about ±300 m however long the run (test: |z| < 181 m
with a 128 m rebase distance).

## 4. Road collider streaming

Per 48 m segment (8 rows of 6 m), built from the same road function the
renderer uses:

| Collider | Lateral extent | Height above Y(s) | Surface |
| --- | --- | --- | --- |
| asphalt trimesh | ±19.0 m | 0.032 m (roadAsset) | asphalt / wetAsphalt / snowAsphalt by weather |
| kerb trimeshes | 19.0–19.55 m | 0.08 m | curb |
| apron trimeshes | 19.55–40 m | −0.18 m (terrain edge) | grass |
| guardrail cuboids | at ±19.62 m, 1.0 m tall | | concrete |

- Seams: neighbouring segments share their boundary row computed from the
  same *s*, so there is no gap or step. Test: surface error < 3 mm at 175
  sampled points including 1 mm either side of seams.
- Activation: from 72 m behind the car to max(260 m, 3 s × speed) ahead
  (predictive: 275 m at 330 km/h). Typical: 8 segments, 56 highway colliders. Measured max over a 31.7 km drive: 8 segments, 58.
- Creation and disposal: segments outside the window are removed; there is no
  pooling of trimeshes because building one costs ~0.2 ms (measured median,
  max 5 ms for the first build) once every ~0.6 s at 300 km/h, while pooling
  would need Rapier shape replacement with no measurable gain. Pooling is used
  where it pays: traffic bodies (fixed pool of 10).
- The rendered road has no cross-slope (Legacy's `bank` only rolls the car
  model), so the colliders have none either.
- Terrain beyond the kerb is a flat safety apron, not the rendered hills: a car
  that clears the guardrail is reset after 0.6 s. Real terrain collision is PH.5.

## 5. World scale (NVDE mode)

| Quantity | Legacy | NVDE |
| --- | --- | --- |
| World unit | inconsistent (see PH0.md §2) | 1 unit = 1 m |
| Gravity | 26 u/s², ×1.45 falling | 9.81 m/s², from Rapier |
| Speed shown | `speed × 345` | 3.6 × forward velocity |
| World scroll | 252 u/s per speed unit (2.63× the HUD) | exactly the car's travel along the road (Δs per step) |
| Distance | `speed × 0.0042` km per step | ∫ \|v\| dt of the chassis |
| Player car | drawn 1.28× real | drawn at real size (model scaled 1/1.28) |
| Camera | tuned for a 1.28× car | distances and heights ÷ 1.28 |
| Lanes / road | 3.3 m corridors, 38 m road | unchanged: already real metres |
| Ramps | launch 16 × 5.4 × 3 m, mega 34 × 9.6 × 7.8 m | same dimensions, physical wedges |

Unchanged in NVDE and noted for PH.5: traffic models are drawn from their
pre-normalised GLB sizes (a "sedan" is 5.70 m long, about 1.12× a real
Charger); their physical stand-ins match what is drawn. Scenery props were not
re-audited.

## 6. Ramps, hazards and pickups

- `launch` and `mega` ramps are convex hulls with the rendered wedge's
  dimensions, the deck 4 cm above the steel as drawn, placed at the ramp's
  road frame with the same Euler (pitch, yaw, 0) as the mesh. Created when
  within 420 m ahead, removed 40 m behind, rebuilt when the ramp asset
  recycles a ramp into a new lane.
- Roadwork barricades are solid cuboids (4.4 × 1.15 × 0.95 m as drawn).
  Hitting one is a physical impact; NVDE does not end the run.
- Boost pads and N₂O cylinders trigger on the real chassis footprint; boost
  pads give 2.2 s of nitro power (not speed).
- Barrels and smash barriers are a perfectly inelastic momentum exchange with
  a free mass at the centre of mass (400 kg / 300 kg estimates), then they
  disappear as in Legacy.
- Nitro: drivetrain power × (vBoost / vTop)³ = 1.66 for the Aventador (top speed
  is drag-limited, v ∝ P^⅓). Still traction-limited per tyre; force cap
  unchanged. Provisional until the PH.3 engine model.

Measured (tests and Node runs, straight road for the mirror cases): a
one-sided hit on the 3 m launch ramp tilts the car 3.5° at 20 km/h, tips it
onto its roof at 40–120 km/h and barrel-rolls it ~365° at 160 km/h; mirror
runs agree within 1–3° up to the first touchdown. A full-width hit at
100 km/h on the real highway: 1.33 s airborne, constant angular momentum in
flight (variation < 2 %), < 5° roll. At 285 km/h: 2.97 s airborne, 13.7 m
peak height.

## 7. Traffic

Hybrid, as recommended in the commission:

- Player: the only dynamic vehicle.
- Nearby traffic (within 70 m ahead / 30 m behind and 14 m laterally, up to
  10): pooled kinematic cuboids that follow the traffic AI exactly
  (position-based, `setNextKinematic*`), sized to the drawn model.
- Distant traffic: the Legacy AI (lane choice, ramp dodging, weaving,
  recycling) with speeds read as real km/h (Legacy speed × 345) and moved in
  real metres.
- No physics for scenery, foliage or distant traffic.

Not done (PH.5): traffic does not react to being hit (kinematic = infinite
mass), no traffic braking for the player, no traffic-vs-traffic collision.

## 8. Camera

`nvdeGame.updateCamera()` runs once per rendered frame from the interpolated
pose, never writing the chassis:

- Chase views follow heading with frame-rate-independent smoothing (5.5/s on
  the ground, 2.2/s in the air so rotations stay visible), 60 % of the car's
  pitch on the ground, 15 % of its roll (clamped to ±4.6°), and a vertical
  follow (6.5/s) softer than the horizontal (14/s) so landings and squat read
  as mass. Speed and air pull the camera back slightly; FOV widens with speed
  and nitro.
- Cockpit and bonnet views are rigidly attached to the chassis (full physical
  pitch and roll).
- The `C` key cycles the same four views as Legacy.

## 9. Legacy compatibility and what NVDE disables

Kept in both modes: Home Hub, garage, graphics presets, adaptive quality
governor, HDR lighting, weather, streaming environments, vehicle assets, HUD,
minimap, touch controls (they write the same `keys`), pause, audio.

Legacy-only, explicitly:

- **Multiplayer**: buttons disabled with a tooltip; `startRace` refuses
  multiplayer in NVDE. NVDE multiplayer is not implemented.
- **Other cars**: NVDE PH.1 is Aventador-only; selecting another car shows a
  banner and keeps the Aventador (tuned specs for other cars are PH.6).
- **Wreck / game over**: NVDE collisions are physical; runs end with *End run*.
- **Skid marks and combat slam** are not shown in NVDE.
- **Gears / RPM**: the HUD shows D/R and a speed-only arc; no fake gear.

Guard: a test hashes Legacy's `stepSimulation()` and requires it to be
byte-identical to upstream `9493ddc`.

## 10. Competitive rules and leaderboard isolation

- Rulesets: `legacy-v1` (eligible) and `nvde-ph1-experimental` (never
  eligible), `physicsVersion` `nvde-0.2.0-ph1`. `isLeaderboardEligible(mode)`
  in `src/game/physicsMode.js` is the single gate.
- NVDE best score and results use their own localStorage keys
  (`nhrx_nvde_ph1_best`, `nhrx_nvde_ph1_results`, last 20 runs); the Legacy
  `highScore` is never read or written in NVDE.
- NVDE code has no network calls and does not import leaderboard or
  multiplayer modules (tested).
- NVDE runs end through `finishNvdeRun()`, never `finishRace()`.

**LB.1 merge note** (trial merge of `feature/lb-1-leaderboard` 62af7de into
this branch): `main.js` merges automatically; `index.html` and `style.css`
conflict (the same two reframe hunks LB.1 already has against upstream main).
LB.1 calls `leaderboard.onRaceFinished({ eligible: !isMultiplayer &&
sprintGoalKm === 0, ... })` inside `finishRace()`. NVDE runs do not reach
`finishRace()`, but the merge should still make the gate explicit:

```js
eligible: !isMultiplayer && sprintGoalKm === 0 && isLeaderboardEligible(PHYSICS_MODE),
```

and LB.1's submission payload should carry `rulesetId` / `physicsVersion`
once Omkumar's contract accepts them (additive field, backend unchanged here).

### Effect of NVDE on future competitive scoring (for decision, not applied)

- **Distance** is physical: a Legacy "km" is 2.63× an NVDE km at the same HUD
  speed. Distance-based points and the backend's distance plausibility bounds
  must be re-baselined per ruleset.
- **Air time** comes from the solver: ramps give 1.3–3.0 s depending on speed,
  versus Legacy's scripted launches; air bonuses need new caps.
- **Drift** is measured rear slip (> 0.15 rad), not a scripted state; the
  ray-cast tyre model under-produces sustained slides until PH.3, so drift
  points are currently rarer than in Legacy.
- **Handling** is harder (real mass, no lane clamp, roll-overs), so scores
  are not comparable across rulesets and must never share a board.

## 11. Audio telemetry (for phase A.1)

`vehicle.telemetry` (versioned, `TELEMETRY_FIELDS`) exposes real values:
speed, throttle, brake, wheel contact, per-wheel surface, suspension
compression and load, airborne / air time, landing intensity, collision
intensity, angular velocity, slip angle, tyre friction use, and nitro power
scale. `sim.events` adds `takeoff`, `landing`, `collision` (with what was hit),
`pickup`, `recover`. **Unsupported and always null**: engine RPM, gear, engine
load, longitudinal slip ratio. The existing audio engine is fed a speed derived
from the physical velocity.

## 12. Performance (measured; see the final report for full tables)

| Measurement | Environment | Result |
| --- | --- | --- |
| Rapier download | vendored file | 4.34 MB raw, 1.64 MB gzip-9, 1.20 MB brotli-11 |
| NVDE modules | src/physics + src/nvde | 0.028 + 0.009 MB gzip |
| Legacy extra download | `src/game/physicsMode.js` | 1.6 KB gzip; zero physics files |
| Physics step (NVDE logic + Rapier) | Node 22, Xeon 2.1 GHz, 10 min / 31.7 km, 10 traffic bodies | mean 0.058, p50 0.052, p95 0.086, p99 0.14, max 0.89 ms |
| Collider streaming per step | same | mean 0.007 ms, p99 0.16 ms |
| Memory | same, forced GC per minute | JS heap 16.1 → 17.4 MB, WASM 1.38 → 1.44 MB, colliders 63–72 |
| 30 restarts | same | colliders 71–72, bodies 11, heap 17.0–17.2 MB |
| Rapier init | Node | ~85 ms init, ~107 ms total |

Real-device FPS, frame-time percentiles and heap behaviour on the founder's
devices are **unverified**; headless software-rendered Chromium runs the whole
game at ~1.5 FPS and its numbers are not performance evidence.

## 13. Known limitations

1. A wheel ray exactly on a trimesh triangle edge can miss (as PH.0 found for
   heightfields): 26 misses in 4,400 probes, all on exact 6 m vertex rows.
   No ground-contact loss was measured in 4+ km test drives at up to 330 km/h.
   PH.2 shape-cast wheels remove this class of problem.
2. One-sided ramp hits at ordinary speeds roll the car over: the ramps are 3 m
   tall wedges and the car's track is 1.72 m. That is the physics; whether the
   game wants it is a design decision (lower ramp edges, wider ramps, or
   accepting roll-overs).
3. Hard landings from mega ramps at high speed often end on the roof (13.7 m
   drops); PH.2 bump stops and PH.4 landing work will change this.
4. Terrain off the highway, traffic reaction, multiplayer, other cars, skid
   marks and the combat slam are not in NVDE (see §9).
5. Automatic recovery exists to keep the endless run playable; it teleports.

## 14. Founder acceptance procedure (PH.1)

1. `npm test` (173 pass), `npm run serve`.
2. On each device (M5 Max: Chrome and Safari; Acer 4 GB: Chrome with
   `&quality=LOW`; iPhone XR: Safari; Android: Chrome), open
   `/?physics=legacy` and `/?physics=nvde`; use *Switch* to flip between them
   with the same weather.
3. In NVDE: cruise (no keys) to 117 km/h, then hold W to top speed. Brake from
   ~200 km/h. Steer at speed. Drive over a LAUNCH ramp dead centre, then with
   only the left or right wheels, at 40, 80 and 150 km/h. Try a MEGA ramp.
   Hit a guardrail and a barricade. Cycle the cameras with C.
4. Open diagnostics (F8 or the button), drive 10 minutes, then *Download JSON
   report* and keep it with the device name. Acceptance targets: desktop
   60 FPS; older mobile ≥ 30 FPS; physics step ≤ 2 ms; no growing heap; no NaN
   recoveries.
5. Judge: weight, steering, acceleration, suspension, ramps, air rotation,
   landings, spatial realism, camera, performance.

## 15. Preview deployment

The Vercel connector used for this phase was refused permission to create a
project, so no preview was deployed (`nitrox-physics-lab` was not touched).
Static deployment, no build step:

- Repository `Shadow-lab228/NitroHighwayRacerX`, branch
  `feature/ph-1-highway-integration`, the PR's head commit.
- New Vercel project (e.g. `nitrox-ph1-highway`): Framework *Other*, Build
  command *none*, Install command *none*, Output directory `.` (repo root).
- Paths: `/?physics=nvde`, `/?physics=legacy`, `/?physics=nvde&diag=1`,
  `/physics-lab.html`.
