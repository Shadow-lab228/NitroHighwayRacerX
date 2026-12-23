#!/usr/bin/env node
/**
 * A.1 engine-recording catalogue: inspect every recording of a sample pack
 * (for the Muted.io Performance Cars pack: its 68 WAVs) before choosing
 * layers, and write a catalogue the founder and the bank definition can use.
 *
 *   node scripts/catalogue-engine-pack.mjs <pack.zip | folder> [out.json]
 *
 * For each audio file (decoded with ffmpeg to mono float at 24 kHz for
 * analysis only; the master is not modified):
 *   format        sample rate, bit depth, channels, duration (ffprobe)
 *   level         peak and RMS (dBFS)
 *   steadiness    spread of the 100 ms RMS level (dB): low = steady, good loop
 *   pitch track   dominant low-frequency periodicity per 250 ms window
 *                 (autocorrelation, 25–900 Hz), its median and trend
 *   character     'steady' / 'rising' (acceleration) / 'falling'
 *                 (deceleration) from the pitch trend; 'transient' when
 *                 short or very unsteady (start-ups, shifts, pops)
 *   rpm estimate  median firing frequency × 60 / (cylinders / 2), shown for
 *                 V8, V10 and V12, because the recorded engine is not known.
 *                 This is an ESTIMATE: exhaust and intake resonances can
 *                 lock the tracker to a harmonic. Listen before trusting it.
 *   licence       any licence / readme text found next to the recordings
 *
 * Requires ffmpeg / ffprobe / unzip on PATH (development machine only).
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SR = 24000;

function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

function probe(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=sample_rate,channels,bits_per_sample,bits_per_raw_sample,codec_name', '-of', 'json', file]).toString());
  const s = j.streams?.[0] || {};
  return { durationSec: Number(j.format?.duration) || 0, sampleRate: Number(s.sample_rate) || null, channels: s.channels || null, bitDepth: Number(s.bits_per_sample || s.bits_per_raw_sample) || null, codec: s.codec_name || null };
}

function decodeMono(file) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 });
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

const db = (x) => (x > 1e-9 ? 20 * Math.log10(x) : -180);

/** Dominant periodicity (Hz) in a window by normalised autocorrelation, 25–900 Hz. */
function pitchOf(x, start, len) {
  // Light low-pass (two-pole) so the firing pulse dominates.
  const y = new Float32Array(len);
  let a = 0;
  let b = 0;
  for (let i = 0; i < len; i++) {
    a += 0.25 * (x[start + i] - a);
    b += 0.25 * (a - b);
    y[i] = b;
  }
  let energy = 0;
  for (let i = 0; i < len; i++) energy += y[i] * y[i];
  if (energy < 1e-8) return null;
  const minLag = Math.floor(SR / 900);
  const maxLag = Math.floor(SR / 25);
  let best = 0;
  let bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < len; i++) s += y[i] * y[i + lag];
    const r = s / energy;
    if (r > best) { best = r; bestLag = lag; }
  }
  return best > 0.3 && bestLag ? { hz: SR / bestLag, clarity: best } : null;
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((p, q) => p - q);
  return s[Math.floor(s.length / 2)];
}

export function analyse(file) {
  const info = probe(file);
  const x = decodeMono(file);
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > peak) peak = v; sum += x[i] * x[i]; }
  const rms = Math.sqrt(sum / Math.max(1, x.length));
  // 100 ms RMS spread.
  const win = Math.floor(SR * 0.1);
  const levels = [];
  for (let i = 0; i + win <= x.length; i += win) {
    let s = 0;
    for (let k = 0; k < win; k++) s += x[i + k] * x[i + k];
    levels.push(db(Math.sqrt(s / win)));
  }
  const loud = levels.filter((l) => l > db(rms) - 20);
  const mean = loud.reduce((p, q) => p + q, 0) / Math.max(1, loud.length);
  const spread = Math.sqrt(loud.reduce((p, q) => p + (q - mean) ** 2, 0) / Math.max(1, loud.length));
  // Pitch track, 250 ms windows.
  const pw = Math.floor(SR * 0.25);
  const track = [];
  for (let i = 0; i + pw <= x.length; i += pw) {
    const p = pitchOf(x, i, pw);
    if (p) track.push({ t: +(i / SR).toFixed(2), hz: +p.hz.toFixed(1), clarity: +p.clarity.toFixed(2) });
  }
  const hz = track.map((p) => p.hz);
  const med = median(hz);
  const third = Math.max(1, Math.floor(hz.length / 3));
  const startHz = median(hz.slice(0, third));
  const endHz = median(hz.slice(-third));
  const trend = startHz && endHz ? endHz / startHz : 1;
  let character = 'steady';
  if (info.durationSec < 1.5 || spread > 6) character = 'transient';
  else if (trend > 1.15) character = 'rising';
  else if (trend < 0.87) character = 'falling';
  const rpmFor = (cyl) => (med ? Math.round((med * 60) / (cyl / 2)) : null);
  return {
    file: path.basename(file),
    bytes: fs.statSync(file).size,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
    ...info,
    peakDbfs: +db(peak).toFixed(1),
    rmsDbfs: +db(rms).toFixed(1),
    levelSpreadDb: +spread.toFixed(1),
    pitch: { medianHz: med, startHz, endHz, trend: +trend.toFixed(2), windows: track.length },
    character,
    rpmEstimate: { V8: rpmFor(8), V10: rpmFor(10), V12: rpmFor(12), note: 'estimate from the dominant periodicity; may be a harmonic' },
  };
}

function main() {
  const input = process.argv[2];
  const out = process.argv[3] || 'docs/audio/engine-pack-catalogue.json';
  if (!input) {
    console.error('usage: node scripts/catalogue-engine-pack.mjs <pack.zip | folder> [out.json]');
    process.exit(2);
  }
  let dir = input;
  if (input.toLowerCase().endsWith('.zip')) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enginepack-'));
    execFileSync('unzip', ['-q', '-o', input, '-d', dir]);
  }
  const all = listFiles(dir);
  const audio = all.filter((f) => /\.(wav|aiff?|flac)$/i.test(f)).sort();
  const textFiles = all.filter((f) => /(licen[cs]e|readme|terms|copying)[^/]*$/i.test(path.basename(f)) || /\.(txt|md)$/i.test(f));
  const licence = textFiles.map((f) => ({ file: path.relative(dir, f), text: fs.readFileSync(f, 'utf8').slice(0, 4000) }));
  const rows = [];
  for (const f of audio) {
    try {
      rows.push({ path: path.relative(dir, f), ...analyse(f) });
      process.stderr.write('.');
    } catch (err) {
      rows.push({ path: path.relative(dir, f), error: String(err.message || err) });
    }
  }
  process.stderr.write('\n');
  const doc = { generated: new Date().toISOString(), source: path.basename(input), files: rows.length, licenceFiles: licence, recordings: rows };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(doc, null, 2));
  // Markdown summary next to it.
  const md = [
    `# Engine pack catalogue (${doc.source})`,
    '',
    `${rows.length} recordings. RPM values are estimates from the dominant periodicity (see the script header). Car identities are not known.`,
    '',
    '| File | Length | Format | Peak | RMS | Spread | Character | Pitch (Hz) | RPM if V12 / V10 / V8 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => (r.error
      ? `| ${r.path} | error: ${r.error} | | | | | | | |`
      : `| ${r.path} | ${r.durationSec.toFixed(1)} s | ${r.sampleRate / 1000} kHz/${r.bitDepth}-bit/${r.channels}ch | ${r.peakDbfs} | ${r.rmsDbfs} | ${r.levelSpreadDb} dB | ${r.character} | ${r.pitch.medianHz ?? '-'} (×${r.pitch.trend}) | ${r.rpmEstimate.V12 ?? '-'} / ${r.rpmEstimate.V10 ?? '-'} / ${r.rpmEstimate.V8 ?? '-'} |`)),
  ].join('\n');
  fs.writeFileSync(out.replace(/\.json$/, '.md'), md + '\n');
  console.log(`catalogued ${rows.length} recordings → ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
