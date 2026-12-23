#!/usr/bin/env node
/**
 * A.1 engine-bank preparation: turn chosen sections of CC0 engine recordings
 * into seamless browser loops and print the manifest entries.
 *
 *   node scripts/prepare-engine-bank.mjs <bank-config.json> <masters-folder> [outDir]
 *
 * bank-config.json (one entry per layer):
 *   { "layers": [ { "assetId": "engine.mutedio.039", "file": "039.wav",
 *       "startSec": 2.0, "lengthSec": 3.0, "role": "on", "nominalRpm": 2600,
 *       "gainDb": 0 }, … ] }
 *
 * Processing (only what the A.1 commission permits):
 *   trim          the chosen [startSec, startSec + lengthSec + crossfade]
 *   resample      48 kHz (Opus' native rate), channels kept
 *   gain          peak-normalised to −3 dBFS, then the layer's gainDb
 *   loop          the tail is equal-power crossfaded into the head over
 *                 `crossfadeSec` (default 0.15 s), so the loop restarts
 *                 without a click; nothing else touches the waveform
 *   encode        Opus 112 kb/s (.opus) and AAC-LC 128 kb/s (.m4a, Safari)
 * No filtering, harmonic processing, re-synthesis or pitch stretching.
 *
 * Masters are read from <masters-folder> and never copied into the
 * repository. Requires ffmpeg on PATH.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SR = 48000;

function decode(file, startSec, durSec) {
  const ch = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=channels', '-of', 'csv=p=0', file]).toString().trim()) || 2;
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(startSec), '-t', String(durSec), '-i', file, '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return { data: new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)), channels: ch };
}

/**
 * Seamless loop from interleaved samples: output length = loopFrames; the
 * first `xf` frames are the head crossfaded (equal power) with the tail
 * that follows the loop end, so sample[loopFrames-1] → sample[0] is continuous.
 */
export function makeLoop(data, channels, loopFrames, xf) {
  const total = Math.floor(data.length / channels);
  if (total < loopFrames + xf) throw new Error(`section too short: need ${loopFrames + xf} frames, have ${total}`);
  const out = new Float32Array(loopFrames * channels);
  for (let f = 0; f < loopFrames; f++) {
    for (let c = 0; c < channels; c++) {
      let v = data[f * channels + c];
      if (f < xf) {
        const k = (f + 0.5) / xf;
        const fadeIn = Math.sin((k * Math.PI) / 2);
        const fadeOut = Math.cos((k * Math.PI) / 2);
        v = v * fadeIn + data[(f + loopFrames) * channels + c] * fadeOut;
      }
      out[f * channels + c] = v;
    }
  }
  return out;
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function prepareLayer(layer, mastersDir, outDir, { crossfadeSec = 0.15 } = {}) {
  const src = path.join(mastersDir, layer.file);
  if (!fs.existsSync(src)) throw new Error(`master not found: ${src}`);
  const xf = Math.round(crossfadeSec * SR);
  const loopFrames = Math.round(layer.lengthSec * SR);
  const { data, channels } = decode(src, layer.startSec, layer.lengthSec + crossfadeSec + 0.05);
  const loop = makeLoop(data, channels, loopFrames, xf);
  let peak = 0;
  for (let i = 0; i < loop.length; i++) peak = Math.max(peak, Math.abs(loop[i]));
  const gain = (peak > 0 ? Math.pow(10, -3 / 20) / peak : 1) * Math.pow(10, (layer.gainDb || 0) / 20);
  for (let i = 0; i < loop.length; i++) loop[i] *= gain;
  const tmp = path.join(os.tmpdir(), `${layer.assetId}.f32`);
  fs.writeFileSync(tmp, Buffer.from(loop.buffer));
  const base = layer.assetId.replace(/[^a-z0-9.-]/gi, '_');
  fs.mkdirSync(outDir, { recursive: true });
  const opus = path.join(outDir, `${base}.opus`);
  const m4a = path.join(outDir, `${base}.m4a`);
  const raw = ['-f', 'f32le', '-ar', String(SR), '-ac', String(channels), '-i', tmp];
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...raw, '-map_metadata', '-1', '-c:a', 'libopus', '-b:a', '112k', '-vbr', 'on', opus]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...raw, '-map_metadata', '-1', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', m4a]);
  fs.rmSync(tmp);
  const rel = (p) => `./${p.split(path.sep).join('/')}`;
  return {
    assetId: layer.assetId,
    sourceFile: layer.file,
    sourceSha256: sha256(src),
    selection: { startSec: layer.startSec, lengthSec: layer.lengthSec, crossfadeSec },
    processing: `trim ${layer.startSec}–${(layer.startSec + layer.lengthSec).toFixed(2)} s, 48 kHz, peak −3 dBFS ${layer.gainDb ? `${layer.gainDb > 0 ? '+' : ''}${layer.gainDb} dB` : ''}, ${crossfadeSec * 1000} ms equal-power loop crossfade`,
    loop: { startSec: 0, endSec: +(loopFrames / SR).toFixed(4) },
    role: layer.role,
    nominalRpm: layer.nominalRpm,
    derivatives: [
      { url: rel(m4a), type: 'audio/mp4; codecs="mp4a.40.2"', bytes: fs.statSync(m4a).size, sha256: sha256(m4a) },
      { url: rel(opus), type: 'audio/ogg; codecs="opus"', bytes: fs.statSync(opus).size, sha256: sha256(opus) },
    ],
  };
}

function main() {
  const [cfgPath, mastersDir, outDir = 'assets/audio/vehicles/aventador/engine'] = process.argv.slice(2);
  if (!cfgPath || !mastersDir) {
    console.error('usage: node scripts/prepare-engine-bank.mjs <bank-config.json> <masters-folder> [outDir]');
    process.exit(2);
  }
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const entries = cfg.layers.map((l) => prepareLayer(l, mastersDir, outDir, cfg));
  console.log(JSON.stringify(entries, null, 2));
  const total = entries.reduce((s, e) => s + Math.min(...e.derivatives.map((d) => d.bytes)), 0);
  console.error(`bank runtime size (smaller format per layer): ${(total / 1024).toFixed(0)} KB`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
