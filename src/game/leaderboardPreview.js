/**
 * Design-review fixtures for the leaderboard UI (Phase LB.1).
 *
 * Loaded ONLY when the page URL carries `?lbPreview=1`, via dynamic import,
 * so normal players never download it. Preview mode:
 *   - renders these entries with a "Preview fixtures — not real scores"
 *     notice and status pill,
 *   - never talks to the network and never submits anything.
 * Every name starts with "Test" so a screenshot can't be mistaken for a
 * real board. Shapes match GET /api/scores (contract v1) exactly.
 */

const CARS = ['hyperion-450', 'nitro-xgt', 'solaris-v10', 'viper-gtr', 'apex-rs'];

export function createPreviewEntries(count = 40, nowMs = Date.parse('2026-12-22T12:00:00.000Z')) {
  const entries = [];
  let score = 486_200;
  for (let i = 0; i < count; i++) {
    // Two deliberate ties (ranks 5/6 and 12/13) exercise the tie styling.
    if (i !== 5 && i !== 12) score -= 3_000 + ((i * 7919) % 9_000);
    entries.push({
      rank: i + 1,
      playerName: `Test Driver ${String(i + 1).padStart(2, '0')}`,
      score,
      distanceKm: Number((score / 8_400).toFixed(3)),
      carId: CARS[i % CARS.length],
      finishedAt: new Date(nowMs - (i + 1) * 3_600_000).toISOString(),
    });
  }
  return entries;
}
