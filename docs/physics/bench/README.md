# Physics engine comparison benches (PH.0)

Reproducible scripts behind the engine comparison in `../PH0.md`. They are
**not** part of the game or the test suite and need the candidate engines
installed only for the run:

```bash
cd docs/physics/bench
npm init -y >/dev/null
npm i --no-save @dimforge/rapier3d-compat@0.21.0 jolt-physics@1.1.2 cannon-es@0.20.0
echo '{"type":"module"}' > package.json
node rapier-bench.mjs && node jolt-bench.mjs && node cannon-bench.mjs
node stress.mjs rapier && node stress.mjs jolt && node stress.mjs cannon
```

- `*-bench.mjs`: the same small vehicle scene in each engine (each engine's
  own vehicle model: Rapier `DynamicRayCastVehicleController`, Jolt
  `WheeledVehicleController` with cylinder-cast wheels, Cannon-es
  `RaycastVehicle`), 3600 steps at 1/60 s, reporting init time and per-step
  mean/p50/p99/max.
- `stress.mjs <engine>`: 300 dynamic boxes dropped into a pile, 600 steps.

Numbers are Node 22 on the machine named in the report; they rank the
engines' WASM/JS cores, they are not browser or phone numbers.
