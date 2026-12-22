/**
 * Isolated test fixtures for the leaderboard tests. Synthetic data only —
 * used by tests, never shipped to players or sent to a real server.
 */
import { buildSubmission, createRunTracker } from '../../src/game/leaderboard.js';

export const NOW = Date.parse('2026-12-22T12:00:00.000Z');

/**
 * A fully honest hyperion run built through the same tracker main.js uses:
 * 600 s, continuous at 700 pts/sec (below the ~939 ceiling), item counts
 * inside the backend's per-2.64 km bounds for 42 km.
 */
export function honestPayload(over = {}, { finishedAt = new Date(NOW - 30_000), clientRunId = 'run-honest-0001' } = {}) {
  const tracker = createRunTracker();
  tracker.addContinuous(700 * 600);
  tracker.observeSpeedKmh(438);
  for (let i = 0; i < 4; i++) tracker.recordBonus('boostPad');
  for (let i = 0; i < 6; i++) tracker.recordBonus('nitroPickup');
  for (let i = 0; i < 3; i++) tracker.recordBonus('barrel');
  for (let i = 0; i < 2; i++) tracker.recordBonus('barrier');
  for (let i = 0; i < 5; i++) tracker.recordBonus('airTime', 1960);
  tracker.recordBonus('drift', 700);
  tracker.recordBonus('drift', 800);
  const snap = tracker.snapshot();
  return {
    ...buildSubmission({
      playerName: 'Abe',
      score: snap.continuousScore + snap.ledgerTotal,
      distanceKm: 42.318,
      durationMs: 600_000,
      carId: 'hyperion-450',
      envMode: 'golden-sunset',
      trackerSnapshot: snap,
      clientRunId,
      finishedAt,
    }),
    ...over,
  };
}
