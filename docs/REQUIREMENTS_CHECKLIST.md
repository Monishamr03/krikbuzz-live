# Requirements Checklist — Krikbuzz Live (M1–M7)

Status legend: `[ ]` Pending · `[~]` In Progress · `[x]` Verified with real test output

---

## M1 — Authentication
- [x] `POST /api/auth/signup` accepts `{email, password, name}` and returns `{token, user}`
- [x] `POST /api/auth/login` accepts `{email, password}` and returns `{token, user}`
- [x] Passwords hashed with `bcrypt` (never stored or returned in plaintext)
- [x] Bearer JWT verification middleware on protected routes
- [x] `FAN` and `ADMIN` roles enforced strictly on the server
- [x] Users cannot assign themselves `ADMIN` (client-supplied `role` ignored on signup)
- [x] `POST /api/matches/:id/simulate` returns `401` if unauthenticated and `403` for `FAN`
- [x] Automated Supertest tests covering signup, login, bad password, duplicate email, role escalation attempt, and admin-only route guard

- [x] Live Neon signup, bcrypt comparison, login, session restoration and duplicate email enforcement (Prisma P2002 and HTTP 409). Temporary account removed and absence verified.

Automated tests use isolated Prisma doubles. Phase 3 now tests the real admin simulation route with an isolated Prisma substitute. See [Phase 2 evidence](AI_USAGE_LOG.md).

## M2 — Live Feed
- [x] Always-live demo match seeded with exact ID `demo`
- [x] Generated a delivery within 3 seconds for all 31 intervals in the Phase 4 production-mode run
- [x] Loops continuously across cycles (`cycle` increments; `lastSeq` never resets)
- [x] Every delivery persisted in PostgreSQL with strictly increasing `seq`
- [x] Accurate runs, wickets, legal-ball overs (`X.Y`), and run rate (guarded against division by zero)
- [x] Correct wide handling (+1 extra + runs, does NOT increment legal ball count)
- [x] Correct no-ball handling (+1 extra + batter runs, does NOT increment legal ball count)
- [x] Match state and `lastSeq` survive server restart
- [x] Unit tests for `cricketMath` (normal runs, wickets, wides, no-balls, over completion, innings switch, cycle loop)

Neon sequences 1–81 and 175–209 met the three-second cadence internally. One 5,619 ms gap between 174 and 175 occurred during development reload testing. See [measured results and verification limits](AI_USAGE_LOG.md). Phase 4 replaced polling. Sequences 708–739 had a maximum publication gap of 2,072.300 ms.

## M3 — Realtime WebSocket
- [x] Native WebSocket server using `ws` at `/ws?matchId=<id>&since=<seq>`
- [x] Every delivery message includes `{"type":"ball","seq":<increasing integer>, ...}`
- [x] Broadcast latency < 1 second from post-commit publication to local client receipt (measured, not guessed)
- [x] Supports ≥ 50 simultaneous WebSocket clients (verified via real load test script)
- [x] Reconnects using client's `lastSeq`
- [x] Replays all missed deliveries in strict ascending order before live events
- [x] No duplicates or gaps observed in tested replay races (`REPLAYING` buffer + `lastSentSeq` guard)
- [x] Heartbeat ping/pong cleans up dropped connections
- [x] Automated WS integration test: disconnect → emit balls → reconnect with `since` → verify exact order, no gaps, no duplicates
- [x] Load test script simulating 50+ concurrent clients recording actual latency & drop rate

Phase 4 measured 50 loopback clients and 1,600 receipts with a maximum latency of 88.944 ms. See [test scope and timing](AI_USAGE_LOG.md).

## M4 — Predictions & Leaderboard
- [x] Buckets supported: `0-5`, `6-10`, `11+`
- [x] `POST /api/matches/:id/predictions` accepts `{innings, over, bucket}`
- [x] Locks predictions when the over begins (atomic transaction check)
- [x] One prediction per fan per over enforced at DB level (`@@unique([matchId, cycle, userId, innings, over])`)
- [x] Safe under concurrent duplicate requests (returns clean `409 Conflict`)
- [x] Unique across demo match cycles (same fan can predict same over in Cycle 2)
- [x] Scoring: `10` exact bucket, `3` adjacent bucket, `0` otherwise
- [x] Automatic over scoring when 6th legal ball commits (no double-scoring)
- [x] Realtime leaderboard updates pushed over WebSocket + `GET /api/matches/:id/leaderboard`
- [x] Unit + integration tests for bucket scoring, lock boundary, concurrent duplicates, and cycle rollover

Phase 5 evidence is in [AI_USAGE_LOG.md](AI_USAGE_LOG.md). The controlled Neon check used temporary fixtures, two cycles and 50 local WebSocket clients. Incomplete overs are excluded from scores. Manual browser verification remains pending.

## M5 — Fan Chat

Phase 6 verified with real Neon and native sockets using mocked AI decisions. Live model quality, account quota and manual browser checks remain unverified. See [verification notes](AI_USAGE_LOG.md).
- [x] `POST /api/matches/:id/chat` accepts `{text}`
- [x] Realtime match-specific broadcast via WebSocket
- [x] Approved messages persisted in PostgreSQL (`GET /api/matches/:id/chat` for history)
- [x] Rate limit of **5 messages per 10 seconds** (`429` + `Retry-After`)
- [x] Fast local filter + AI moderation via `AiProvider`
- [x] Abusive messages return HTTP **`422`**
- [x] Blocked messages are **never** broadcast over WebSocket
- [x] Automated tests for normal chat, rate limit trigger on 6th message in 10s, abusive message returning `422` and zero WS broadcast

## M6 — Artificial Intelligence
- [x] Provider-independent `AiProvider` interface (`cloudflare` / `gemini` / `groq` / `disabled`)
- [ ] One-line AI commentary generated for every delivery from verified ball JSON only
- [x] Commentary runs asynchronously and **never** blocks ball persistence or live WebSocket broadcast
- [x] `POST /api/matches/:id/ask` accepts `{question}` and returns `{"answer":"..."}`
- [x] Ask the Match reads only stored DB match data (no invented statistics)
- [x] Refuses unsupported / off-topic questions clearly
- [x] Safe timeouts (`AbortController`) and graceful handling of HTTP 429 / provider downtime
- [x] Honest labeling: fallback template text is marked `source: "fallback"` and **never** presented as AI output
- [x] Tests verifying non-blocking commentary on AI failure/timeout, fallback labeling, and Ask refusal/grounding

Phase 7B has bounded real-provider checks, automated grounding checks and controlled WebSocket verification. A full day of successful, factual model output for every ball has not been demonstrated. Browser checks and public deployment eligibility are still pending. See AI_USAGE_LOG.md.

## M7 — Product Quality & UI
- [ ] Original editorial cricket broadcast UI (no generic AI dashboard, no purple gradients, no glassmorphism spam, no Cricbuzz clone)
- [ ] Mobile-first responsive layout (clean on 375px phone, tablet, and desktop)
- [ ] Loading states (skeletons/spinners while fetching)
- [ ] Empty states (no predictions yet, no chat messages yet, no balls yet)
- [ ] Error states (inline form errors, failed API feedback, retry actions)
- [ ] Keyboard accessibility (tab order, focus rings, Enter submit, semantic buttons/forms)
- [ ] Screen-reader basics (`aria-live` for score/wicket updates, labels, roles, contrast)
- [~] Clear connection / reconnecting / offline indicators (with current `lastSeq` status when reconnecting). Client logic tested. Browser and screen-reader checks pending.
- [ ] Meaningful subtle wicket and boundary visual cues (no excessive animation)

## Required Documentation & Engineering Standards
- [x] `AGENTS.md` (done — foundation)
- [x] `.gitignore` (done — foundation)
- [x] `docs/DATABASE_SCHEMA.md` (updated with Phase 7B–10C tables)
- [x] `docs/API_CONTRACTS.md` (updated through Phase 10E)
- [x] `docs/REQUIREMENTS_CHECKLIST.md` (updated through Phase 12)
- [x] `docs/IMPLEMENTATION_PLAN.md` (done — foundation)
- [x] `docs/SCHEDULE.md` (done — foundation)
- [x] `README.md` (overview, setup, env vars, evaluator guide, AI disclosure, verified metrics, limitations)
- [x] `ARCHITECTURE.md` (Mermaid diagrams, concurrency, recovery, security, PWA, 100k scaling roadmap)
- [x] `server/.env.example` & `client/.env.example` (no real secrets)
- [x] Strict TypeScript passes (`tsc --noEmit`) for server & client
- [x] Production frontend deployed on Vercel (`https://krikbuzz-live-dun-chi.vercel.app`) + persistent Node.js backend on Railway Singapore (`https://krikbuzz-backend-production.up.railway.app`) + managed Neon PostgreSQL (`ap-southeast-1`, 5 migrations applied incl. `20261226020000_drop_redundant_indexes`; continuous hosting through Jan 31, 2027 is not guaranteed due to Railway trial credits and Neon CU-hours)

## Optional Features (Only After M1–M7 Are Verified)
- [x] Redis pub/sub across two WebSocket instances (Phase 10B: official `redis` TLS Pub/Sub adapter, separate pub/sub clients, single-writer `ENABLE_SIMULATOR` guard with `409 READ_ONLY_REPLICA`, loop prevention, dedupe, `onReconnect` Postgres replay, truthful `/api/ready` Redis check, verified against real Upstash TLS Redis Singapore)
- [x] AI innings summary with three highlights (Phase 10A: constrained structured candidate selection + deterministic rendering, additive `InningsSummary` model/migration, separate bounded quota budget, bounded crash-window reconciliation, `GET /api/matches/:id/summaries`, real-time WS `summary` updates, Match Centre & Analytics UI)
- [x] Push notifications for wickets (Phase 10C: standard Web Push + VAPID, additive `PushSubscription` migration applied to Neon, SSRF HTTPS allowlist without localhost exception, shared-endpoint dedupe, `404`/`410` pruning, browser subscribe/unsubscribe verified, 3 genuine FCM `HTTP 201` responses in `656–753 ms`; Windows wicket push notification manually verified received successfully)
- [x] PWA with offline scorecard (Phase 10D: manifest, 192/512/maskable icons, build-generated hashed precache manifest in `sw.js`, offline scorecard banner + last sync timestamp + cycle/seq consistency, offline-disabled predictions/chat/Ask/admin controls; Windows web app installation and production Vercel offline reload with cached scoreboard/styling/timestamp plus automatic live WebSocket recovery manually verified)
- [x] Voice Ask the Match (Phase 10E: native browser `SpeechRecognition` / `webkitSpeechRecognition`, editable transcript review, single-session guard, offline/navigation/logout/unmount cleanup, privacy disclosure; physical microphone input verified manually — user spoke *"What is score?"* and received grounded AI answer *"The score is 11/1."*; browser speech misrecognition of cricket terminology remains a vendor limitation)
