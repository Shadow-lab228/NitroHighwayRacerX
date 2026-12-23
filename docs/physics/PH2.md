# PH.2 — Advanced vehicle dynamics, handling and responsiveness

Branch `feature/ph-2-advanced-vehicle-dynamics`, stacked on PH.1H
(`feature/ph-1h-highway-acceptance` @ `90d2c08`). Physics version
`nvde-0.3.0-ph2`. Legacy stays the default and never downloads Rapier.

## Founder reports and what was found

| Report | Finding |
| --- | --- |
| NVDE accelerates too slowly | PH.1H NVDE needs 18.9 s for 0–300 km/h. Legacy needs 1.33 s because W adds a fixed 225 km/h per second (6.4 g). Legacy also scrolls its scenery 2.63× faster than its HUD speed (PH.0 units audit), so it *feels* faster still. |
| Odd behaviour that Legacy lacks | The two reference images never arrived, so the behaviour in them could not be identified. Measured instead: one-sided ramp hits roll the car (both PH.1H and PH.2); the PH.2 solver on the classic ramp showed a nose strike on the ramp entry kink. Corrected by the smooth lead-in ramp (NVDE default). |
| Engine sounds inadequate | No procedural synth was added. Recorded soundtrack is integrated; the recorded engine start is wired but held until its licence is confirmed. |

## Handling profiles (`?physics=nvde&handling=…`)

All three run the same rigid body, wheel solver and world units. Only the
spec numbers differ. None scales displayed speed or distance, and none moves
the car by script.

| Profile | Power | Drive cap | Grip μ | Downforce clA | CoM height | Spring | ARB F/R (N·m/rad) | Steering default |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| authentic | 515 kW × 0.80 | 16.5 kN | 1.15 | 0.25 | 0.46 m (PH.1) | 2.0 Hz | 32k / 22k | direct |
| sport | 700 kW × 0.85 | 21 kN | 1.30 | 0.45 | 0.44 m | 2.3 Hz | 40k / 28k | assisted 1.15 g |
| nitrox | 1.6 MW × 0.85 | 34 kN | 1.60 (long ×1.25) | 0.90 | 0.42 m | 2.5 Hz | 46k / 32k | assisted 1.45 g |

The authentic power figure is the manufacturer's published 515 kW (700 PS)
for the Aventador LP700-4, as in PH.1; drivetrain efficiency, drive cap, grip,
centre-of-mass height, spring rates and anti-roll stiffness are **estimates**
chosen for plausible behaviour, not manufacturer data. Sport and NitroX are
deliberately above any road car.

Default: nitrox (founder's choice, 22 Dec 2026). `&steering=direct|assisted` overrides the steering mode. Invalid values fall
back to the default and are listed in the panel status line. Best scores and
results are stored per profile (`nhrx_nvde_ph2_<id>_best/_results`), and every
NVDE profile stays leaderboard-ineligible.

## Acceleration (scripts/ph2-handling-study.mjs, 60 Hz, flat road, full throttle)

| Car | 0–50 | 0–100 | 0–160 | 0–200 | 0–300 | 80–120 | 100–200 | 0–300 nitro | 100–0 brake |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Legacy (speed rule replay) | 0.23 s | 0.45 s | 0.72 s | 0.90 s | 1.33 s | 0.18 s | 0.45 s | 1.15 s | 1.7 m |
| PH.1H reference | 1.33 s | 2.68 s | 5.00 s | 7.33 s | 18.9 s | 1.20 s | 4.67 s | 11.08 s | 33.4 m |
| authentic | 1.40 s | 2.82 s | 5.28 s | 7.80 s | 20.7 s | 1.27 s | 5.00 s | 11.87 s | 33.5 m |
| sport | 1.17 s | 2.33 s | 4.03 s | 5.67 s | 12.85 s | 0.97 s | 3.37 s | 8.45 s | 29.6 m |
| nitrox | 0.87 s | 1.73 s | 2.77 s | 3.57 s | 6.23 s | 0.70 s | 1.85 s | 5.28 s | 21.4 m |

Throttle latency (first frame reaching 0.3 g) is 0.02 s for every car.
Recovery to 100 km/h after a brake-to-stop: Legacy 0.45 s, PH.1H 4.7 s,
authentic 5.03 s, sport 3.38 s, nitrox 1.9 s. After a barrel strike at
120 km/h: Legacy 0.17 s, PH.1H 1.23 s, nitrox 0.53 s. NitroX tops out at
355 km/h and 418 km/h on nitro. A drivetrain limiter fades power over the last
1.5 m/s, so no profile overshoots its top speed.

NitroX gets within about 4× of Legacy for 0–100 and 0–300. Matching Legacy
exactly would need about 6.4 g, which no tyre model can pass to the road; the
rest of the gap is the founder's call (see "Founder decisions").

## Wheel contact (src/physics/wheelSolver.js)

PH.1H used Rapier's `DynamicRayCastVehicleController`: one ray per wheel.
PH.2 replaces it with a solver of our own, which keeps the PH.1H controller
behind the same interface (`PH1H_REFERENCE_SPEC`) for A/B runs.

- **Contact**: a Rapier `castShape` sweep of a RoundCylinder (tyre radius and
  width, 6 cm shoulder) down the suspension axis. Falls back to a ray when the
  shape starts inside geometry or hits a wall (normal·up < 0.35).
- **Seam/vertex test** (scripts/ph2-contact-study.mjs): the ray reproduces the
  PH.1H finding, 15 misses in 4,360 probes (PH.1H reported 26 in 4,400), all on
  the 6 m vertex rows. The cylinder sweep has **0 misses** and a 0.9 mm
  worst height error.
- **Live**: 3 km at 290 km/h, contact losses PH.1H 0, authentic 0, nitrox 4
  steps on one front wheel. Those 4 are the wheel passing full droop at a road
  crest (suspension travel, not a geometric miss).
- **Kerb** at 60 km/h, lateral approach: peak roll rate PH.1H 8°/s, authentic
  8.6°/s, nitrox 4.9°/s; per-step load jump PH.1H 3,414 N, authentic 2,949 N.

## Suspension

Per wheel: progressive spring (rate rises 15% across travel), progressive bump
stop over the last 3.5 cm (16 kN peak), digressive compression and rebound
damping (knee at 0.25 m/s), droop limit at 0.31 m, and front/rear anti-roll
bars applied as force couples. Static sag is Newton-solved so the car rests at
its design height. Per-wheel spring, damper, bump and ARB forces, load,
traction, friction use and slip angle are in the diagnostics overlay and the
JSON download.

Landing on the mega ramp at 160 km/h peaks at about 11 g total suspension load
over the touchdown window (PH.1H 10.6 g), with the car upright.

## Steering (src/physics/steering.js)

Two PH.2 modes for keyboard, touch and future analog input: input shaping
(rise and return rates, analog exponent), a speed-dependent lock curve, and in
**assisted** mode a cap of the kinematic angle plus 40% of the slip angle for
the lateral-g limit. The cap lifts when rear slip exceeds 0.12 rad, so drifts
stay possible. No yaw torque or hidden force is added; steering only sets the
front wheel angle.

0.25 s key tap at 290 km/h, sideways move / peak lateral g:
PH.1H 4.0 m / 1.17 g; authentic direct 7.7 m / 1.12 g; authentic assisted
3.8 m / 0.77 g; sport assisted 4.5 m / 0.95 g; nitrox assisted 6.3 m / 1.38 g.
No profile spins. Handbrake plus full lock rotates every PH.2 profile past
120° (PH.1H reference: 14°, it cannot drift).

## Ramps (src/config/rampGeometry.js)

One loft feeds both the mesh and the collider, so visuals equal physics.
Profiles (`&ramps=`): `classic` (PH.1H wedge, convex hull), `smooth` (adds a
lead-in, NVDE default), `chamfer` (bevelled side edges), `flared` (35° side
flares), `wide` (1.6× width). Lead-in profiles use a trimesh with
`FIX_INTERNAL_EDGES`. No scripted rotation.

Full-width jumps: smooth at 120 km/h rolls 0.6° (classic with the PH.2 solver
15°, caused by a nose strike of about 196 kN on the entry kink). One-sided
hits still roll the car on classic, smooth and chamfer. Flared holds a 60 km/h
hit at 8° but tips at 20 km/h (38°) and rolls at 120. Wide turns a lane-3 hit
into a full-width jump, but an edge straddle still tips. Cases near a
threshold are chaotic (left and right can differ). Full study in
`ph2-evidence/ramp-study.txt`.

## Performance

Every-step benchmark, 10 minutes, 36,000 steps (scripts/ph1h-cpu-bench.mjs):

| Car | p50 | p95 | p99 | max | > 2 ms | NaN |
| --- | --- | --- | --- | --- | --- | --- |
| PH.1H (re-run here) | 0.051 ms | 0.149 ms | 0.372 ms | 7.1 ms | 6 | 0 |
| authentic | 0.100 ms | 0.224 ms | 0.494 ms | 6.1 ms | 22 | 0 |
| nitrox | 0.070 ms | 0.272 ms | 0.526 ms | 8.2 ms | 15 | 0 |

Heap 16.4–17.8 MB and colliders 64–85 throughout. Payload: Rapier 1.196 MB
brotli plus NVDE modules 64.5 KB (PH.1H 47.7 KB), total about 1.26 MB.

## Founder decisions

1. Default profile: **nitrox**, chosen by the founder on 22 Dec 2026. `?physics=nvde`
   without `&handling=` now starts NitroX with assisted steering; authentic and
   sport stay selectable.
2. Open: default steering mode (direct or assisted).
3. Open: default ramp profile, and whether one-sided ramp hits should roll the car.
4. Open: whether the remaining acceleration gap to Legacy is acceptable.

## Known limitations

- Reference images were never received.
- Classic ramp with the PH.2 solver tips on full-width jumps.
- One-sided ramp hits still roll on most profiles; threshold cases are chaotic.
- Direct steering keeps yaw after a tap at high speed (sideways move up to 9.9 m).
- No real-device testing; browser evidence is headless Chromium with software GL.
