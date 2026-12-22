#!/usr/bin/env node
/**
 * PH.2 ramp study (Node, render-free, reproducible): the PH.1H scenarios
 * (scripts/ph1h-ramp-study.mjs, unchanged physics placement) run for the
 * PH.1H reference car and the PH.2 profiles, on each PH.2 ramp variant.
 *
 *   node scripts/ph2-ramp-study.mjs [out.json]
 *
 * "left side" = car centre 3.0 m right of the ramp centre, left wheels on
 * the ramp (the PH.1H case). "edge straddle" = car centre 0.3 m outside the
 * ramp's side edge (left wheels ~0.56 m onto the deck), the same contact
 * whatever the ramp width.
 */
import fs from 'node:fs';
import { loadRapier } from '../src/physics/rapierLoader.js';
import { runRampScenario, RAMPS } from './ph1h-ramp-study.mjs';
import { specForHandling, PH1H_REFERENCE_SPEC } from '../src/physics/handlingProfiles.js';
import { rampWidth } from '../src/config/rampGeometry.js';

const CONFIGS = [
  { id: 'ph1h-reference/classic-wedge', spec: PH1H_REFERENCE_SPEC, ramps: null },
  { id: 'authentic/classic', spec: specForHandling('authentic'), ramps: 'classic' },
  { id: 'authentic/smooth', spec: specForHandling('authentic'), ramps: 'smooth' },
  { id: 'authentic/chamfer', spec: specForHandling('authentic'), ramps: 'chamfer' },
  { id: 'authentic/flared', spec: specForHandling('authentic'), ramps: 'flared' },
  { id: 'authentic/wide', spec: specForHandling('authentic'), ramps: 'wide' },
  { id: 'sport/classic', spec: specForHandling('sport'), ramps: 'classic' },
  { id: 'nitrox/classic', spec: specForHandling('nitrox'), ramps: 'classic' },
  { id: 'nitrox/smooth', spec: specForHandling('nitrox'), ramps: 'smooth' },
  { id: 'nitrox/flared', spec: specForHandling('nitrox'), ramps: 'flared' },
];

function scenarios(rampsId) {
  const launch = { ...RAMPS.launch, width: rampWidth(rampsId || 'classic', 'launch', RAMPS.launch.width) };
  const mega = { ...RAMPS.mega, width: rampWidth(rampsId || 'classic', 'mega', RAMPS.mega.width) };
  const edge = launch.width / 2 + 0.3;
  return [
    { name: 'full width 60', ramp: launch, lane: 0, kmh: 60 },
    { name: 'full width 120', ramp: launch, lane: 0, kmh: 120 },
    { name: 'left side 20', ramp: launch, lane: 3.0, kmh: 20 },
    { name: 'left side 60', ramp: launch, lane: 3.0, kmh: 60 },
    { name: 'left side 120', ramp: launch, lane: 3.0, kmh: 120 },
    { name: 'edge straddle 60', ramp: launch, lane: edge, kmh: 60 },
    { name: 'edge straddle 120', ramp: launch, lane: edge, kmh: 120 },
    { name: 'front wheel 6deg 60', ramp: launch, lane: edge + 3.0, yawDeg: 6, kmh: 60 },
    { name: 'mega full width 160', ramp: mega, lane: 0, kmh: 160 },
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outPath = process.argv[2] || 'docs/physics/ph2-evidence/ramp-study.json';
  const { RAPIER } = await loadRapier();
  const rows = [];
  for (const cfg of CONFIGS) {
    for (const sc of scenarios(cfg.ramps)) {
      const r = runRampScenario(RAPIER, { ...sc, spec: cfg.spec, rampProfile: cfg.ramps });
      rows.push({ config: cfg.id, scenario: sc.name, rampWidthM: sc.ramp.width, laneM: +sc.lane.toFixed(2), kmh: sc.kmh,
        maxRollDeg: r.maxRollDeg, onRampMaxRollDeg: r.onRampMaxRollDeg, cumulativeRollDeg: +r.cumulativeRollDeg.toFixed(1), airtimeSec: r.airtimeSec,
        landingG: r.landing?.totalLoadG ?? null, landingPeakWheelN: r.landing?.peakLoadN ?? null, bumpStopSteps: r.suspension.bumpStopSteps, chassisRampContactSteps: r.chassis.rampContactSteps,
        upright: r.finalState.upright, autoRecoveries: r.finalState.autoRecoveries, nanRecoveries: r.finalState.nanRecoveries, firstOnRamp: r.wheelContact.firstOnRamp });
      const x = rows[rows.length - 1];
      console.log(`${cfg.id.padEnd(30)} ${sc.name.padEnd(20)} roll ${String(x.cumulativeRollDeg).padStart(7)}° max ${String(x.maxRollDeg).padStart(6)} air ${x.airtimeSec.toFixed(2)} land ${x.landingG ?? '-'} g bump ${x.bumpStopSteps.join('/')} chassis ${x.chassisRampContactSteps} ${x.upright ? 'upright' : 'ON ROOF'}`);
    }
  }
  fs.writeFileSync(outPath, JSON.stringify({ kind: 'nvde-ph2-ramp-study', createdAt: new Date().toISOString(), node: process.version, rows }, null, 1));
  console.log('wrote', outPath);
}
