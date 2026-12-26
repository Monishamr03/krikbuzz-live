# Krikbuzz Live — The Intelligent Cricket Arena

Real-time cricket match centre built for the **AccioJob India AI Open 2026 — Full Stack Developer Build**. It delivers ball-by-ball live scoring over native WebSockets, atomic next-over predictions with a live leaderboard, AI-moderated fan chat, grounded AI commentary, **Ask the Match**, and five bonus capabilities (**AI innings summaries**, **Redis Pub/Sub multi-instance scaling**, **Web Push wicket alerts**, **installable offline PWA**, and **Voice Ask**).

---

## Live Production URLs

- **Frontend (Vercel Hobby)**: [https://krikbuzz-live-dun-chi.vercel.app](https://krikbuzz-live-dun-chi.vercel.app)
- **Backend API & WebSocket (Railway Singapore)**: `https://krikbuzz-backend-production.up.railway.app`
- **Database**: Neon PostgreSQL (`ap-southeast-1`, Singapore)

> **Evaluator `FAN` Login (non-admin)**: `evaluator@krikbuzz-demo.invalid` / `KrikbuzzEval!2026` *(can test predictions, chat, leaderboard, and push alerts without admin privileges; no admin credentials are published)*.

---

## Problem Statement

Live sports apps often break under real-world conditions: reconnecting clients miss or duplicate events, AI providers stall the score feed or hallucinate statistics, concurrent prediction clicks cause double-scoring, and abusive chat leaks into live streams. **Krikbuzz Live** treats PostgreSQL as the single source of truth, decouples every AI workload from scoring, enforces strict grounding and honest fallback labels, and recovers cleanly from disconnections and restarts.

---

## Feature Highlights

### Mandatory Requirements (M1–M7)
- **M1 — Authentication & Roles**: Signup/login with `bcrypt` hashing and HS256 JWT (`jose`). Server-enforced `FAN` and `ADMIN` roles; client-supplied `role` values are ignored.
- **M2 — Persistent Live Feed**: Continuous `demo` match advancing across cycles with a monotonically increasing `seq` persisted in PostgreSQL via atomic transactions (wides, no-balls, wickets, legal-ball overs, run rate).
- **M3 — Native WebSocket Streaming**: `/ws?matchId=<id>&since=<seq>` with `REPLAYING` buffer, strict ascending replay before live events, heartbeat ping/pong, and automatic reconnection.
- **M4 — Next-Over Predictions & Leaderboard**: `0-5`, `6-10`, and `11+` buckets locked atomically when an over begins, unique per `(matchId, cycle, userId, innings, over)`, auto-scored on the 6th legal ball (`10` exact / `3` adjacent / `0` miss), and live leaderboard updates.
- **M5 — Moderated Fan Chat**: Persisted match-specific chat, `5 messages / 10 seconds` rate limit, local abuse filter + AI moderation, HTTP `422` for blocked messages (never stored or broadcast), and fail-closed `503` when moderation is unavailable.
- **M6 — Grounded AI**: Asynchronous per-ball commentary (never blocks scoring) and grounded **Ask the Match** with strict fact verification, honest `"ai"` vs `"fallback"` labeling, timeouts, and durable PostgreSQL quota accounting.
- **M7 — Broadcast UI & Quality**: Mobile-first responsive dark stadium UI, `375px` layout hygiene, keyboard accessibility, ARIA live regions, loading/empty/error states, and clear connection status indicators.

### Bonus Features (Phases 10A–10E)
- **10A — AI Innings Summary**: Constrained structured candidate selection (AI selects & ranks 3 unique highlight IDs + template style; server renders all numbers, names, and match outcomes deterministically) with separate quota budget and bounded restart reconciliation.
- **10B — Redis Pub/Sub Scaling**: Optional TLS Redis Pub/Sub adapter (`REDIS_URL`) distributing ball, commentary, leaderboard, chat, and summary events across backend instances with single-writer topology (`ENABLE_SIMULATOR=true|false`) and automatic PostgreSQL replay on subscriber reconnect.
- **10C — Web Push Wicket Alerts**: Standard Web Push + VAPID (`web-push`), SSRF-safe HTTPS endpoint allowlist, shared-endpoint deduplication, and automatic `404`/`410` pruning.
- **10D — Installable PWA & Offline Scorecard**: Web app manifest, original `192`/`512`/`maskable` icons, build-generated hashed asset precaching in `sw.js`, cycle-consistent public offline snapshot, offline-disabled interactive controls, and auto-reconnection.
- **10E — Voice Ask**: Native browser `SpeechRecognition` / `webkitSpeechRecognition` populating the editable Ask input (never auto-submits, no audio/transcript persistence, offline/navigation/logout/unmount cleanup).

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, Vite 7, TypeScript (strict), Tailwind CSS 4 |
| Backend | Node.js (20+, verified on 22), Express 5, TypeScript (strict), native `ws` |
| Database | PostgreSQL (Neon Singapore), Prisma ORM 6.19.3 |
| Auth & Security | `bcrypt`, `jose` (HS256 JWT), `zod`, `express-rate-limit` |
| AI | Cloudflare Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`), Groq moderation, optional Gemini Ask |
| Optional Realtime | Official `redis` client (TLS `rediss://` Pub/Sub) |
| Web Push | `web-push` (VAPID) |
| Testing | Vitest 5, Supertest |

---

## Local Setup

### Prerequisites
- Node.js `>= 20` (Node 22 recommended for production parity)
- PostgreSQL database URL (e.g., Neon Singapore free tier)

> **Windows PowerShell Note**: Default ExecutionPolicy blocks `npm.ps1`. Use `npm.cmd` and `npx.cmd` in PowerShell.

### 1. Install Dependencies
```bash
# macOS / Linux
npm install

# Windows PowerShell
npm.cmd install
```

### 2. Configure Environment Variables
Copy the safe templates (never commit real `.env` files):
```bash
cp server/.env.example server/.env
cp client/.env.example client/.env
```
Fill in `DATABASE_URL`, `DIRECT_URL`, and a random 32+ byte `JWT_SECRET` in `server/.env`. Leave AI, Redis, and VAPID variables disabled for a zero-quota local run.

### 3. Generate Prisma Client & Apply Migrations
```bash
npm run db:generate          # or npm.cmd on Windows
npm run db:migrate:deploy
```

### 4. Seed Demo Match (Optional New DB)
Set `SEED_ADMIN_PASSWORD` and `SEED_FAN_PASSWORD` in `server/.env` (strong non-default passwords; never hardcoded), then run:
```bash
npm run db:seed
```

---

## Commands

| Task | Command (use `npm.cmd` on Windows) |
| --- | --- |
| Run backend + frontend (dev) | `npm run dev` |
| Run backend only (dev) | `npm run dev:server` |
| Run frontend only (dev) | `npm run dev:client` |
| Run all automated tests | `npm test` |
| Typecheck both workspaces | `npm run typecheck` |
| Production build (both) | `npm run build` |
| Start compiled backend | `npm run start --workspace=server` |
| Preview built frontend (`:4173`) | `npm run preview --workspace=client` |
| 50-client WS load test | `npm run load:ws` |
| 2-instance Redis harness | `node server/scripts/verify-two-instance.mjs` *(from `server/`, requires `REDIS_URL`)* |

---

## Environment Variables

### Server (`server/.env`)
See [server/.env.example](server/.env.example) for full details:
- **Runtime**: `NODE_ENV`, `PORT` (`4000`), `CORS_ORIGIN`, `TRUST_PROXY`, `DEMO_TICK_MS` (`2400`)
- **Database**: `DATABASE_URL` (pooled), `DIRECT_URL` (direct for migrations)
- **Auth**: `JWT_SECRET` (32+ random bytes in production), `JWT_EXPIRES_IN` (`7d`)
- **AI**: `AI_PROVIDER` (`none`|`groq`|`gemini`), `COMMENTARY_PROVIDER` (`disabled`|`cloudflare`), `ASK_AI_PROVIDER` (`disabled`|`cloudflare`|`gemini`), `SUMMARY_PROVIDER` (`disabled`|`cloudflare`|`gemini`), provider keys/models, `MODERATION_REQUESTS_PER_MINUTE`, `MODERATION_REQUESTS_PER_DAY`
- **Multi-instance (optional)**: `REDIS_URL` (leave unset for single-instance mode), `ENABLE_SIMULATOR` (`true` on exactly one writer), `INSTANCE_ID`
- **Web Push (optional)**: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`mailto:...` or `https://...`)

### Client (`client/.env`)
See [client/.env.example](client/.env.example):
- `VITE_API_URL` (e.g., `http://localhost:4000` in dev; backend HTTPS origin in production). WebSocket URL is derived automatically from `VITE_API_URL` (`ws://` or `wss://` + `/ws`).

---

## API & WebSocket Overview

Full schemas are documented in [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md).

- `GET /api/health` → `{"status":"ok"}`
- `GET /api/ready` → `200 {"status":"ready"}` / `503 {"status":"not_ready"}` (checks DB, simulator freshness, and Redis when enabled)
- `POST /api/auth/signup` · `POST /api/auth/login` · `GET /api/auth/me`
- `GET /api/matches` · `GET /api/matches/:id/balls?since=<seq>` · `POST /api/matches/:id/simulate` *(Admin; `409 READ_ONLY_REPLICA` on read-only replicas)*
- `POST /api/matches/:id/predictions` · `GET /api/matches/:id/predictions/me` · `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` · `GET /api/matches/:id/chat?limit=50`
- `POST /api/matches/:id/ask`
- `GET /api/matches/:id/summaries?cycle=<n>`
- `GET /api/push/config` · `GET /api/push/matches/:id/status` · `POST /api/push/matches/:id/subscribe` · `POST /api/push/matches/:id/unsubscribe`
- WebSocket: `/ws?matchId=<id>&since=<seq>` (emits `ball`, `commentary`, `leaderboard`, `chat`, `summary`, and `match_state` events)

---

## Evaluator Testing Guide

1. Open the Match Centre (no login required to watch live scores, commentary, run progression, innings summaries, leaderboard, and **Ask the Match**).
2. Sign up as a fan via **Log in → Sign up** (never attempt to self-assign `ADMIN`; server ignores client-sent roles).
3. Submit a next-over prediction (`0-5`, `6-10`, `11+`) before the over starts and watch it settle automatically on the 6th legal ball.
4. Send a normal fan chat message and verify abuse is blocked with HTTP `422` (never broadcast).
5. Ask a match question (e.g., *"Current run rate?"*) and an unsupported question (e.g., *"Weather tomorrow?"*) via typing or **Voice Ask**.
6. Disconnect network (DevTools → Offline) and reload the **production build** (`npm run preview --workspace=client`) to verify the cached scorecard banner and automatic reconnection.

---

## AI Grounding, Moderation & Quotas

- **Provider abstraction**: Commentary, Ask, and Innings Summary run behind a shared `AiProvider` / `generation()` layer; Groq moderation runs independently and fails closed (`503` if unavailable, `422` if blocked).
- **Zero fabricated stats**: Commentary accepts strict short event calls; Ask answers only verified patterns and re-checks wording; Innings Summary uses constrained candidate selection where the AI ranks 3 unique highlight IDs and the server renders all numbers, player names, and match outcomes deterministically.
- **Honest labeling**: Every AI output is tagged `"ai"`; local deterministic text is always tagged `"fallback"`.
- **Persistent quotas**: Daily/minute limits live in PostgreSQL (`AiQuotaState`, `AiQuotaDay`) with a **shared cross-task Cloudflare daily ceiling (`9,500` neurons/day, leaving a `500`-neuron safety reserve under the `10,000` free tier)** plus per-task caps: commentary (`5,500` neurons/day), Summary (`2,000` neurons/day, `2,200` req/day), and Ask (`500` neurons/day, `250` req/day).

---

## Verified Test & Benchmark Results

- **Automated tests** (`npm.cmd test`): **280 passing** (`232` server across 15 files, `48` client across 10 files).
- **TypeScript & production builds**: `0` errors across server and client.
- **Production dependency audit** (`npm.cmd audit --omit=dev --omit=optional`): **`0` vulnerabilities**.
- **10-minute public production acceptance test** (`e778252`, `50` uninterrupted live `wss://` clients + `5` separate reconnect clients, `DEMO_TICK_MS=2000`, genuine Cloudflare AI enabled):
  - `308` contiguous deliveries (`seq 16935..17242`), `0` gaps, **`15,400 / 15,400`** live receipts (`0` missing, `0` duplicates, `0` out-of-order, `0` errors).
  - Reconnect drill (`5` clients disconnected `10 s` at `seq 17094`): `5/5` reconnected and recovered with `0` gaps and `0` duplicates.
  - Server `publishedAtMs` intervals (`307`): `avg 1,978 ms`, **`p50 2,000 ms`**, **`p95 2,014 ms`**, **`p99 2,019 ms`**, **`max 2,187 ms`** (**`0/307 > 3,000 ms`**).
  - Live first-receipt intervals (`307`): `min 1,267 ms`, `avg 2,001 ms`, `p95 2,040 ms`, **`max 2,484 ms`** (**`0/307 > 3,000 ms`**).
  - One-way latency estimate (`X-Server-Time-Ms`, `±39–44 ms` uncertainty): **`p50 48 ms`**, **`p95 113 ms`**, **`p99 406 ms`**, `max 1,880 ms` (`7/15,400` or `0.045%` `> 1,000 ms`).
  - Readiness (`/api/ready`): **`52/52` (`100%`)** returned `200 ready`.
  - Genuine Cloudflare AI commentary: **`307/308` (`99.7%`)** persisted (`1` honest fallback, `0` pending).
- **Live AI Innings Summary verification** (`f9fd8dc`, per-task concurrency fix):
  - **`5/5` (`100%`)** naturally completed innings (Cycles `398–400`) produced genuine Cloudflare **`AI`** summaries with `3` unique, factually accurate highlights (`0` fallbacks, `0` interference with `115/117` live AI commentary or `0/115` `> 3,000 ms` ball intervals).
  - Live `#analytics` view verified rendering **`AI SUMMARY`** badge with `0` console errors or overflow.
- **Authenticated production feature check** (`evaluator@krikbuzz-demo.invalid`): signup role-escalation blocked (`FAN`), login/`me` `200`, unauth `401`, prediction locking `409`, valid prediction `201` → settled (`+3` pts adjacent hit on leaderboard), duplicate `409`, normal chat `201`, abusive chat `422` (not persisted/broadcast), grounded Ask `200` (`"ai"`), unsupported Ask refused (`200`), Cycle `330` Innings `1` summary (`3` highlights, honest `"fallback"`).
- **Upstash TLS Redis Singapore 2-instance verification** (`25 s`, `2` processes, `50` WS clients, AI disabled): `550/550` ball receipts, `0` missing/duplicate/unordered; synthetic 5-event propagation `110–131 ms`; real Neon replay verified.
- **Manual end-to-end hardware & OS verification (completed on production)**:
  - **Windows wicket push notification**: Received successfully on desktop.
  - **Production PWA offline reload**: Loaded offline with cached scoreboard, full dark stadium styling, and last synchronized timestamp; live scoring and WebSocket connectivity recovered automatically after restoring internet.
  - **Voice Ask (physical microphone)**: User spoke *"What is score?"* and received the grounded AI answer *"The score is 11/1."*

---

## Known Limitations & Trade-Offs

- **Continuous AI commentary coverage**: Not demonstrated for 24/7 genuine AI output across every ball; free-tier quotas and transient provider errors fall back honestly to deterministic templates.
- **Production simulator cadence**: Guaranteed sub-3-second publication depends on co-locating the backend in Singapore with Neon Singapore (cross-region local runs from India experienced occasional RTT spikes).
- **Public WebSocket receipt latency**: Measured client receipt over public `wss://` was not clock-synchronized end-to-end; loopback tests measured `<= 6 ms` max receipt latency.
- **Push desktop display**: FCM `HTTP 201` acceptance and Windows desktop wicket notification receipt are verified manually; click navigation across all browsers/OS variants remains unverified.
- **Multi-instance Redis**: Single-writer topology with **no automatic leader election** and **per-process rate limiting** (no distributed rate limiter). Upstash free tier (`500k` commands/month) is sufficient for testing, not continuous 24/7 `2400 ms` publishing.
- **Summary reconciliation**: Missing-job startup reconciliation checks only the current and immediately preceding cycle.
- **Voice Ask**: Relies on browser vendor speech services and may misrecognize cricket terminology.
- **100k concurrent fans**: Not load-tested; scaling roadmap is documented in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Deployment (Live)

- **Frontend (Vercel Hobby)**: [https://krikbuzz-live-dun-chi.vercel.app](https://krikbuzz-live-dun-chi.vercel.app) (`framework: vite`, `installCommand: npm ci`, `buildCommand: npm run build --workspace=client`, `outputDirectory: client/dist`, `VITE_API_URL=https://krikbuzz-backend-production.up.railway.app`)
- **Backend (Railway Singapore)**: `https://krikbuzz-backend-production.up.railway.app` (single replica, `asia-southeast1-eqsg3a`, `ENABLE_SIMULATOR=true`, `REDIS_URL` unset, `NODE_ENV=production`, `CORS_ORIGIN=https://krikbuzz-live-dun-chi.vercel.app`)
- **Database**: Neon PostgreSQL (`ap-southeast-1`)
- **Zero-data-loss duplicate-index optimization (`20261226020000_drop_redundant_indexes`)**:
  - Dropped proven duplicate non-unique indexes `Ball_matchId_seq_idx` (`1,240 KB`, `0` scans) and `InningsSummary_matchId_cycle_innings_idx` (`32 KB`), retaining valid unique indexes `Ball_matchId_seq_key` and `InningsSummary_matchId_cycle_innings_key`.
  - Validated first on isolated Supabase PostgreSQL (`17.12`, synthetic fixtures + rollback test) before applying to production Neon with `SET LOCAL lock_timeout = '2s'`.
  - Post-migration 2-minute live monitor (`seq 23469..23537`): `69/69` live balls (`0` gaps, `0` errors), server `publishedAtMs` gaps `min 1,985 / avg 2,000 / max 2,015 ms` (`0/68 > 3,000 ms`), `9/9` readiness, `69/69` (`100%`) genuine AI commentary, `3/3` genuine AI summaries (`3` highlights each), replay `[23466, 23467, 23468]`, leaderboard `200` (`3` entries).
- **Hosting usage & continuity risk**:
  - **Railway**: `$4.98` trial credits remaining (`30` days displayed).
  - **Neon**: `4.55 / 100` CU-hours consumed, `45.64 MB` database storage used (`1 GB` storage allowance).
  - **Continuous hosting through January 31, 2027 is not yet guaranteed**; monitor Railway trial credits and Neon CU-hours before judging. See [docs/RECOVERY_GUIDE.md](docs/RECOVERY_GUIDE.md) for backup restoration and rollback procedures.

---

## AI Assistance Disclosure

AI coding assistants were used during development and review. All decisions, experiments, real measurements, and limitations are logged transparently in [docs/AI_USAGE_LOG.md](docs/AI_USAGE_LOG.md).
