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

test('no game module imports NVDE, the lab or Rapier', () => {
  const gameFiles = ['main.js', ...jsFiles('src').filter((f) => !f.startsWith(path.join('src', 'physics')))];
  assert.ok(gameFiles.length > 20);
  for (const f of gameFiles) {
    for (const spec of importsOf(read(f))) {
      assert.doesNotMatch(spec, /physics|rapier/i, `${f} imports ${spec}`);
    }
  }
});

test('NVDE and the lab never touch the leaderboard, multiplayer or saved progression', () => {
  const files = [...jsFiles(path.join('src', 'physics')), ...jsFiles(path.join('src', 'physics-lab'))];
  assert.ok(files.length >= 15);
  for (const f of files) {
    const src = read(f);
    for (const spec of importsOf(src)) {
      assert.doesNotMatch(spec, /multiplayer|leaderboard|standings|firebase|peerjs/i, `${f} imports ${spec}`);
    }
    assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon/, `${f} must not talk to a server`);
    assert.doesNotMatch(src, /localStorage\.setItem/, `${f} must not write saved settings`);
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
