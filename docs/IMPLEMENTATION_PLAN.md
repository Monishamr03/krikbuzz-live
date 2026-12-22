# Implementation Plan — Krikbuzz Live

> **Status:** Foundation complete — **awaiting user approval before installing packages or writing application code.**

---

## 1. Environment Check Results (Verified)

| Tool / Item | Observed Value | Notes |
| --- | --- | --- |
| Workspace | `C:\Users\mona\Documents\krikbuzz-live` | Empty except `.git` |
| Git | `2.56.1.windows.2` | Fresh repo on `master`, no commits, no remote |
| Node.js | `v26.15.1` | Very new — see **Risk #1** below |
| npm | `11.21.3` via `npm.cmd` | `npm.ps1` blocked by default PowerShell ExecutionPolicy (`Restricted`) |
| `psql` / `docker` | Not found in PATH | Need local Postgres install, Docker, or free cloud Postgres dev DB (see **Risk #2**) |

---

## 2. Proposed Folder Structure (Explained Simply)

We use a lightweight **npm workspaces** layout — one repo holding two small apps (`server/` and `client/`), with no complex monorepo build tools like Turborepo or Nx.

```text
krikbuzz-live/
├── AGENTS.md                       # Rules & constraints for project consistency
├── .gitignore                      # Keeps secrets, node_modules, builds out of Git
├── package.json                    # Convenience scripts to run server + client
├── README.md                       # Full setup, logins, tests, AI log (built later)
├── ARCHITECTURE.md                 # System design & trade-offs (built later)
├── docs/
│   ├── IMPLEMENTATION_PLAN.md      # This plan
│   ├── DATABASE_SCHEMA.md          # Tables, constraints, Prisma blueprint
│   ├── API_CONTRACTS.md            # Locked HTTP + WebSocket contracts
│   ├── REQUIREMENTS_CHECKLIST.md   # M1–M7 tracking checklist
│   └── SCHEDULE.md                 # 20–30 hour solo schedule
│
├── server/                         # Backend: Node + Express + TypeScript + ws + Prisma
│   ├── .env.example                # Safe placeholder env vars
│   ├── package.json
│   ├── tsconfig.json
│   ├── prisma/
│   │   ├── schema.prisma           # Database definition
│   │   ├── migrations/             # Versioned SQL changes
│   │   └── seed.ts                 # Creates 'demo' match + seeded fan & admin users
│   ├── src/
│   │   ├── index.ts                # Entry point: HTTP + WS server + live demo loop
│   │   ├── app.ts                  # Express routes factory (easy to test with Supertest)
│   │   ├── config/                 # env validation (Zod), constants, logger
│   │   ├── db/                     # Single shared Prisma client
│   │   ├── middleware/             # JWT auth, role guard, rate limit, error handler
│   │   ├── modules/
│   │   │   ├── auth/               # M1: signup, login, bcrypt, JWT
│   │   │   ├── matches/            # M2: GET matches, balls?since=, simulator, demo loop
│   │   │   ├── predictions/        # M4: submit, lock check, over scoring, leaderboard
│   │   │   ├── chat/               # M5: rate limit, moderation, persist, broadcast
│   │   │   └── ask/                # M6: DB facts builder + Ask the Match
│   │   ├── realtime/               # M3: ws server, replay buffer, heartbeat, broadcast
│   │   ├── ai/                     # M6: AiProvider interface, Gemini, Groq, fallback
│   │   └── utils/                  # Pure cricket math (runs, wides, no-balls, RR)
│   └── tests/
│       ├── unit/                   # Cricket math, bucket scoring, moderation filter
│       ├── integration/            # Supertest API tests + WS replay/race tests
│       └── load/                   # 50+ simultaneous WS client benchmark script
│
└── client/                         # Frontend: React + Vite + TypeScript + Tailwind
    ├── .env.example                # VITE_API_URL, VITE_WS_URL
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    ├── index.html                  # Editorial fonts + mobile viewport
    └── src/
        ├── main.tsx
        ├── App.tsx
        ├── index.css               # Stadium palette & broadcast typography tokens
        ├── types/                  # Shared TS types matching API_CONTRACTS.md
        ├── lib/                    # Fetch wrapper, WS client (backoff + dedupe), auth store
        ├── hooks/                  # useMatchSocket, useAuth
        ├── components/
        │   ├── layout/             # Broadcast top bar, mobile tabs, connection indicator
        │   ├── scoreboard/         # Score header, current over strip, wicket/4/6 highlight
        │   ├── commentary/         # Ball-by-ball feed (AI vs Auto-feed badge)
        │   ├── predictions/        # Bucket picker (0-5 / 6-10 / 11+), live leaderboard
        │   ├── chat/               # Fan chat with rate limit & moderation error feedback
        │   └── ask/                # Ask the Match Q&A drawer/panel
        └── pages/
            ├── MatchCentrePage.tsx # Main mobile-first live match centre
            ├── AuthPage.tsx        # Clean login/signup view
            └── AdminPanel.tsx      # Admin-only delivery simulator trigger
```

**Why this structure is beginner-friendly:**
- Every mandatory requirement maps 1-to-1 to a folder (`auth`, `matches`, `realtime`, `predictions`, `chat`, `ask`, `ai`).
- `app.ts` (Express routes) is separated from `index.ts` (network listener), so automated tests can call routes in milliseconds without port conflicts.
- `utils/cricketMath.ts` contains pure functions (input → output, no DB/network), making scoring logic super easy to read, explain in your walkthrough, and unit test.

---

## 3. Technical Decisions Explained Simply

1. **Why native `ws` instead of Socket.io?**  
   The competition specifically requires native WebSocket (`/ws?matchId=<id>&since=<seq>`). Standard `ws` is lightweight, fast, handles 50+ clients easily on a tiny free server, and works with any standard WebSocket test script.
2. **Why `lastSeq` + `cycle` in PostgreSQL?**  
   Memory gets wiped when a server restarts or crashes. Storing `lastSeq` and `cycle` in Postgres means the demo match picks up right where it left off, reconnecting fans never miss a ball, and predictions stay unique across infinite demo loops.
3. **Why a `REPLAYING` buffer on WebSocket connect?**  
   If you read old balls from Postgres *and then* subscribe to live balls, a ball bowled during that tiny gap gets missed. If you send live balls *while* replaying old balls, they arrive out of order or twice. Buffering live balls during the DB read, deduplicating by `seq`, then flipping to `LIVE` guarantees **exact order, zero gaps, zero duplicates**.
4. **Why separate AI commentary from the ball broadcast?**  
   External AI APIs can take 1–5 seconds or fail with HTTP 429. If we waited for AI before broadcasting a ball, the scoreboard would freeze. Instead, we commit + broadcast the ball immediately, then send commentary in a separate `"commentary"` event when ready.
5. **Why a provider-independent `AiProvider` interface?**  
   If Gemini hits quota during the judging window, flipping one environment variable (`AI_PROVIDER=groq`) switches the whole app to Groq with zero code changes.
6. **Why fail-safe chat moderation?**  
   We check a fast local abuse list first (instant, works offline), then call AI moderation with a 2.5s timeout. Abusive messages return HTTP `422` and are never broadcast. If the AI moderator itself is unreachable (and local check passed), we return `503` so unmoderated text never leaks through — this strictly guarantees M5's "never broadcast blocked messages" rule.
7. **Why editorial sports broadcast UI instead of a generic dashboard?**  
   Think a live stadium LED board mixed with *The Athletic* / *ESPNcricinfo* editorial discipline: crisp condensed numerals for the score, deep outfield-green/slate/chalk palette with restrained amber/crimson accents for wickets & boundaries, tight horizontal density on mobile, and bottom tabs (`Feed`, `Predict`, `Chat`, `Ask`) for one-thumb use.

---

## 4. Phased Implementation Plan

### Phase 1 — Backend Skeleton, Database & Health (Est. 2–3 hrs)
- Create root `package.json`, `server/` (Express + strict TS + Zod env validation + error handler), and `client/` (Vite + React + Tailwind).
- Define `server/prisma/schema.prisma`, create initial migration against PostgreSQL, write idempotent `seed.ts` (`demo` match + demo fan + demo admin with password from env/seed docs).
- Implement `GET /api/health` returning `{"status":"ok"}`.
- **Verification:** `tsc --noEmit`, DB migration runs cleanly, `/api/health` returns `200`, seed script works twice safely.

### Phase 2 — M1 Authentication & Authorization (Est. 2–2.5 hrs)
- Implement `POST /api/auth/signup` and `POST /api/auth/login` using Zod, `bcrypt`, and JWT.
- Implement `requireAuth` and `requireRole('ADMIN')` middleware.
- Explicitly ignore any client-sent `role` field on signup.
- **Verification:** Supertest suite verifies signup, duplicate email `409`, login, bad password `401`, role escalation blocked, missing token `401`, and `FAN` hitting admin route `403`.

### Phase 3 — M2 Cricket Engine, Persistence & Auto-Live Demo (Est. 3–4 hrs)
- Write pure `cricketMath.ts` (runs, wickets, wides, no-balls, legal ball overs, run rate, over transition, innings switch, target chase, cycle loop).
- Implement transaction-safe `recordDelivery()` with atomic `lastSeq` increment and row-level match lock.
- Implement `GET /api/matches`, `GET /api/matches/:id/balls?since=<seq>`, and admin-only `POST /api/matches/:id/simulate`.
- Start background demo timer (`>= 1 ball every 3s`, configurable via `DEMO_TICK_MS`, default `3000ms`), with clean shutdown hook (`SIGINT`/`SIGTERM`).
- **Verification:** Unit tests for every wide/no-ball/wicket/RR/cycle edge case; verify state & `seq` survive server restart.

### Phase 4 — M3 Native WebSocket & Replay Engine (Est. 3–3.5 hrs)
- Implement `/ws?matchId=<id>&since=<seq>` with `ws`.
- Build per-connection `REPLAYING` buffer + DB catch-up + `lastSentSeq` deduplication + `LIVE` switch + buffer cap.
- Add 30-second ping/pong heartbeat cleanup.
- Wire `recordDelivery()` to broadcast `{"type":"ball","seq":...}` immediately after DB commit.
- **Verification:** Integration test simulating disconnect → mid-gap balls → reconnect with `since` (assert strict order, zero gaps, zero duplicates); load test with 50+ simultaneous WS clients measuring real p50/p95 delivery latency and drop count.

### Phase 5 — M4 Predictions & Realtime Leaderboard (Est. 3–3.5 hrs)
- Implement `POST /api/matches/:id/predictions`, `GET /api/matches/:id/predictions/me`, and `GET /api/matches/:id/leaderboard`.
- Enforce lock check + DB uniqueness `(matchId, cycle, userId, innings, over)` inside a row-locked transaction.
- Automatically score `OPEN` predictions when the over's 6th legal ball commits (`10` exact / `3` adjacent / `0` otherwise) and broadcast `leaderboard` WS event.
- **Verification:** Tests for bucket scoring, lock boundary, 5 concurrent duplicate submissions (1 succeeds `201`, 4 get `409`), and predicting same over again in Cycle 2.

### Phase 6 — M5 Fan Chat & Moderation + M6 AI Service (Est. 3.5–4.5 hrs)
- Build `AiProvider` interface with `GeminiProvider`, `GroqProvider`, and safe `Disabled/Fallback` mode.
- Implement async non-blocking commentary generator (`commentarySource: AI | FALLBACK`) updating `Ball` and pushing `{"type":"commentary",...}`.
- Implement `POST /api/matches/:id/chat` + `GET /api/matches/:id/chat` with per-user 5/10s rate limit, local profanity filter, AI moderation, HTTP `422` block (never broadcast), and WS broadcast on approval.
- Implement `POST /api/matches/:id/ask` with DB-grounded fact sheet builder, off-topic refusal, strict no-hallucination prompt, timeout handling, and honest `source` metadata.
- **Verification:** Tests confirming live ball latency is unaffected when AI hangs/errors, fallback never labeled as AI, chat 6th msg returns `429`, abusive msg returns `422` & zero WS broadcast, and Ask refuses unsupported stats.

### Phase 7 — M7 Mobile-First Broadcast Frontend (Est. 4.5–5.5 hrs)
- Build original stadium/editorial design system in Tailwind CSS (typography, colors, focus states, reduced-motion support).
- Build resilient `wsClient` (auto-reconnect, exponential backoff + jitter, `since=lastSeq`, dedupe, connection badge).
- Implement responsive Match Centre with broadcast scoreboard, ball-by-ball feed (AI vs auto-feed badges), bucket predictions + live leaderboard, fan chat, Ask the Match, auth flow, and admin simulate controls.
- Add loading, empty, and error states, keyboard nav, and `aria-live` announcements.
- **Verification:** Manual check across mobile (375px), tablet, desktop, keyboard-only navigation, disconnect/reconnect recovery, and clean `vite build`.

### Phase 8 — Hardening, Docs, Deployment & Walkthrough Prep (Est. 2.5–3 hrs)
- Run full test suite + 50-client WS load test and record **actual** outputs.
- Write `README.md` (with AI usage log, test logins, setup, real metrics) and `ARCHITECTURE.md` (diagrams, trade-offs, security, scaling).
- Configure managed PostgreSQL, persistent Node.js backend host, and Vercel frontend with production env vars.
- Smoke-test live deployed URL end-to-end (cold start, WS reconnect, signup/login, prediction, chat 422, Ask the Match).

---

## 5. Risks & Mitigations (Identified Before Coding)

| # | Risk | Severity | Impact | Mitigation |
| --- | --- | --- | --- | --- |
| 1 | **Node.js `v26.15.1` compatibility** | **High** | Very new Node majors sometimes break native addons (`bcrypt`), older Prisma engines, or differ from Render/Railway default runtimes (usually Node 20/22 LTS). | Test `npm.cmd install`, `bcrypt`, and Prisma immediately in Phase 1. **Fallback:** use pure-JS `bcryptjs` if native `bcrypt` fails to compile, or install **Node 22 LTS** via `nvm-windows`. Pin `"engines": { "node": ">=20" }` and match host runtime. |
| 2 | **No local PostgreSQL / Docker installed** | **High** | Cannot run DB migrations or integration tests locally yet. | Before Phase 1, pick one: **(a)** Free **Neon** PostgreSQL dev database (fastest, zero install, supports branching for tests — INR 0), **(b)** Install PostgreSQL 16 locally on Windows, or **(c)** Install Docker Desktop. |
| 3 | **PowerShell blocks `npm.ps1`** | Low | Running `npm` directly throws a security script error. | Use `npm.cmd` in commands (verified working: `11.21.3`), or you may choose to run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. |
| 4 | **Free persistent backend sleep / spin-down** | **High** | Render free web services sleep after 15 min idle (~30–60s wake delay) and stop the always-live `demo` loop while asleep. Also WebSockets drop on sleep. | Budget INR 0 options: compare Render Free (accept wake delay + external health ping caveat, verify TOS), Railway trial/low-cost hobby credit (within INR 0–500 — ~$5/mo is ~INR 420!), Fly.io, or Koyeb free tier. **Recommendation:** test free tier first; if needed for demo day reliability, keep a small INR 0–500 budget ready for a non-sleeping container during judging. |
| 5 | **AI API rate limits (Gemini / Groq free tiers)** | **High** | 1 ball every 3s = **20 commentary calls/minute** = **1,200 calls/hour** — which *will* hit free-tier RPM/RPD limits quickly! | **Mitigation stack:** (1) Commentary IS attempted asynchronously for **every** ball, even when zero fans are connected (never skipped for empty rooms!). (2) Tiny prompts (<150 tokens) + strict timeout (`AbortController`) + non-blocking queue so scoring/broadcast never wait. (3) Honest fallback on HTTP 429/timeout (`source: "fallback"`, never labeled as AI). (4) Cache/dedupe repeated Ask questions for the same `(seq, question)`. (5) Instant env-var switch between Gemini (default) & Groq via `AI_PROVIDER`. |
| 6 | **Managed Postgres free storage / connection limits** | Medium | Always-live loop inserts ~28,800 balls/day (~10 MB/day) if left running 24/7, plus Prisma connection pool limits on serverless DBs. | Use a **pooled URL** for runtime + direct URL for migrations on Neon/Supabase. Optional safe cleanup policy: retain last N thousand balls/cycles ONLY if approved (default: never delete while under limit; monitor row count). Note: keep 1 match (`demo`) to stay tiny (~a few MB during competition). |
| 7 | **AI moderation timeout during demo** | Medium | Slow AI could delay chat or falsely block valid messages. | Run instant local profanity list first; cap AI moderation timeout at 2.5s; fail safely with clear `503` retry message rather than broadcasting unmoderated abuse. |
| 8 | **Scope creep beyond 20–30 hours** | Medium | Spending hours on optional features breaks core stability. | Strictly enforce M1–M7 completion + tests + deployment before touching any optional item (Redis, PWA, voice, push notifications). |
| 9 | **Hosting & API Budget (INR 0–500)** | Low–Med | Accidental paid tier charges. | Target **INR 0**: Vercel Hobby (frontend) + Neon/Supabase Free (Postgres) + Gemini/Groq Free Tier (AI) + free/credit Node host (backend). Keep a spending cap of INR 0–500 and alert before any paid upgrade. |

---

## 6. Approved Decisions (Locked)

1. **PostgreSQL:** Neon PostgreSQL (Singapore region).
2. **Primary AI provider:** Gemini (behind provider-independent `AiProvider` interface).
3. **Node.js version:** Currently installed `v26.15.1` (keep `npm.cmd` in PowerShell).
4. **Blocked chat handling:** Return HTTP `422`, never broadcast, and **do not persist** abusive message text in PostgreSQL.
5. **AI commentary rule:** Generate commentary for **every** ball, even when zero fans are connected; AI must never block the live score feed.
