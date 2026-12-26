# AI usage log

## Phase 2 · Authentication and authorization · 2026-12-22

Codex inspected the foundation at c6c991d, the six project documents and AGENTS.md. It implemented the Express routes and guards, React account screens, automated tests and documentation. No AI provider runs in the authentication flow.

### Decisions

- Kept the existing User table. Signup sets FAN explicitly and lets the unique email index resolve races. Prisma P2002 maps to HTTP 409. Queries select only needed fields and API responses exclude password hashes.
- Used native bcrypt with work factor 10. Existing short bcrypt hashes remain compatible. For new passwords over 72 UTF-8 bytes, the server hashes the bcrypt salt and full password with SHA-384, encodes the digest as base64, then applies bcrypt with that salt. A format prefix distinguishes these records. This preserves the 128-character contract without silently ignoring suffixes. This custom format warrants review before production. Existing raw bcrypt seed passwords over 72 bytes cannot be used with this login path.
- Added jose for signed HS256 JWTs and express-rate-limit for a shared signup/login quota of 10 requests per minute per IP. Limits are per process and reset on restart. Check proxy configuration against the actual host before deployment.
- JWT_SECRET must be a random secret of at least 32 characters. JWT_EXPIRES_IN defaults to 7d and accepts positive durations with s, m, h or d units. The API verifies signature, expiry, issuer and audience, then fetches current permissions by subject ID. This costs a database read but respects account removal and role changes.
- Added GET /api/auth/me to restore a verified profile. Only the token goes into sessionStorage. It survives reloads within the tab. If storage is unavailable, the session stays in memory. Same-origin JavaScript can read the token, so XSS remains a risk. Logout removes the browser copy. A copied token remains valid until expiry unless the account is removed or the signing key changes. Use HTTPS in production.
- The simulation path checks authentication and role only. Authorized requests continue to the normal 404 handler until Phase 3. The test-only admin handler returns 204 and creates no deliveries.

### Evidence

- npm.cmd test passed 20 server tests and 5 client tests with zero failures. The server tests include health and JSON 404 checks. They exercise actual Express, bcrypt and jose with generated credentials and mocked Prisma calls. Database constraints and live Neon connectivity were not exercised.
- npm.cmd run typecheck and npm.cmd run build passed for both workspaces. An initial type error from String.isWellFormed was fixed using Unicode validation compatible with the existing TypeScript target.
- The built Express app returned HTTP 200 and status ok in a separate local health probe.
- Temporary headless Chrome smoke test used the built client, Express and an isolated in-memory user substitute. The initial request forwarding failed. A corrected run passed, followed by a direct localhost run on ports 5173 and 4000. Checked signed-out account access, validation, password visibility, Enter submission, signup and refresh at 375 × 812, logout, login and logout persistence at 1366 × 768, and horizontal overflow at both widths. No screen reader or physical device check.
- No migrations, seeding, Neon writes, deployment or Git commits. The existing seed account warning in SECURITY_NOTES.md remains open.

## Phase 2 finalization · 2026-12-22

- Codex fixed spawn EINVAL by starting npm through its JavaScript entry point with the running Node executable. The launcher tracks both workspaces, stops the sibling on exit and waits for cleanup. Windows uses taskkill for each workspace tree. Linux uses process groups and SIGTERM with a forced fallback.
- Windows Node v26.15.1 verification used npm.cmd run dev with PORT=4198 since ports 4000 and 5173 were occupied. The health endpoint and Vite on 5174 returned HTTP 200. Ctrl+C produced a Windows batch prompt and exit code 1. Both test ports closed and the existing listeners remained. Linux execution was unavailable because WSL is absent.
- The developer separately reported successful browser registration, login, refresh persistence, logout, incorrect password rejection, duplicate rejection and health checks.
- A separate Supertest run against the compiled app and real Neon used one random FAN identity. Signup returned 201, role and normalized email matched, bcrypt verified the stored hash, and login and /me returned 200. A direct Prisma insert inside a rollback-protected transaction failed with P2002 on email. Duplicate signup returned 409 and exactly one row remained. Cleanup matched the generated ID, email, name and FAN role. A follow-up count verified zero remaining rows for that email. Existing users were untouched.
- Reviewed the 72-byte native bcrypt limit against the locked 128-character API. No existing Neon hashes used the long format at review time. Retained the existing handling pending explicit approval to narrow the validation limit. Plain bcrypt with a UTF-8 byte limit would simplify maintenance and avoid the custom format. See [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- npm.cmd test passed 20 server and 5 client tests with zero failures. Both workspaces passed npm.cmd run typecheck and npm.cmd run build. A pattern scan of 39 tracked and non-ignored untracked files flagged no secret paths or values. Both local environment files are ignored. This scan cannot rule out all secrets.

## Phase 3 · Live simulation and match centre · 2026-12-22

Codex extended commit 4510220 with a pure scoring engine, Prisma persistence, match HTTP routes, process lifecycle, public React dashboard, tests and documentation. No new dependency, schema migration, seed change or account modification was needed. No AI provider or WebSocket is running in this phase.

### Rules and persistence

- The injected random source selects dots, singles, doubles, triples, fours, sixes, wickets, wides and no-balls with illustrative weights of 30, 34, 10, 1, 11, 5, 5, 3 and 1 percent respectively. These are simulation choices, not measured statistics. Fictional player lineups follow team order. Odd completed runs swap ends, the penalty alone does not, and six legal balls switch ends and bowlers. Wickets replace the striker. Only bowled dismissals are modeled.
- A wide adds one plus additional runs. A no-ball adds one plus batter runs. Neither consumes a legal ball. Run rate equals six times runs divided by legal balls, or zero before a legal delivery. Overs show completed groups of six and the remainder. The first innings ends at the configured limit or ten wickets. The chase also ends immediately upon reaching the first score plus one. Equal scores at the end tie.
- Both writers use one PostgreSQL transaction with SELECT FOR UPDATE on the match. They reconstruct strike from ordered current-innings rows, allocate lastSeq + 1, insert a score snapshot and update the match. The unique (matchId, seq) constraint rejects duplicates. A rollback emits nothing. The typed delivery listener runs after commit and is local to the writing process. Future transactional prediction settlement will need a hook inside the transaction. Future streaming and commentary can consume committed events.
- A completed score persists until the next delivery advances cycle and resets the innings counters. Historical rows and sequence numbers survive. List reads use repeatable read for score and player consistency. Reading innings rows is inexpensive for the four-over demo but scales with innings length. Previous results use the last ball of each prior innings.
- Only the listening server starts the loop outside test mode. It runs without viewers, caps the configured interval at 2,000 ms for headroom, schedules after the prior write finishes, retries transient failures and drains on shutdown. Repeated starts in one process reuse the same stop function. A database clock check under the lock suppresses ticks within 85% of the interval. Multiple processes can alternate writes. This is a minimum spacing guard, not distributed leader election. Run one persistent backend. Manual deliveries bypass the timing guard.
- Public polling waits one second between refreshes. The dashboard retains up to 30 recent events and limits display to the current cycle. API replay remains unbounded. Phase 4 will replace polling. Admin controls depend on the session role and the server independently verifies current permissions.

### Verification

- npm.cmd test passed 50 server and 7 client tests, zero failures. All 25 existing tests remain. npm.cmd run typecheck and npm.cmd run build passed for both workspaces. git diff --check passed. Local HTTP health returned status ok and unauthenticated simulation returned 401. Tests for the ADMIN 201 and FAN 403 use signed tokens and an isolated user store. No live admin credentials were used.
- Neon started at demo sequence 0, cycle 1, four overs. The existing development watcher reloaded on source edits. A bounded second process wrote 13, 15, 17 and 19 while the watcher filled the intervening sequences. Its own post-commit notifications were 3,418–3,529 ms apart. Database timestamps for all 80 gaps from 1 to 81 ranged from 1,742 to 2,058 ms with mean 1,979.025 ms. These measure delivery timestamps, not browser latency.
- A fresh process loaded sequence 159. Concurrent calls produced 161 and 162 while the watcher wrote 160. Replay after 159 returned 160, 161 and 162. Re-inserting an existing sequence in a rollback-protected transaction returned P2002 on matchId and seq. Deterministic replay reproduced the scoring fields on all first 162 records. The two valid additional deliveries remain in history.
- The first 188 rows were contiguous. One gap exceeded three seconds, from 174 to 175 at 5,619 ms during the source reload window. Exact cause was not instrumented. Across sequences 175–209 all 34 gaps were 1,722–2,713 ms with mean 2,007.91 ms. Cycles 2–5 opened at 50, 102, 148 and 198. Restart recovery preserves state but downtime, network stalls and database outages can interrupt cadence.
- Headless Chrome observed score timeline changes, previous result, guest access with no admin controls, login navigation and return. No horizontal overflow at 375 or 1366 px. Live administrator clicks and screen-reader behavior were not tested. Temporary checks exited. Pre-existing dev services remained running, so demo history continues growing while the backend runs.

## Phase 4 — Native WebSocket streaming (2026-12-22)

Codex continued c42759b. Added ws and its types, attached the public stream to the HTTP server, reused the post-commit listener, and replaced dashboard polling. No Prisma upgrade, migration, reset, account changes or deployment. The existing scoring engine reconstructs historical match views. If scoring rules change, historical compatibility must be retested.

### Reproduction and evidence

- Run npm.cmd test, npm.cmd run typecheck and npm.cmd run build from the root. Final run passed 65 server tests across 5 files and 10 client tests across 3 files (57 original and 18 new). Both TypeScript checks and production builds passed. Server integration tests use loopback WebSockets and isolated database doubles. Client tests simulate browser events, network interruptions and timers. An initial client test inherited the local API origin. It now isolates that setting.
- Run npm.cmd run load:ws alone with the existing seeded Neon database and no other simulator. It builds the server, runs compiled modules in production mode on an ephemeral loopback port and appends normal demo balls. Health returned HTTP 200 with {"status":"ok"}. The first measured run appended 676–707 and delivered 1,600 events but exited 1 due to a missing success return in the wait helper. Fixed that defect and added a persisted replay probe.
- The corrected run exited 0. A fresh process replayed 160 balls through 707 across cycles 12–15. All 50 clients connected, synchronized and remained open. Sequences 708–739 delivered 1,600 of 1,600 expected events. Missing 0, duplicate 0, out of order 0, errors 0.
- A listener registered before the stream captured performance.now() at committed publication. Each client's message callback sampled the same monotonic clock before parsing. Across 1,600 receipts, mean 12.264 ms, P50 7.306 ms, P95 34.409 ms, P99 88.513 ms, maximum 88.944 ms (nearest-rank percentiles). These exclude transaction duration, external network transit and browser rendering.
- The uninterrupted 32-ball production-mode sample had 31 publication intervals averaging 1,999.916 ms, maximum 2,072.300 ms. Persisted createdAt intervals averaged 2,005.774 ms, maximum 2,079 ms. Neither series exceeded 3,000 ms. Database timestamps are captured inside the transaction. Startup and gaps between separate runs are excluded.
- Limits include one publishing process, a short sample and local clients. Browser layout and assistive technology remain unverified. No public hosting or 100,000-fan test was performed.

## Phase 5 — Predictions and live leaderboard (2026-12-22)

Codex continued 0ffde24. Reused the existing Prediction schema, Prisma version, match row lock and WebSocket stream. No migration or new dependency. The user required FAN-only submissions. An optional cycle header protects the dashboard from a delayed submission landing in a later cycle. The database chooses the cycle.

- Prediction submission and delivery recording serialize on the same match row. A wide or no-ball starts an over. The sixth legal ball settles all OPEN picks for its cycle, innings and over in the same transaction as the ball. Rankings aggregate settled records across cycles. The post-commit leaderboard frame follows its ball. On ready the client refreshes public standings and private picks.
- No partial-over scoring rule was specified. Unfinished and unplayed overs receive no result, no points and no entry in the accuracy denominator. Their stored status stays OPEN. The private read marks them unscored after the innings ends.
- Added a responsive picker, private results and a highlighted leaderboard in the existing match centre. Static markup and client logic were tested. No interactive browser or assistive-technology run was performed.

### Executed checks

- npm.cmd test passed 96 server and 14 client tests across 10 files. All 75 previous tests and 35 additions passed, including the nine scoring combinations, run boundaries, role and request checks, settlement rollback, duplicate handling and stream regressions. npm.cmd run typecheck and npm.cmd run build passed in both workspaces.
- To repeat the opt-in integration check, run npm.cmd run build -w server from the root, then run node scripts/verify-predictions.mjs from server with the configured Neon database. The script starts an ephemeral loopback server with no demo simulator, creates a unique test match and three temporary FAN accounts, and removes just those fixtures in finally. The match foreign keys cascade to its test balls and picks.
- Health returned 200 with {"status":"ok"}. Concurrent identical submissions returned 201 and 409. A wide locked the opening over. A wide and a no-ball with four bat runs produced six runs with six legal dots. Scoring waited until the sixth legal ball. Repeating settlement changed nothing. A fresh Node process recovered both a pending and a scored pick and the correct standings.
- In the first-ball race the delivery won and the request returned 409. The innings transition, early chase completion, unplayed picks, stale-cycle rejection and a repeated over in cycle 2 were verified. Completed predicted overs produced 6, 5 and 11 runs. Final test totals were 20, 13 and 3 points. These were isolated fixtures and do not populate the dashboard.
- The extended run observed 28 ordered balls and three matching leaderboard frames on each of 50 native WebSocket connections (1,400 ball receipts and 150 leaderboard receipts). This checked ordering and HTTP agreement, without a new latency measurement. Both the initial and extended verification runs confirmed zero remaining fixture matches, users, predictions and balls.


## Phase 6 — Live fan chat and moderation

Implemented the chat route, shared AiProvider entry point, local rules, rolling limiter, post-commit WebSocket frames and match-centre panel. The existing ChatMessage schema was sufficient. No migration, paid calls, commentary or Ask work. Provider API shapes were checked against the documentation linked in SECURITY_NOTES.md.

### Executed checks

- npm.cmd test passed 113 server tests across 7 files and 24 client tests across 5 files. All 110 previous tests and 27 additions passed. Both workspaces passed npm.cmd run typecheck and npm.cmd run build. Vitest and Vite required access outside the sandbox to read their configuration.
- Nine concurrent HTTP submissions with mocked storage and moderation yielded five approvals and four 429 responses. Only five reached AI. A deterministic clock test checked expiry at 10,000 ms and individual slot recovery. Local abuse, repeated characters, instruction overrides and a simulated model denial returned 422. Malformed JSON, invalid verdict shapes, a simulated provider 429 and an aborted request returned 503. Provider HTTP calls were mocked for both adapters. No real model verdict, model availability, accuracy, quota or latency was tested.
- To repeat the isolated check, build the server and run node scripts/verify-chat.mjs from server with Neon configured. The script uses an ephemeral loopback server without the demo simulator, two UUID-scoped matches, a temporary fan and an injected moderation stub. Health returned 200 with {"status":"ok"}. With a moderation decision held open, each of 50 native sockets received six ordered controlled deliveries and a leaderboard with the correct 10 points. That was 300 ball receipts and 50 leaderboard receipts. This verifies progress and order, without measuring latency or simulator cadence.
- The rejected submission stayed out of storage and the observed stream. The approved message reached the 50 subscribers and the other match remained isolated. A disconnected client missed the second message, reconnected from ball six and recovered it through public history. The cursor returned the older message. Cleanup confirmed zero remaining owned matches, accounts, balls, picks and chat rows.
- Frontend checks exercised static React markup, fetch handling, socket routing and merging. Interactive browser, screen reader and mobile layout checks remain pending. Use two browser sessions, verify guest read access, sign in and test Enter to send, refresh, offline recovery, scroll position and rejection feedback. With AI disabled, expect 503 for ordinary text and 422 for a local rule violation. Use an approved free provider configuration for manual success checks.

## Phase 7B | 2026-12-22 | Commentary and Ask

Codex reviewed the rules, contracts, Prisma fields and Phase 6 code. It implemented generation adapters, post-commit commentary processing, replay reconciliation, grounded Ask, UI, tests and documentation. Groq moderation was preserved. No migration, package change, billing action or public deployment. The earlier log's 137 was stale for 3b1724d. The baseline run actually passed 115 server and 24 client tests (139). The completed run passed 159 server and 27 client tests (186 across 15 files). Both workspace type checks and production builds passed via npm.cmd test, npm.cmd run typecheck and npm.cmd run build.

### Cadence decision

The supplied M2 rule requires a delivery within every three seconds. No separate organizer brief was available in the repository. The singleton scheduler subtracts elapsed database work from each delay, never overlaps its own writes and keeps the persisted spacing guard. Measured on isolated Neon matches from the compiled server in production mode. Each row represents 61 deliveries and 60 intervals in milliseconds. Percentiles use nearest rank, so p99 equals maximum.

| Target and conditions | Publication p50 | p95 | p99 / max | Database p50 / p95 / max | Publication gaps above 3000 |
| --- | ---: | ---: | ---: | --- | ---: |
| 2800 trial before reducing the cap | 2807.87 | 2935.79 | 3072.31 | 2805 / 2850 / 2876 | 1 |
| 2400 | 2404.42 | 2500.20 | 2656.00 | 2407 / 2453 / 2471 | 0 |
| 2400 with 1500 ms mock generation, zero viewers | 2405.94 | 2597.92 | 2629.38 | 2409 / 2444 / 2587 | 0 |

Rejected 2800. The new ceiling and local target are 2400 ms, or about 25/minute and 36,000/day. The last run persisted 61 annotations including honest fallbacks when a mock single did not match the ball. From server after build, node scripts/cadence.mjs 2400 repeats that check. These finite runs cannot guarantee timing during outages, database stalls or deployment cold starts.

### Real single-delivery Cloudflare checkpoint

Read the latest 500 demo rows, choosing 11 examples without fan information. Computed event descriptions only went to Granite. The first 11 prompts (567 input / 51 output tokens) missed important facts. The second 11 (550 / 147) invented over endings and long-on shots. Short calls (528 / 33) passed 8/11. Three targeted calls (158 / 8) corrected wicket, wide and no-ball. Each returned HTTP 200. The table combines eight short calls and three revised umpire calls. This is an in-sample check, not a fresh holdout or sustained trial.

| Sequence | Accepted output | Input | Output | ms |
| ---: | --- | ---: | ---: | ---: |
| 3375 | Single | 47 | 2 | 3431 |
| 3376 | No Runs | 50 | 3 | 874 |
| 3387 | Four Runs | 47 | 3 | 584 |

## Phase 10A | 2026-12-26 | AI Innings Summary with Three Highlights

Implemented additive `SummarySource` enum and `InningsSummary` table (`@@unique([matchId, cycle, innings])`) via migration `20261226000000_innings_summary`. Added separate bounded summary quota task (`"summary"`, `SUMMARY_PROVIDER`, default `"disabled"`, `500` Cloudflare neurons/day, `100` requests/day, `10` RPM, `max_tokens: 300`, `10,000 ms` HTTP timeout), preserving commentary (`7,500`), Ask (`1,000`), and moderation budgets.

### Grounding & Semantic Hallucination Fix
- Initial free-form JSON prose verification on Cycle `215` (Cloudflare `@cf/ibm-granite/granite-4.0-h-micro`, `6.3–7.1 s`) exposed semantic inversions: Innings 1 wrote `"scored 5 runs"` for a bowler who conceded 5 runs, and Innings 2 falsely claimed the chasing team won, attributed innings totals to one over, and inverted wickets lost/taken (correctly rejected as `FALLBACK`).
- Replaced free-form prose with **constrained structured candidate selection**: the server computes authoritative batting/bowling/team/over stats and bounded candidates (`top_batter`, `best_bowler`, `decisive_over`, `boundaries`, `team_total`, `extras`), the AI selects & ranks 3 unique IDs + `templateStyle` (`balanced`, `concise`, `analytical`), and the server renders all numbers, names, match outcomes, and cricket wording deterministically.
- Live re-verification on Cycle `215` succeeded cleanly (`1,632 ms` for Innings 1, `1,122 ms` for Innings 2) with zero hallucinations. Legacy row `cmy3zre1s0009etfopxosmuax` (Cycle `215`, Innings `1`) was corrected in a transaction to `source = "FALLBACK"` with authoritative deterministic wording.

### Reliability & Verification
- Exposed `GET /api/matches/:id/summaries?cycle=<n>` and independent WS `type: "summary"` events (never advancing ball replay cursor).
- Reused Checkpoint 9G deadline-aware deferral (`isLiveDegraded() || msUntilNextTick() < 550`) with zero extra round trips inside `recordDelivery`.
- Added bounded startup reconciliation for `[cycle - 1, cycle]` completed innings missing an `InningsSummary` row (never backfills all historical cycles).
- Tests: `255` passing (`218` server across 13 files, `37` client across 8 files), both TypeScript checks and production builds passing.

### Known Limitations
- Daily summary quota (`100` requests/day, `500` neurons/day) does not cover every innings of continuous 4-over demo cycles; remaining innings honestly receive `FALLBACK` factual summaries.
- Missing-job reconciliation is bounded to the current and immediately preceding cycle.
- Sustained production simulator reliability remains pending (cross-region local runs saw occasional RTT spikes; Singapore Railway 2-min verification achieved `0` deadline violations and `24/24` readiness).

## Phase 10B | 2026-12-26 | Redis Pub/Sub Multi-Instance Event Distribution

Added optional Redis Pub/Sub distribution using the official `redis` (`^6.4.0`, `node >= 20.0.0`, `0` prod vulnerabilities via `npm audit --omit=dev --omit=optional`) client in `server/src/realtime/bus.ts`. Uses separate publisher and subscriber connections, TLS support for `rediss://`, bounded non-blocking publish queue (`512`), per-match channel isolation (`krikbuzz:match:<matchId>`), origin loop prevention, and per-match delivery `seq` deduplication.

### Architecture & Single-Writer Topology
- Leaving `REDIS_URL` unset preserves single-instance in-process distribution with zero behavior change.
- Exactly one backend instance runs with `ENABLE_SIMULATOR=true` (no automatic leader election); additional API/WS replicas run with `ENABLE_SIMULATOR=false` and reject `POST /api/matches/demo/simulate` with `409 READ_ONLY_REPLICA`.
- `GET /api/ready` truthfully reports `503` when Redis is disconnected, and `bus.onReconnect()` triggers automatic PostgreSQL `replay()` on existing open WebSocket connections.

### Real Upstash Redis Singapore Verification
- **TLS probe**: connected pub+sub in `540 ms`, `PING` → `PONG` in `133 ms`, Pub/Sub round-trip `147 ms`.
- **Two independent Node.js processes** (`server/scripts/verify-two-instance.mjs`, writer on port `4101`, replica on port `4102`, `DEMO_TICK_MS=2400`, `VERIFY_MS=25000`, AI providers disabled): `50/50` WebSocket clients ready (25 per instance), `11` contiguous deliveries, `550/550` ball receipts (`0` missing, `0` duplicate, `0` unordered, `0` errors), `750` commentary events, `readyA: 200`, `readyB: 200`.
- **5-event propagation (isolated synthetic channel ID)**: `ball` + embedded `leaderboard` `131 ms`, `commentary` `113 ms`, `summary` `120 ms`, `chat` `110 ms` (all 5 received).
- **Real Neon PostgreSQL WS replay** on a Redis-backed replica: `since: 10897`, `lastSeq: 10900`, `replayed: [10898, 10899, 10900]` (`exactCount: true`).
- **Automated tests**: `261` passing (`224` server across 14 files, `37` client across 8 files), both TypeScript checks and production builds passing.

### Known Limitations
- Live Redis disconnection recovery was mock-tested only (`tests/redis-bus.test.ts`); no forced TCP kill drill was executed against live Upstash.
- End-to-end browser outage reconciliation remains unverified.
- Explicit summary reconciliation after outages remains unverified.
- Full WebSocket end-to-end latency and sustained simulator cadence were not measured in the 25-second integration test.
- Distributed rate limiting is not implemented (chat 5/10s and IP limits remain per-process).
- Upstash free tier (`500,000` commands/month) is insufficient for the estimated continuous 24/7 `2400 ms` demo workload (~`73,000` publishes/day).
- Real Redis integration verification used disabled AI providers to conserve real AI quota.

## Phase 10C | 2026-12-26 | Browser Push Notifications for Wicket Events

Added standard Web Push (`web-push` with VAPID, named ESM imports `{ setVapidDetails, sendNotification }`) using additive migration `20261226010000_push_subscriptions` (`PushSubscription` table with `@@unique([userId, matchId, endpoint])`, applied to Neon Singapore). Added `/api/push` routes (`config`, `status`, `subscribe`, `unsubscribe`), SSRF HTTPS allowlist (strictly rejecting `localhost`, private IPs, and non-HTTPS URLs in all environments), bounded async single-writer dispatcher (`maxQueueSize: 64`, `maxConcurrency: 4`, `timeout: 4000 ms`, `TTL: 60`), `404`/`410` pruning, `PushAlerts.tsx` notification bell UI, and PWA-ready `client/public/sw.js`.

### Verification Results
- **Neon migration**: `prisma migrate status` confirmed all 4 migrations up to date; `PushSubscription` table accessible.
- **Browser subscription & unsubscribe**: Verified Enable Wicket Alerts (persisted `fcm.googleapis.com` subscription row `cmy4374lc000letzcpsjnuqqu` on `demo`), Disable Wicket Alerts, and responsive mobile layout.
- **Genuine FCM delivery responses**: Three live wicket deliveries were accepted by `fcm.googleapis.com` with **`HTTP 201`**:
  - `seq 11413`: `201` in `753 ms`
  - `seq 11489`: `201` in `751 ms`
  - `seq 11502`: `201` in `656 ms`
- **Automated tests**: `267` passing (`228` server across 15 files, `39` client across 9 files), both TypeScript checks and production builds passing.

### Known Limitations
- **Desktop notification display & click navigation remain unverified**: `HTTP 201` proves push-service acceptance only (not end-to-end OS/browser banner rendering or click handling).
- **Shared-browser subscription behavior**: Logout does not automatically unsubscribe the shared browser endpoint; dispatch deduplicates by `endpoint` so shared browsers receive at most one alert per wicket.
- **Process-local deduplication**: Wicket `seq` deduplication (`256` recent IDs) is kept in process memory on the single writer instance.
- **Dispatch cap**: Queries up to `256` subscriptions per match per wicket (`take: 256`).

## Phase 10D | 2026-12-26 | Installable PWA with Offline Scorecard Support

Added `manifest.webmanifest`, original `192x192` / `512x512` / `maskable` PNG icons, `InstallApp.tsx`, `offline.ts`, production-only SW registration in `main.tsx`, offline-disabled `<fieldset>` guards around predictions/chat/Ask/admin controls, and `preview.proxy` in `vite.config.ts`. Extended `client/public/sw.js` with bounded versioned shell caching (`krikbuzz-shell-*`) while preserving all Phase 10C `push` and `notificationclick` handlers and excluding all non-`GET`, cross-origin, `/api/*`, and `/ws*` requests.

### Precaching Bug Caught & Fixed
- Manual offline reload initially failed to serve `index-D4MEPIMX.css` because first-visit assets downloaded before SW activation. Added a build-aware `krikbuzzPrecache()` Vite plugin generating a SHA-256 `CACHE_VERSION` (`be21b4165ac6`) and precaching all emitted hashed `/assets/*` JS, CSS, and media files on `install`.

### Verification Results
- **Manual production offline reload (`http://localhost:4173`)**: Confirmed fully styled offline scorecard with stadium background, `Offline — Cached Scorecard` banner, cached timestamp, Cycle `254`, delivery `#12035`, automatic online reconnection and recovery into Cycle `255` with WebSocket `HTTP 101`, live updates, and `Install App` button visibility.
- **Browser subagent (`375×812`)**: Verified `Connected` state, zero console/CORS errors (with `CORS_ORIGIN` including `http://localhost:4173`), live updates (`#11910` → `#11919`), and `0` overflowing elements.
- **Automated tests**: `272` passing (`228` server across 15 files, `44` client across 10 files), both TypeScript checks, production builds, and `node --check` on `sw.js` passing.

### Known Limitations
- Actual OS-level PWA installation flow (`Install App` prompt completion) was not executed manually.
- Browser cache storage and `localStorage` were verified by code/static/unit checks; direct `page.evaluate` inspection was unavailable in the sandboxed browser tool.

## Phase 10E | 2026-12-26 | Voice Ask

Added native browser `SpeechRecognition` / `webkitSpeechRecognition` input in `client/src/Ask.tsx` (zero new dependencies, zero backend/schema changes) with single-session duplicate prevention, editable transcript review (never auto-submits), clear states (`ready`, `listening`, `processing`, `denied`, `unsupported`, `no-speech`, `error`), offline disabling, lifecycle cleanup on `hashchange` / `offline` / logout / unmount, and an online speech privacy disclosure.

### Verification Results
- **Manual browser screenshots**: Confirmed microphone control rendering, supported cricket question receiving a verified-facts answer, and unsupported question being safely rejected.
- **Automated tests**: `276` passing (`228` server across 15 files, `48` client across 10 files including 5 tests in `Ask.test.tsx`), both TypeScript checks, and both production builds passing.

### Known Limitations
- Browser speech recognition may misinterpret cricket terminology and depends on vendor-specific browser implementations and online speech services.
- Live hardware microphone permission-denied, no-speech, and mobile `375px` voice sessions were not manually exercised in this checkpoint.

## Phase 11 | 2026-12-26 | Final Integration & Competition Readiness Audit

Audited `main` at `6d30023` against M1–M7, bonuses 10A–10E, security, DB hygiene, and production readiness. Verdict: **CONDITIONALLY READY FOR DEPLOYMENT** (`276` passing tests, `0` prod vulnerabilities, `0` tracked secrets, `3` temporary `9G Temp Fan` accounts pending approved cleanup, and final Singapore backend + Vercel frontend deployment pending).

## Phase 11B.1 & 11B.2 | 2026-12-26 | Simulator Soak & Genuine AI Commentary Investigation

- **Controlled 3-min simulator soak (local Windows → Neon Singapore, `DEMO_TICK_MS=2000`, `50` WS clients, Redis disabled)**:
  - **Test A (AI/workers disabled)**: `84` contiguous deliveries (`seq 12684–12767`), `4,200/4,200` WS receipts, `0` Prisma errors, event-loop delay max `34.50 ms`, `4/83` gaps `> 3,000 ms` (max `6,297 ms`, cross-region RTT), readiness `35/36`.
  - **Test B (mocked AI + real quota, commentary, summary, push)**: `89` contiguous deliveries (`seq 12768–12856`), `4,450/4,450` WS receipts, `0` Prisma errors, event-loop delay max `34.41 ms`, `0/88` gaps `> 3,000 ms` (max `2,984 ms`), readiness `35/36`. Confirmed optional background workers (Phases 10A–10E) do not degrade event-loop delay or simulator cadence.
- **Controlled 5-min genuine Cloudflare AI commentary test (`DEMO_TICK_MS=2000`, `@cf/ibm-granite/granite-4.0-h-micro`, `30 s` bounded recovery)**:
  - New deliveries: `134/148` (**`90.5%`**) AI immediately (`3` fallback, `11` pending); `148/160` (**`92.5%`**) AI after 30 s recovery (`4` fallback, `8` pending).
  - Latency: commentary completion `min 1,406 / avg 3,198 / p50 2,268 / p95 9,876 / max 13,382 ms`; Cloudflare call `min 974 / avg 1,747 / p95 3,013 / max 6,209 ms`.
  - Quota delta: `+176` requests (`174` reported, `2` failures, `2` exhausted), `8,422` in / `450` out tokens, **`+18.1902` neurons** (`0.1045`/call). Historical backlog (`seq <= 13389`): `3,141` → `3,119` (`22` drained).
  - Confirmed `9/11` call errors were `AI quota unavailable` (40 RPM pressure at `2,000 ms` = `30` live + `8` recovery = `38` req/min). Keep **`DEMO_TICK_MS=2400`** in production (`33` req/min, `~3,763` neurons/day).
  - Confirmed all `4/4` new-delivery fallbacks were legal dot balls where Granite returned `"No Score"`, rejected by `validCall()`. Fixed in `e338dc1` (`fix: accept grounded no-score commentary for dot balls`) with regression tests in `server/tests/ai.test.ts`.

## Phase 16 | 2026-12-26 | Zero-Data-Loss Duplicate Index Optimization

- Verified exact redundancy via `pg_get_indexdef` and `EXPLAIN`: `Ball_matchId_seq_idx` (`1,240 KB`, `0` scans) == `Ball_matchId_seq_key` (`872 KB`, unique, valid); `InningsSummary_matchId_cycle_innings_idx` (`32 KB`) == `InningsSummary_matchId_cycle_innings_key` (`32 KB`, unique, valid).
- Validated migration `20261226020000_drop_redundant_indexes` and exact rollback SQL against an isolated empty Supabase PostgreSQL `17.12` instance (`aws-1-eu-west-1.pooler.supabase.com`) using synthetic fixtures only (`11 → 9 → 11` indexes, `P2002` enforced, zero data loss).
- Applied to production Neon with `SET LOCAL lock_timeout = '2s'` after verifying the local backup manifest (`C:\Users\mona\krikbuzz-live-backups\2026-12-26\db\backup-manifest.json`). All `5` migrations up to date; zero records deleted; `DEMO_TICK_MS=2000` unchanged.
- Post-migration 2-minute live monitor (`seq 23469..23537`): `69/69` live balls (`0` gaps, `0` errors), server `publishedAtMs` gaps `min 1,985 / avg 2,000 / max 2,015 ms` (`0/68 > 3,000 ms`), `9/9` readiness, `69/69` (`100%`) genuine AI commentary, `3/3` genuine AI innings summaries (`3` highlights each), replay `[23466, 23467, 23468]`, leaderboard `200` (`3` entries).
- Documented remaining hosting constraint: Neon free compute (`100 CU-hours/month` ≈ `16.7` days at `0.25 CU` continuous) and Railway trial credits (`$4.98`, `30` days displayed) are unaffected by index optimization; continuous hosting through Jan 31, 2027 is not guaranteed.

## Phase 15 | 2026-12-26 | Final Submission Backup, Manual Verification & Recovery Docs

- Recorded genuine user-reported manual production verification:
  - Windows wicket push notification received successfully.
  - Production Vercel PWA loaded offline with cached scoreboard, dark stadium styling, and timestamp, then recovered live scoring and WebSocket connectivity upon restoring internet.
  - Physical microphone Voice Ask input: user spoke `"What is score?"` and received grounded AI answer `"The score is 11/1."`
- Documented current hosting allowance & risk: Railway `$4.98` trial credits remaining (`30` days displayed); Neon `4.55 / 100` CU-hours consumed and `45.64 MB` / `1 GB` storage used; continuous hosting through January 31, 2027 is not yet guaranteed.
- Created local backups outside Git (`C:\Users\mona\krikbuzz-live-backups\2026-12-26\`) and added `docs/RECOVERY_GUIDE.md`.

## Phase 14 | 2026-12-26 | Final Quota Ceiling, Replay Timestamp Fix & Master Verification

- **Per-task AI concurrency fix (`f9fd8dc`)**: Replaced single shared `active` counter in `server/src/ai/generation.ts` with `{ commentary: 0, ask: 0, summary: 0 }` so continuous live commentary never starves innings summaries (`maxActive = 1`). Verified **`5/5` (`100%`)** naturally completed innings (Cycles `398–400`) produced genuine Cloudflare **`AI`** summaries with `3` accurate highlights (`0/115` `> 3,000 ms` ball gaps, `115/117` genuine commentary, Ask `200` `"ai"`, Analytics UI `AI SUMMARY` badge confirmed).
- **Shared cross-task Cloudflare daily quota ceiling**: Enforced atomic `sharedDailyUsage: 9500` neurons/day across `commentary` (`5,500`), `summary` (`2,000` neurons / `2,200` req/day), and `ask` (`500` neurons / `250` req/day) inside `AiQuotaState` `FOR UPDATE` lock in `server/src/ai/quota.ts`, reserving a `500`-neuron buffer under Cloudflare's official `10,000` free neurons/day cap (resets `00:00 UTC`).
- **Replay timestamp separation**: Updated `server/src/realtime/stream.ts` so replayed frames emit `replayed: true` and omit `publishedAtMs`, eliminating contamination of live publication interval and latency measurements.
- **Automated tests**: **`280/280` passing** (`232` server across 15 files, `48` client across 10 files), both typechecks and builds passing, **`0`** prod dependency vulnerabilities.

## Phase 13 | 2026-12-26 | Production Deployment & Acceptance Testing

- **Live deployments**: Backend on Railway Singapore (`https://krikbuzz-backend-production.up.railway.app`, deployment `d16fb748-09b7-4790-a29c-98e851ba363c`, `Node.js 22.24.0`, `1` replica, `REDIS_URL` unset, exact `CORS_ORIGIN=https://krikbuzz-live-dun-chi.vercel.app`). Frontend on Vercel Hobby (`https://krikbuzz-live-dun-chi.vercel.app`, deployment `dpl_2T3iTRNFDmmbx9qXX5ozVuYjo2x4`).
- **5-min 50-client public WSS load test** (`DEMO_TICK_MS=2000`, genuine Cloudflare AI): `161` contiguous deliveries (`seq 15983..16143`), `8,050/8,050` receipts (`0` missing/duplicate/unordered/errors), `5/5` mid-run reconnect & replay recovery, `firstReceiptIntervalsMs` `min 267 / avg 2,013 / p50 2,002 / p95 2,122 / p99 2,526 / max 5,165 ms` (`1/160 > 3,000 ms`), `26/27` readiness (`1` client-side `5,011 ms` timeout), `161/161` (`100%`) genuine AI commentary persisted.
- **Authenticated production verification** (`evaluator@krikbuzz-demo.invalid`): role escalation blocked (`FAN`), prediction lock `409`, valid prediction `201` settled (`+3` pts adjacent hit), duplicate `409`, normal chat `201`, abusive chat `422` (not persisted), grounded Ask `200` (`"ai"`), unsupported Ask refused, Cycle `330` Innings `1` summary (`3` highlights, honest `"fallback"`).
- **Empty `h1` check**: Confirmed `<h1 id="arena-title" className="sr-only">The Intelligent Cricket Arena</h1>` in `client/src/Arena.tsx` is intentionally screen-reader-only; no code change or redeploy needed.
- **Config files finalized**: Added `.railwayignore`, `.vercelignore`, and `vercel.json`; kept `.env.local` ignored in `.gitignore` without overriding `!.env.example`.

## Phase 12 | 2026-12-26 | Final Competition Documentation & DB Hygiene

- Executed approved atomic transactional cleanup deleting exactly `3` temporary `verify-9g-*@example.invalid` `FAN` accounts (`cmy3eppja0000et78x42b69g7`, `cmy3eppv10001et780s5nfuz0`, `cmy3epq190002et7822ln2qfm`) and their `4` `SCORED` predictions (`cmy3eptt80004et78ty9y98e5`, `cmy3famyl0001ettgdk3wqo7m`, `cmy3fancw0003ettgw5tutwb9`, `cmy3fanol0005ettgvuzij1kc`), verified `0` chats and `0` push subscriptions. No genuine users, match history, or pending commentary rows were modified.
- Windows PWA web app installation manually verified.
- Created root `README.md` and `ARCHITECTURE.md` with 7 Mermaid diagrams, verified metrics, honest limitations, and clear separation between implemented behavior and proposed 100k-fan scaling improvements.
- Updated `client/.env.example` (removed unused `VITE_WS_URL`), `docs/DATABASE_SCHEMA.md`, `docs/REQUIREMENTS_CHECKLIST.md`, and `docs/AI_USAGE_LOG.md`.
- Note: admin password was already rotated previously and was not rotated again. Deployment URLs remain placeholders until final hosting is established.
| 3383 | Wicket | 51 | 3 | 3569 |
| 3382 | Two Runs | 47 | 3 | 980 |
| 3388 | Six Runs | 47 | 3 | 855 |
| 3386 | Wide | 53 | 2 | 2003 |
| 3405 | Three Runs | 47 | 3 | 762 |
| 3481 | No-ball | 54 | 3 | 1213 |
| 3839, innings one ends | Six Runs | 47 | 3 | 1691 |
| 3840, innings two starts | Two Runs | 47 | 3 | 705 |

Selected sample totals 537 input and 31 output tokens. Median latency 980 ms, mean 1515 ms, maximum 3569 ms. At 1542 input and 10158 output neurons per million tokens, estimated cost is 0.103905 neurons/ball, roughly 1.86 million tokens or 3741 neurons/day before Ask and failures. The earlier synthetic 0.278448 would have used 10,024/day at this cadence. The new estimate assumes this sample mix and stable pricing. No balance or actual 24-hour consumption was observed. See SECURITY_NOTES.md for sources and process-local safeguards.

One synthetic score prompt returned 200 in 1046 ms. Compiled adapter verification returned validated AI source for a recorded four (717 ms, 47/3 tokens) and synthetic score (995 ms, 54/15). Phase 7B used Cloudflare only for real inference. No batching or secondary routing. The local server selects Cloudflare for both generation tasks. Public Gemini remains inactive.

### Reliability and limits

Two concurrent workers share a 32-item waiting queue. Post-commit listeners schedule work independently of sockets. Only whole event phrases matching the recorded outcome pass. Persistence changes only PENDING rows and only successful updates publish. A sweep every 15 seconds reads up to eight pending rows per match in the latest 32 sequences, plus deferred live work. Up to 64 failed writes retain generated text for a later database retry. One server process is assumed. Crash recovery may repeat an unfinished request or leave older history pending. No historical batch backfill.

The final node scripts/verify-chat.mjs run used mocked AI with real Neon and loopback sockets. All 50 clients received six ordered deliveries each and correct settlement while inference was held. The 300 ball receipts measured p50/p95/max 7.91/9.64/10.56 ms after publication. The 300 delayed commentary receipts measured 1583.45/2215.80/2216.38 ms, including the artificial hold. Verified stored annotations, replay after sequence three, chat isolation and history, with zero owned fixtures remaining. These are local test measurements.

M6 stays open for continuous genuine output. The compact calls are deliberately terse. Unsupported Ask language may be refused and even a factual paraphrase outside the accepted wording falls back. Manual browser, accessibility, sustained quota and public hosting checks are pending.

### Phase 7B follow-up | Ask HTTP verification

The running configuration selected Cloudflare. A pre-fix HTTP trace reproduced the local-only leader path and valid HTTP 200 provider responses that failed literal sentence matching. The revised Ask handler checks complete fact-specific sentence patterns, binds counts to their units and restores recorded leader names locally after validating anonymous wording. Fallback, refusal, sequence caching, timing and quota controls remain in place.

Final POST /api/matches/demo/ask checks returned five grounded AI answers and zero fallbacks. History confirmed score 18/0 at sequence 4184, leader K. Ravi on 19 and last delivery one run at 4185, zero wickets at 4186 and three sixes at 4187. All four rows had AI commentary. The earlier live pass refused weather and injected instructions. The sample does not guarantee every model phrasing will pass. Empty innings and match result responses still use local facts. No browser interaction was automated.

npm.cmd test passed 175 server and 27 client tests (202 total, up from 186). Both workspace type checks and production builds passed.
