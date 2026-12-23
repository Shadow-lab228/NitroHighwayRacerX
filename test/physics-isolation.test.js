// NVDE PH.0: the default game is untouched by the physics prototype.
// These are static checks of the shipped files (the browser run in
// scripts/physics-browser-evidence.mjs additionally records that the game
// page requests no physics files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(rel));
    else if (e.name.endsWith('.js')) out.push(rel);
  }
  return out;
}
const importsOf = (src) => [...src.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] || m[2]);

test('index.html does not load Rapier, NVDE or the physics lab', () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /rapier/i);
  assert.doesNotMatch(html, /src\/physics/);
  assert.doesNotMatch(html, /physics-lab/);
});

const staticImportsOf = (src) => [...src.matchAll(/(?:^|\n)\s*(?:import|export)[^'"()]*?from\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
const dynamicImportsOf = (src) => [...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);

test('no game module statically imports NVDE, the lab or Rapier', () => {
  // The A.1 audio lab (audio-lab.html) is a separate page like the physics
  // lab; it may use the PH.3 powertrain for its lab drive model.
  const nvdeDirs = [path.join('src', 'physics'), path.join('src', 'physics-lab'), path.join('src', 'nvde'), path.join('src', 'audio-lab')];
  const gameFiles = ['main.js', ...jsFiles('src').filter((f) => !nvdeDirs.some((d) => f.startsWith(d)))];
  assert.ok(gameFiles.length > 20);
  for (const f of gameFiles) {
    for (const spec of staticImportsOf(read(f))) {
      assert.doesNotMatch(spec, /physics\/|physics-lab|rapier|\/nvde\//i, `${f} statically imports ${spec}`);
    }
  }
});

test('PH.1: main.js reaches NVDE only through dynamic imports inside the nvde-mode boot', () => {
  const src = read('main.js');
  const all = dynamicImportsOf(src);
  // PH.1H development tools (benchmark, acceptance checklist, shared perf
  // stats) are also dynamic imports, loaded only on request; they are
  // physics-free (checked below). Everything else dynamic is NVDE.
  const devTools = new Set(['./src/game/acceptance.js', './src/game/benchmark.js', './src/game/perfStats.js']);
  const dyn = [...new Set(all.filter((x) => !devTools.has(x)))];
  assert.deepEqual(dyn.sort(), ['./src/nvde/nvdeDiagnostics.js', './src/nvde/nvdeGame.js', './src/nvde/nvdeRules.js', './src/nvde/nvdeScenarios.js'].sort());
  for (const spec of all.filter((x) => devTools.has(x))) {
    const mod = read(spec.replace('./', ''));
    for (const imp of [...staticImportsOf(mod), ...dynamicImportsOf(mod)]) {
      assert.doesNotMatch(imp, /physics\/|rapier|\/nvde\//i, `${spec} must not import ${imp}`);
    }
  }
  // The dynamic imports live in bootNvde(), which is only called under `if (IS_NVDE)`.
  const bootStart = src.indexOf('function bootNvde()');
  const bootEnd = src.indexOf('\n}\n', bootStart);
  for (const spec of dyn) {
    const at = src.indexOf(`import('${spec}')`);
    assert.ok(at > bootStart && at < bootEnd, `${spec} must be imported inside bootNvde()`);
  }
  const calls = [...src.matchAll(/\bbootNvde\(\)/g)].map((m) => m.index).filter((i) => i !== bootStart + 'function '.length);
  assert.equal(calls.length, 1, 'bootNvde() is called exactly once');
  const guard = src.lastIndexOf('if (IS_NVDE) {', calls[0]);
  assert.ok(guard > 0 && calls[0] - guard < 600, 'bootNvde() is only called inside the IS_NVDE block');
});

test('PH.1: the mode module the default game imports is physics-free', () => {
  const src = read(path.join('src', 'game', 'physicsMode.js'));
  assert.equal(staticImportsOf(src).length, 0);
  assert.equal(dynamicImportsOf(src).length, 0);
});

test('NVDE and the lab never touch the leaderboard, multiplayer or saved progression', () => {
  const files = [...jsFiles(path.join('src', 'physics')), ...jsFiles(path.join('src', 'physics-lab')), ...jsFiles(path.join('src', 'nvde'))];
  assert.ok(files.length >= 20);
  for (const f of files) {
    const src = read(f);
    for (const spec of importsOf(src)) {
      assert.doesNotMatch(spec, /multiplayer|leaderboard|standings|firebase|peerjs/i, `${f} imports ${spec}`);
    }
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon/, `${f} must not talk to a server`);
    // NVDE game layer may save its own experimental results (nvdeRules.js, NVDE-only keys).
    if (!f.startsWith(path.join('src', 'nvde'))) assert.doesNotMatch(src, /localStorage\.setItem/, `${f} must not write saved settings`);
  }
});

test('the lab is a separate, non-indexed entry point and quality changes there are not persisted', () => {
  const html = read('physics-lab.html');
  assert.match(html, /name="robots" content="noindex"/);
  assert.match(html, /src="\.\/src\/physics-lab\/lab\.js"/);
  assert.match(read(path.join('src', 'physics-lab', 'lab.js')), /persist: false/);
});

test('the vendored Rapier build matches the recorded SHA-256 and licence', () => {
  const file = path.join(root, 'vendor', 'rapier3d-compat@0.21.0', 'rapier.mjs');
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.match(read(path.join('vendor', 'README.md')), new RegExp(`${sha}\\s+rapier3d-compat@0\\.21\\.0/rapier\\.mjs`));
  assert.match(read(path.join('vendor', 'rapier3d-compat@0.21.0', 'LICENSE')), /Apache License/);
});

test('no new runtime npm dependencies were added', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies, undefined);
});
