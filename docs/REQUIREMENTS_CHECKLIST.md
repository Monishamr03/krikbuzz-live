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
- [~] Generates at least one delivery every 3 seconds automatically
- [x] Loops continuously across cycles (`cycle` increments; `lastSeq` never resets)
- [x] Every delivery persisted in PostgreSQL with strictly increasing `seq`
- [x] Accurate runs, wickets, legal-ball overs (`X.Y`), and run rate (guarded against division by zero)
- [x] Correct wide handling (+1 extra + runs, does NOT increment legal ball count)
- [x] Correct no-ball handling (+1 extra + batter runs, does NOT increment legal ball count)
- [x] Match state and `lastSeq` survive server restart
- [x] Unit tests for `cricketMath` (normal runs, wickets, wides, no-balls, over completion, innings switch, cycle loop)

Neon sequences 1–81 and 175–209 met the three-second cadence internally. One 5,619 ms gap between 174 and 175 occurred during development reload testing. See [measured results and verification limits](AI_USAGE_LOG.md). Public dashboard polling is temporary.

## M3 — Realtime WebSocket
- [ ] Native WebSocket server using `ws` at `/ws?matchId=<id>&since=<seq>`
- [ ] Every delivery message includes `{"type":"ball","seq":<increasing integer>, ...}`
- [ ] Broadcast latency < 1 second from commit to client receipt (measured, not guessed)
- [ ] Supports ≥ 50 simultaneous WebSocket clients (verified via real load test script)
- [ ] Reconnects using client's `lastSeq`
- [ ] Replays all missed deliveries in strict ascending order before live events
- [ ] Zero duplicate events and zero replay race conditions (`REPLAYING` buffer + `lastSentSeq` guard)
- [ ] Heartbeat ping/pong cleans up dropped connections
- [ ] Automated WS integration test: disconnect → emit balls → reconnect with `since` → verify exact order, no gaps, no duplicates
- [ ] Load test script simulating 50+ concurrent clients recording actual latency & drop rate

## M4 — Predictions & Leaderboard
- [ ] Buckets supported: `0-5`, `6-10`, `11+`
- [ ] `POST /api/matches/:id/predictions` accepts `{innings, over, bucket}`
- [ ] Locks predictions when the over begins (atomic transaction check)
- [ ] One prediction per fan per over enforced at DB level (`@@unique([matchId, cycle, userId, innings, over])`)
- [ ] Safe under concurrent duplicate requests (returns clean `409 Conflict`)
- [ ] Unique across demo match cycles (same fan can predict same over in Cycle 2)
- [ ] Scoring: `10` exact bucket, `3` adjacent bucket, `0` otherwise
- [ ] Automatic over scoring when 6th legal ball commits (no double-scoring)
- [ ] Realtime leaderboard updates pushed over WebSocket + `GET /api/matches/:id/leaderboard`
- [ ] Unit + integration tests for bucket scoring, lock boundary, concurrent duplicates, and cycle rollover

## M5 — Fan Chat
- [ ] `POST /api/matches/:id/chat` accepts `{text}`
- [ ] Realtime match-specific broadcast via WebSocket
- [ ] Approved messages persisted in PostgreSQL (`GET /api/matches/:id/chat` for history)
- [ ] Rate limit of **5 messages per 10 seconds** (`429` + `Retry-After`)
- [ ] Fast local filter + AI moderation via `AiProvider`
- [ ] Abusive messages return HTTP **`422`**
- [ ] Blocked messages are **never** broadcast over WebSocket
- [ ] Automated tests for normal chat, rate limit trigger on 6th message in 10s, abusive message returning `422` and zero WS broadcast

## M6 — Artificial Intelligence
- [ ] Provider-independent `AiProvider` interface (`gemini` / `groq` / `disabled`)
- [ ] One-line AI commentary generated for every delivery from verified ball JSON only
- [ ] Commentary runs asynchronously and **never** blocks ball persistence or live WebSocket broadcast
- [ ] `POST /api/matches/:id/ask` accepts `{question}` and returns `{"answer":"..."}`
- [ ] Ask the Match reads only stored DB match data (no invented statistics)
- [ ] Refuses unsupported / off-topic questions clearly
- [ ] Safe timeouts (`AbortController`) and graceful handling of HTTP 429 / provider downtime
- [ ] Honest labeling: fallback template text is marked `source: "fallback"` and **never** presented as AI output
- [ ] Tests verifying non-blocking commentary on AI failure/timeout, fallback labeling, and Ask refusal/grounding

## M7 — Product Quality & UI
- [ ] Original editorial cricket broadcast UI (no generic AI dashboard, no purple gradients, no glassmorphism spam, no Cricbuzz clone)
- [ ] Mobile-first responsive layout (clean on 375px phone, tablet, and desktop)
- [ ] Loading states (skeletons/spinners while fetching)
- [ ] Empty states (no predictions yet, no chat messages yet, no balls yet)
- [ ] Error states (inline form errors, failed API feedback, retry actions)
- [ ] Keyboard accessibility (tab order, focus rings, Enter submit, semantic buttons/forms)
- [ ] Screen-reader basics (`aria-live` for score/wicket updates, labels, roles, contrast)
- [ ] Clear connection / reconnecting / offline indicators (with current `lastSeq` status when reconnecting)
- [ ] Meaningful subtle wicket and boundary visual cues (no excessive animation)

## Required Documentation & Engineering Standards
- [ ] `AGENTS.md` (done — foundation)
- [ ] `.gitignore` (done — foundation)
- [ ] `docs/DATABASE_SCHEMA.md` (done — foundation)
- [ ] `docs/API_CONTRACTS.md` (done — foundation)
- [ ] `docs/REQUIREMENTS_CHECKLIST.md` (done — foundation)
- [ ] `docs/IMPLEMENTATION_PLAN.md` (done — foundation)
- [ ] `docs/SCHEDULE.md` (done — foundation)
- [ ] `README.md` (overview, setup, env vars, test logins, feature status, test instructions, AI usage log)
- [ ] `ARCHITECTURE.md` (diagram, data model, API design, reconnection, AI grounding, security, scaling trade-offs)
- [ ] `server/.env.example` & `client/.env.example` (no real secrets!)
- [x] Strict TypeScript passes (`tsc --noEmit`) for server & client
- [ ] Production frontend deployed on Vercel + persistent Node.js backend + managed Postgres

## Optional Features (Only After M1–M7 Are Verified)
- [ ] Redis pub/sub across two WebSocket instances
- [ ] AI innings summary with three highlights
- [ ] Push notifications for wickets
- [ ] PWA with offline scorecard
- [ ] Voice Ask the Match
