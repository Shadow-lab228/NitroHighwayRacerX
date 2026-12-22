# NitroX Vehicle Dynamics Engine (NVDE): Phase PH.0

Feasibility and foundation milestone. This document is the engineering record
that lives with the code; the commissioned final report summarises it.

- Physics engine: **Rapier 3D 0.21.0** (`@dimforge/rapier3d-compat`, Apache-2.0), vendored at `vendor/rapier3d-compat@0.21.0/`.
- Prototype entry point: **`physics-lab.html`** (development only, `noindex`, not linked from the game).
- The default game (`index.html`, `main.js`) is unchanged and never loads Rapier.

## 1. Architecture

```
src/physics/                     (engine layer, no DOM, runs in Node and browsers)
  units.js          SI convention + measured audit of the legacy game's units
  rapierLoader.js   lazy, once-only import + init of the vendored Rapier build
  physicsWorld.js   world, 60 Hz fixed-step accumulator with render alpha,
                    contact-force (collision) events, surface tags,
                    floating-origin shift, counts, disposal
  vehicleSpec.js    Aventador spec (published figures + marked estimates),
                    wheel layout, CoM, per-corner spring/damper derivation
  vehicle.js        dynamic rigid-body chassis + 4 ray-cast wheels (Rapier
                    DynamicRayCastVehicleController) + NVDE layers below;
                    pose history for interpolation; telemetry; NaN guard
  steering.js       speed-sensitive lock, rate limit, Ackermann split
  drivetrain.js     power/traction-limited drive, brakes, reverse; future
                    drivetrain features declared as not implemented
  aerodynamics.js   drag, downforce, rolling resistance
  surfaces.js       per-surface grip / rolling multipliers
  telemetry.js      versioned telemetry contract (audio, overlay, tests)
  netState.js       physics version, ruleset id, 20-float state snapshot
  testTrack.js      the proving ground as data (colliders + meshes share it)
  benchmark.js      scripted render-free drive, used by Node and the lab

src/physics-lab/                 (development-only browser app)
  lab.js            reuses the game's render pipeline, PBR textures and the
                    Aventador model; interpolated render sync; cameras;
                    automation hook window.__nvdeLab
  trackMeshes.js    meshes built from testTrack.js data
  debugOverlay.js   timing / counts / motion / per-wheel panel
  debugDraw.js      collider wireframes, wheel rays, contacts, CoM, axes
  labInput.js       keyboard + touch controls
```

Responsibilities that the commission listed and where they live now:

| Concern | PH.0 status |
| --- | --- |
| Physics world management | `physicsWorld.js` (implemented) |
| Chassis | `vehicle.js` + `vehicleSpec.js` (implemented) |
| Wheel contact, suspension | Rapier ray-cast controller configured from physical units in `vehicleSpec.js` (implemented) |
| Tyre dynamics | Rapier friction circle, per-wheel mu × surface grip × load cap in `vehicle.js`/`drivetrain.js` (basic; slip-curve tyre model is PH.3) |
| Steering | `steering.js` (implemented) |
| Drivetrain / transmission | `drivetrain.js` (prototype; engine, gears, clutch, diff are PH.3, declared unsupported) |
| Aerodynamics | `aerodynamics.js` (implemented, estimated coefficients) |
| Surface properties | `surfaces.js` (implemented; collider tagging) |
| Telemetry | `telemetry.js` (implemented, versioned contract) |
| Collision events | `physicsWorld.onCollision` (implemented) |
| Rendering synchronisation | `vehicle.pose` (prev/curr) + `physicsWorld.alpha`, applied in `lab.js` (implemented) |
| World streaming | `physicsWorld.shiftOrigin` (implemented, tested); streamed road colliders are PH.5 |
| Multiplayer | `netState.js` snapshot + strategy below (foundation only) |
| Audio | telemetry contract below (interface only; audio is A.1) |

No empty placeholder modules were created; the later-phase concerns are
interfaces or documented strategy until their phase.

### What is physical, and what is not

Physical (emergent from the solver, never scripted):
chassis position and orientation (6 DOF), pitch/roll/yaw, angular momentum
in the air, each wheel's ray contact and suspension force applied at its own
contact point along the contact normal, chassis collisions, ramp launches,
landings, the bank angle the body settles at.

NVDE code supplies forces, not motion: drive and brake forces (capped by
each wheel's measured load), aerodynamic drag/downforce and rolling
resistance (applied at the centre of mass, so they create no torque),
steering angles. The only code that writes the pose is explicit teleport /
recover (`R`, `T`, zone keys) and the NaN guard.

Driving assists: one, `airControlTorqueNm`, **off by default**.

## 2. Units and world scale

NVDE is SI throughout (metres, kilograms, seconds, newtons, radians /
quaternions, m/s internally, km/h only for display) with g = 9.81 m/s².
The vehicle is simulated at real size: the Aventador is 4.78 m long, 2.70 m
wheelbase, 1,575 kg. The lab draws the game's model at 1/1.28 scale because
the game draws every car 1.28x real.

Audit of the legacy game (verified against the source, and pinned by
`test/physics-units.test.js`):

| Quantity | Legacy value | Meaning |
| --- | --- | --- |
| Gravity | 26.0 units/s², ×1.45 when falling (37.7) | 2.65x real gravity if 1 unit = 1 m |
| HUD speed | km/h = speed × 345 | 1.0 speed = 95.8 m/s on the HUD |
| Road scroll | 4.2 units per 1/60 s step per speed | 1.0 speed = 252 units/s |
| Scroll vs HUD | 252 / 95.8 | **the world moves 2.63x faster than the HUD speed** |
| Odometer | 0.0042 km per step per speed | counts 1 unit as 1 m, so it reads 2.63x the HUD-integrated distance |
| Car size | models drawn 1.28x real length | world units are not car-scale metres either |

So there is no single scale at which the legacy gravity, speed, distance and
car size agree. Simply setting gravity to 9.81 in `main.js` would make every
jump float, because the world scrolls 2.63x faster than the speed shown.
PH.0 therefore does not touch the legacy game; PH.1 must choose one scale
(recommended: real metres for physics and display, with the scroll speed and
odometer derived from the simulated velocity) and re-baseline scoring under a
new ruleset id.

## 3. Known limitations (measured or read from Rapier's source)

1. **Ray-cast wheels.** Each wheel is one ray. Obstacles narrower than the
   gap between rays are missed by the suspension (the chassis collider still
   hits them), and a step edge is seen as an instant height change. PH.2
   should move to shape-cast wheels (Rapier `castShape` with a cylinder or
   sphere) or several rays per wheel across the tread.
2. **Lateral tyre force height.** Rapier's controller applies side impulses
   at about 10 % of the height between contact patch and centre of mass
   (`roll_influence = 0.1`, private, not settable from JS). Cornering body
   roll is therefore understated. Ramp/landing roll is unaffected because
   those come from suspension forces at the contact points.
3. **Tyre model.** Lateral friction is a velocity-zeroing impulse clipped by
   a friction circle (longitudinal capacity is weighted 0.5 in that circle).
   There is no slip-angle curve and no wheel spin state, so longitudinal slip
   ratio is unavailable and drifting is not yet authentic. On the banked
   surface with no steering input the car creeps up the slope ~3 m over 140 m;
   a slip-curve tyre (PH.3) should remove this.
4. **Bump stops.** Beyond max travel the spring force stops growing and the
   chassis collider takes the load (visible as `chassisContact`). Real cars
   have progressive bump rubbers. PH.2. On the one-sided ramps the nose also
   touches the ramp at every speed tested (30-100 km/h) once the front spring
   compresses; the roll starts from the wheel force before that contact, but
   later in those runs part of the torque comes from chassis contact.
5. **Binding quirk.** In rapier3d-compat 0.21.0, `wheelGroundObject(i)`
   returns collider handle 0 when the wheel touches nothing; NVDE reads
   contact from `wheelIsInContact(i)` instead.
6. **Heightfield edge rays.** A perfectly vertical ray that passes exactly
   through a heightfield cell edge can miss (measured: 0 misses in 2,000
   random points, but 28-48 % misses on exact grid lines). Wheel rays are
   almost never exactly on a grid line; PH.5 streamed terrain should still
   offset its grid or use trimeshes.
7. **Collider shape choice.** A convex-hull chassis was tried and rejected:
   mirror-image ramp runs diverged by up to 30°. The compound of cuboids
   used now gives left/right results within about 1°.
8. **Determinism.** Same inputs in the same process give bit-identical
   results (tested). Rapier does not promise this across browsers/CPUs for
   the standard build; a cross-platform deterministic build exists
   (`@dimforge/rapier3d-deterministic-compat`, slower) and is not used.
9. **Allocation.** Per-step reads use Rapier's `target` arguments, but the
   JS bindings still create a few short-lived objects per wheel per step
   (e.g. `wheelGroundObject`). Not measurable as GC pauses in the runs so
   far; worth profiling on low-end phones.
10. **Download.** The compat build inlines the WASM as base64: 1.65 MB gzip /
   1.20 MB brotli. Loading the `.wasm` separately would save ~0.35 MB
   brotli and allow streaming compilation, at the cost of patching the
   bundler-targeted package (PH.1/PH.6 decision).

## 4. Leaderboard and multiplayer compatibility strategy

- `PHYSICS_VERSION = 'nvde-0.1.0-ph0'` and `RULESET_ID = 'nvde-ph0-experimental'`
  (`src/physics/netState.js`). `LEADERBOARD_ELIGIBLE = false`.
- Nothing in `src/physics` or `src/physics-lab` imports the leaderboard,
  multiplayer, standings, Firebase or PeerJS modules, opens network
  connections or writes saved settings (`test/physics-isolation.test.js`).
- When NVDE drives the real game (PH.1+): every submitted run carries
  `physicsVersion` and `rulesetId`; the leaderboard keeps separate boards per
  ruleset and never mixes legacy and NVDE scores. This needs one additive
  field in Omkumar's backend contract (to be proposed to him, not changed here).
- Multiplayer: peers exchange `encodeVehicleState` snapshots (position,
  orientation, velocities, inputs, 80 bytes) at the existing sync rate and
  render remote cars as interpolated kinematic bodies; the local player is the
  only fully simulated vehicle. Lock-step re-simulation is not viable without
  the deterministic build. Peers with a different `PHYSICS_VERSION` must not
  race each other.
- Replays / validation: record inputs + periodic snapshots; server-side
  validation can bound speed, air time and distance per ruleset, but cannot
  re-simulate bit-exactly across platforms.

## 5. Audio telemetry contract (for phase A.1)

`src/physics/telemetry.js` exports `TELEMETRY_FIELDS` (versioned). Supported
now: speed (m/s, km/h), throttle, brake, reversing, drive force, per-wheel
kinematic slip angle, per-wheel friction use (tyre-squeal proxy), per-wheel
surface, per-wheel suspension compression and load, grounded wheels,
airborne, air time, chassis contact, landing intensity (peak wheel load at
touchdown), collision intensity (contact force). **Unsupported and always
`null`:** engine RPM, gear, engine load, nitro, longitudinal slip ratio.

## 6. Founder acceptance procedure

1. `git checkout feature/ph-0-physics-foundation && npm test` (expect all pass).
2. `npm run serve`, open `http://127.0.0.1:8125/` and play the normal game:
   it should look and behave exactly as on `main` (the lab is not linked).
3. Open `http://127.0.0.1:8125/physics-lab.html` on each device:
   M5 Max MacBook Pro (Chrome and Safari), Acer Aspire 4 GB (Chrome),
   iPhone XR (Safari), Android phone (Chrome). Add `?quality=LOW` on the
   Acer and phones.
4. In the lab, for each device:
   - `2`: hold W to ~150 km/h, then brake. Check the squat/dive and the
     overlay's "Physics step ms" and "Frame ms".
   - `4` and `5`: approach the one-sided ramps at 40, 70 and 120 km/h. Expect
     a tilt towards the far side at low speed and a roll-over at ~110 km/h+,
     mirror-imaged between the two ramps. `R` recovers.
   - `3`: full-width ramp at ~110 km/h: about 1.3 s of air with the nose
     slowly dropping, no roll.
   - `6`: watch the four suspension bars move independently.
   - `9`: drive off the platform; check the touchdown line in the overlay.
   - `G`, `J`, `K`, `X`: collider, ray, centre-of-mass and axis views.
5. Record from the overlay: FPS, frame ms p95, physics step ms avg/p95, and
   the Rapier load time. In the browser console run
   `__nvdeLab.benchPhysics()` and keep the JSON.
6. Acceptance targets: desktop 60 FPS with physics ≤ 2 ms/step; low-end
   devices ≥ 30 FPS at LOW; no NaN recoveries; no steady JS heap growth over
   10 minutes of driving.
