/**
 * Non-regression guards for Phase LB.1: the leaderboard must observe the
 * game, never change it. These pin the scoring formulas and the rule that
 * no leaderboard/network code runs inside the fixed-step simulation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');

function functionBody(name) {
  const start = main.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  let depth = 0;
  for (let i = main.indexOf('{', start); i < main.length; i++) {
    if (main[i] === '{') depth += 1;
    else if (main[i] === '}') {
      depth -= 1;
      if (depth === 0) return main.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated ${name}`);
}

test('scoring formulas are unchanged (pinned to the pre-LB.1 values)', () => {
  const pinned = [
    'score += 600;',
    'score += 350;',
    'score += 300;',
    'score += 200;',
    'const airBonus = Math.floor(airTime * 1400);',
    'score += airBonus;',
    'const banked = Math.floor(driftPoints);',
    'score += banked;',
    'driftPoints += speed * driftIntensity * 420 * dt;',
    'const continuousGain = speed * (nitroPressed || boostPadActive ? 12 : 6.5) * step;',
    'score += continuousGain;',
    'const rewardPoints = Math.round(gained * 22);',
    'score += rewardPoints;',
  ];
  for (const line of pinned) assert.ok(main.includes(line), `missing: ${line}`);
});

test('every single-player score source feeds the run tracker exactly once', () => {
  const sim = functionBody('stepSimulation');
  for (const [award, track] of [
    ['score += 600;', "runTracker.recordBonus('boostPad');"],
    ['score += 350;', "runTracker.recordBonus('nitroPickup');"],
    ['score += 300;', "runTracker.recordBonus('barrel');"],
    ['score += 200;', "runTracker.recordBonus('barrier');"],
    ['score += airBonus;', "runTracker.recordBonus('airTime', airBonus);"],
    ['score += banked;', "runTracker.recordBonus('drift', banked);"],
    ['score += continuousGain;', 'runTracker.addContinuous(continuousGain);'],
  ]) {
    const at = sim.indexOf(award);
    assert.ok(at >= 0, award);
    assert.ok(sim.slice(at, at + 160).includes(track), `${award} -> ${track}`);
    assert.equal(sim.split(track).length - 1, 1, `${track} appears once`);
  }
  assert.ok(functionBody('grantNitroReward').includes('runTracker.addContinuous(rewardPoints);'));
});

test('the simulation step contains no leaderboard UI or network work', () => {
  const sim = functionBody('stepSimulation');
  for (const forbidden of ['leaderboard.', 'fetch(', 'fetchScores', 'submitScore', 'localStorage.setItem(\'nhrx', 'XMLHttpRequest']) {
    assert.equal(sim.includes(forbidden), false, `stepSimulation must not call ${forbidden}`);
  }
  // The only per-step leaderboard cost is the tracker's O(1) arithmetic.
  assert.ok(sim.includes('runTracker.addSimulatedTime(dt);'));
});

test('the fixed 60 Hz timestep and the rest of the simulation wiring are untouched', () => {
  assert.ok(main.includes('const simClock = createFixedStepClock();'));
  assert.ok(main.includes('const steps = simClock.advance(dt);'));
  assert.ok(main.includes('stepSimulation(i === steps - 1);'));
});

test('multiplayer takedown bonus is never fed to the solo leaderboard tracker', () => {
  const idx = main.indexOf('1500');
  assert.ok(idx > 0);
  for (const m of main.matchAll(/score \+= 1500/g)) {
    assert.equal(main.slice(m.index, m.index + 200).includes('runTracker'), false);
  }
});

test('leaderboard submission happens only after the race ends (finishRace), never mid-run', () => {
  const finish = functionBody('finishRace');
  assert.ok(finish.includes('leaderboard.onRaceFinished('));
  assert.ok(finish.includes('eligible: !isMultiplayer && sprintGoalKm === 0'));
  assert.equal(main.split('leaderboard.onRaceFinished(').length - 1, 1);
});

test('index.html carries every element the leaderboard controller needs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const id of ['lbStatusPill', 'lbRefreshBtn', 'lbPeriodTabs', 'lbCategoryTabs', 'lbCarFilter', 'lbRecords', 'lbNotice', 'lbPodium', 'lbTable', 'lbLoadMore', 'lbFootNote', 'lbResult', 'lbResPbBadge', 'lbResFinal', 'lbResPrev', 'lbResRank', 'lbResImprove', 'lbSubmitForm', 'lbNameInput', 'lbSubmitBtn', 'lbSubmitStatus']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /<meta name="nhrx-leaderboard-api" content="">/, 'backend URL is empty until Omkumar deploys');
  assert.equal(html.includes('MOCK DATA'), false, 'no mock board in the shipped page');
});
