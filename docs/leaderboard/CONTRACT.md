# Leaderboard integration contract (v1) — client ↔ backend

Phase LB.1 · frontend by Abe + Claude Duet · backend by Omkumar
(`backend/leaderboard`, Cloudflare Workers + D1).

This document is the single source of truth for how the game client talks to
the leaderboard service. Everything below the "Current backend (v1)" heading
describes code that exists today in `backend/leaderboard/src/worker.js` and
`validation.js`; everything under "Requested from the backend" is **not
implemented yet** and the client does not pretend otherwise.

## 1. Who owns what

| Concern | Owner | Where |
|---|---|---|
| Score persistence, ranking, validation (authoritative) | Omkumar | `backend/leaderboard/src/*.js`, `schema.sql` |
| Deployment, D1 database, Worker URL, CORS | Omkumar | `wrangler.jsonc`, Cloudflare account |
| Run tracking (score decomposition) | Client | `src/game/leaderboard.js` → `createRunTracker` |
| Payload building + client guardrails (non-authoritative) | Client | `buildSubmission`, `checkPlausibility` |
| Networking, timeouts, offline outbox, pacing | Client | `src/game/leaderboardApi.js` |
| Board / personal records / end-of-race UI | Client | `src/game/leaderboardView.js`, `leaderboardController.js` |

**The server is the only authority on whether a run counts.** The client
refuses to *send* malformed or physically impossible payloads, but nothing it
does is treated as verification.

## 2. Switching the board on

The game reads the backend URL from one tag in `index.html`:

```html
<meta name="nhrx-leaderboard-api" content="">
```

* Empty (the shipped default) → the board shows **"Not connected yet"**, no
  network request is ever made, runs are still saved to personal records on
  the device.
* Set it to the deployed Worker origin, e.g.
  `https://nitro-highway-leaderboard.<account>.workers.dev` → the board goes
  live. Only `https://` URLs are accepted (plus `http://localhost` /
  `127.0.0.1` for development).
* Local testing without editing files: serve the game on `localhost:8125` and
  open `http://localhost:8125/?lbApi=http://127.0.0.1:8787` (the override is
  ignored on any non-localhost page).
* Design review without a backend: `?lbPreview=1` fills the board with
  fixtures named "Test Driver NN" under a **"Preview fixtures — not real
  scores"** banner. Preview mode never submits.

## 3. Current backend (v1) — implemented

### Identity and sessions
* **Player identity:** a display name only (`playerName`, 1–20 chars). There
  are no accounts, no player IDs and no authentication.
* **Race session identity:** `clientRunId`, a UUID the client generates once
  per race at race start (`/^[a-zA-Z0-9_-]{8,80}$/`). It is the idempotency
  key; the server stores it `UNIQUE`.
* **Eligibility:** single-player Endless runs only. Multiplayer (and its
  +1500 takedown bonus) never reaches the tracker.

### `POST /api/scores`
Request body (`Content-Type: application/json`):

```jsonc
{
  "version": 1,
  "playerName": "Abe",                 // trimmed, whitespace-collapsed, 1–20
  "score": 123456,                     // floor of the game's score
  "continuousScore": 106356,           // speed integral + skill-reward trickle
  "bonusLedger": [                     // canonical order, zero counts omitted
    { "type": "boostPad",    "count": 4, "points": 2400 },
    { "type": "nitroPickup", "count": 6, "points": 2100 },
    { "type": "barrel",      "count": 3, "points": 900 },
    { "type": "barrier",     "count": 2, "points": 400 },
    { "type": "airTime",     "count": 5, "points": 9800 },
    { "type": "drift",       "count": 2, "points": 1500 }
  ],
  "distanceKm": 42.318,
  "durationMs": 612000,                // SIMULATED time (fixed 60 Hz steps), pauses excluded
  "carId": "hyperion-450",
  "envMode": "golden-sunset",
  "peakSpeedKmh": 438,
  "clientRunId": "8c1e…",
  "finishedAt": "2026-12-22T11:59:30.000Z"
}
```

Responses and how the client shows them:

| Status | Body | Client state | Shown to player |
|---|---|---|---|
| 201 | `{ rank, scoreId }` | `accepted` | "Accepted — you're #N" |
| 200 | `{ rank, scoreId, duplicate: true }` | `duplicate` | "Already on the board — #N" |
| 202 | `{ scoreId? }` *(not used by v1 yet)* | `pending` | "Waiting for server verification" |
| 422 | `{ error: "implausible", reason }` | `rejected` | generic "couldn't be verified"; name problems get a name-specific message. Raw reasons are never shown. |
| 400 | `{ error }` | `rejected` | as above |
| 429 | `{ error: "rate_limited" }` | `rate_limited` | "Too many submissions — wait a minute" |
| 5xx / network error / 8 s timeout | — | `unavailable` | "Service didn't respond — saved, will retry" |
| (navigator offline) | — | `offline` | "You're offline — saved, will send later" |
| 2xx without `scoreId` | — | `malformed` | "Result unknown" |

### `GET /api/scores?limit=1..100&carId=all|<carId>`
```jsonc
{ "carId": "all",
  "entries": [ { "rank": 1, "playerName": "…", "score": 123456,
                 "distanceKm": 42.318, "carId": "hyperion-450",
                 "finishedAt": "2026-12-22T11:59:30.000Z" } ] }
```
* Ordering: `score DESC, duration_ms ASC, id ASC` — equal scores get distinct
  ranks (shorter run first, then earliest submission). The client keeps the
  server's order and marks ties with "=".
* Unknown `carId` → `400 { error: "invalid_car_id" }`.
* Every field is validated client-side; bad rows are dropped and counted, a
  bad envelope shows "Leaderboard data couldn't be read".

### `GET /health` → `{ ok: true, service }`

### Server-side validation (v1, `validation.js`)
Contract version, name sanitiser + profanity blocklist, `clientRunId` format,
known `carId`, 10 s ≤ duration ≤ 6 h, finite non-negative numbers,
`finishedAt` not > 5 min in the future, peak speed ≤ car boost cap + 5 km/h,
distance ≤ 450 km/h sustained, ledger shape (≤16 items, unique types, integer
counts), per-type count bounds per 2.64 km cycle, fixed-bonus arithmetic,
variable-bonus ceilings (airTime 5,600 / drift 5,000 per event),
`continuousScore + ledger ≈ score` (±max(50, 1 %)), score ≤ 1,100 pts/s +
bonuses. Rate limit: 10 POSTs / minute / IP. CORS: `omkumar-rajput.github.io`,
`localhost:8125`, `127.0.0.1:8125`.

## 4. Client behaviour summary

* **No network in the race loop.** Requests happen only when the Leaderboard
  screen opens, on Submit / Retry / Refresh / Load more, or on the browser's
  `online` event while the player is not racing or paused. No polling.
* **Caching:** identical GETs within 30 s are served from memory; concurrent
  identical GETs share one request; an accepted submit clears the cache.
* **Pagination:** the v1 API has no offset/cursor, so "Load more" grows the
  requested `limit` 25 → 50 → 75 → 100 and stops at the contract cap of 100.
* **Duplicate prevention:** one `clientRunId` per race; the submit button is
  disabled while a request is in flight; a run with a final answer cannot be
  resubmitted; client pacing allows ≤ 1 submit per 4 s and ≤ 6 per minute
  (below the server's 10/min).
* **Offline outbox:** `offline` / `unavailable` submissions are kept in
  `localStorage` (max 5, 7-day expiry) and retried idempotently later.
* **Personal records** are computed from this device's real runs
  (`localStorage` key `nhrx.lb.runs.v1`, last 30 runs) plus the game's
  existing `highScore`. "Best global rank" is the rank the server returned at
  submission time and is labelled as such.

## 5. Requested from the backend (not implemented — owner: Omkumar)

Ordered by impact. The client already has the switches marked "→ client".

1. **R-1 Drift ceiling rejects honest runs (bug).** `main.js` banks drift
   points without a cap (`speed × intensity × 420` per second ≈ 548 pts/s at
   450 km/h) and a zig-zag keeps one drift alive, so a 10 s+ drift exceeds the
   5,000-per-event ceiling and the whole run is rejected. Pinned by
   `test/leaderboard-integration.test.js` ("KNOWN GAP"). Suggested fix: bound
   drift by time, e.g. `drift.points ≤ durationSeconds × 560`, instead of a
   per-event cap.
2. **R-2 Deploy + publish the Worker URL.** `wrangler.jsonc` still has
   `REPLACE_WITH_D1_DATABASE_ID`; no deployed URL exists. → client: set the
   `nhrx-leaderboard-api` meta tag.
3. **R-3 CORS for every origin that serves the game.** Today only
   `omkumar-rajput.github.io` and localhost:8125 are allowed (and any other
   origin is answered with the GitHub Pages origin, i.e. blocked). Add Abe's
   fork / preview origins if they should reach the board.
4. **R-4 Ranking periods.** Add `period=daily|weekly|all` to `GET /api/scores`
   (UTC day / ISO week on `finished_at` or `created_at`), with an index. →
   client: add the ids to `LEADERBOARD_CAPABILITIES.periods`.
5. **R-5 Distance category.** Add `sort=score|distance` (index on
   `distance_km DESC`). → client: `LEADERBOARD_CAPABILITIES.categories`.
6. **R-6 Real pagination.** Add `offset` or a cursor and a `total` count so the
   board can go past 100 entries.
7. **R-7 Own-entry identification.** Return `scoreId` (or a hash of
   `clientRunId`) in GET entries, and/or `GET /api/scores/rank?scoreId=` so the
   client can show a player's current rank after others overtake them. Today
   highlighting matches `(name, score, finishedAt)` of runs accepted on this
   device.
8. **R-8 Player identity.** Names are not unique or owned; anyone can submit
   as anyone. A lightweight anonymous device key (generated once, sent with
   each submission, hashed server-side) would allow per-player bests and
   impersonation protection.
9. **R-9 Personal records endpoint** (optional) — per-player best, previous
   best and history across devices once R-8 exists.
10. **R-10 Rank history** (optional) — previous rank snapshots to support
    movement arrows.
11. **R-11 Abuse controls.** Per-IP limiting is easy to rotate around;
    consider Cloudflare Turnstile on submit, per-name limits, a moderation /
    delete path, and a server-issued run token at race start (R-12).
12. **R-12 Server-issued run sessions.** `POST /api/runs` at race start →
    signed `runId` + server start time; reject submissions whose
    `durationMs` disagrees with server wall time or whose `runId` was never
    issued. This is the main defence against replayed / fabricated runs.
13. **R-13 Error schema.** A stable machine-readable `code` alongside `reason`
    (the client currently pattern-matches the `reason` text for name errors).

## 6. Competitive integrity — honest limits

The browser is untrusted: anyone can read the code, edit memory, or POST
directly to the API. What v1 + LB.1 achieve is *plausibility*, not proof:

* Arithmetic audit (decomposition must reconcile; fixed bonuses must equal
  count × unit; rates bounded by the game's physics) blocks lazy and naive
  edits (e.g. typing 999,999).
* Idempotency stops accidental duplicates; per-IP rate limits slow floods.
* A determined cheater can still submit a fabricated run that stays inside
  every bound (e.g. a "perfect" run at just under the ceilings), replay the
  structure of a real run under a new `clientRunId`, impersonate another
  name, or rotate IPs. Closing those needs server-issued run tokens (R-12),
  player identity (R-8), bot checks (R-11), and ideally deterministic replay
  verification (submit inputs + seed, re-simulate server-side), which is a
  larger project.

Nothing in this system should be described as cheat-proof.
