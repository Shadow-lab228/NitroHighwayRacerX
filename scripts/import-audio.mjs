#!/usr/bin/env node
/**
 * PH.2 audio import: build the lightweight browser derivatives of an
 * approved recording from its WAV master, with ffmpeg, and print the
 * manifest entry fields (bytes, SHA-256, duration).
 *
 *   node scripts/import-audio.mjs <master.wav> <assetId> [outDir]
 *
 *   assetId: one of the ids in src/audio/audioManifest.js
 *            (music.nitrox-racing, startup.lamborghini)
 *
 * The master is never copied into the repository or the runtime bundle; keep
 * it in the founder's audio-masters folder. The derivatives are a plain
 * transcode (no filtering, no loudness processing, no trimming):
 *   - AAC-LC in MP4 (.m4a), every browser including Safari
 *   - Opus in Ogg (.opus), smaller, Chrome / Edge / Firefox
 * Only one of the two is downloaded at run time (canPlayType).
 *
 * Requires ffmpeg / ffprobe on PATH (development machine only).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PRESETS = Object.freeze({
  'music.nitrox-racing': { base: 'nitrox_racing', dir: 'assets/audio/music', aacKbps: 160, opusKbps: 128 },
  'startup.lamborghini': { base: 'lamborghini_startup', dir: 'assets/audio/vehicles/aventador', aacKbps: 160, opusKbps: 128 },
});

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function probe(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=sample_rate,channels,bits_per_sample,codec_name', '-of', 'json', file]).toString();
  return JSON.parse(out);
}

export function importAudio(master, assetId, outDir = null) {
  const p = PRESETS[assetId];
  if (!p) throw new Error(`unknown asset id ${assetId}; expected one of ${Object.keys(PRESETS).join(', ')}`);
  if (!fs.existsSync(master)) throw new Error(`master not found: ${master}`);
  const dir = outDir || p.dir;
  fs.mkdirSync(dir, { recursive: true });
  const m4a = path.join(dir, `${p.base}.m4a`);
  const opus = path.join(dir, `${p.base}.opus`);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', master, '-map_metadata', '-1', '-c:a', 'aac', '-b:a', `${p.aacKbps}k`, '-movflags', '+faststart', m4a]);
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', master, '-map_metadata', '-1', '-c:a', 'libopus', '-b:a', `${p.opusKbps}k`, '-vbr', 'on', '-ar', '48000', opus]);
  const info = probe(master);
  const entry = {
    id: assetId,
    master: { file: path.basename(master), bytes: fs.statSync(master).size, sha256: sha256(master), durationSec: +Number(info.format.duration).toFixed(3), stream: info.streams[0] },
    derivatives: [
      { url: `./${m4a.split(path.sep).join('/')}`, type: 'audio/mp4; codecs="mp4a.40.2"', bytes: fs.statSync(m4a).size, sha256: sha256(m4a) },
      { url: `./${opus.split(path.sep).join('/')}`, type: 'audio/ogg; codecs="opus"', bytes: fs.statSync(opus).size, sha256: sha256(opus) },
    ],
  };
  return entry;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [master, id, outDir] = process.argv.slice(2);
  if (!master || !id) {
    console.error('usage: node scripts/import-audio.mjs <master.wav> <assetId> [outDir]');
    process.exit(2);
  }
  console.log(JSON.stringify(importAudio(master, id, outDir), null, 2));
}
