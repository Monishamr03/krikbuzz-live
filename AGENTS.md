# AGENTS.md — Krikbuzz Live Project Rules

This file captures the non-negotiable rules, architecture decisions, and working guidelines for **Krikbuzz Live** (AccioJob India AI Open 2026 — Full Stack Developer - Build). Both human developers and AI coding assistants must follow it.

---

## 1. Project Context & Constraints

- **Solo competition project** (~20–30 hours total budget).
- **Hosting & API budget**: INR 0–500 (free tiers first; no paid services without approval).
- **Repository**: Fresh Git repository (`master` branch currently, no remote configured).
- **Beginner-friendly mentorship**: Explain important technical decisions in simple language so the developer understands every feature for the technical walkthrough.
- **No unapproved commits or pushes**: Never automatically run `git commit` or `git push`.
- **No secrets in Git**: Never commit `.env` files, API keys, JWT secrets, database URLs, or credentials. Always provide `.env.example` with safe placeholders.
- **No fabricated metrics**: Never invent test results, latency numbers, load-test outcomes, or coverage stats. Report only real outputs from executed commands.
- **Minimal dependencies**: Do not install unnecessary packages or overengineer.
- **Mandatory before optional**: Finish and verify M1–M7 before starting any optional feature.
- **Ask before major changes**: Get explicit approval before changing the approved tech stack, database schema strategy, API contracts, or architecture.

---

## 2. Approved Technology Stack

| Layer | Approved Tools |
| --- | --- |
| Frontend | React, Vite, TypeScript, Tailwind CSS |
| Backend | Node.js, Express, TypeScript, native WebSocket (`ws`) |
| Database | PostgreSQL, Prisma ORM |
| Auth | JWT (Bearer token), `bcrypt` password hashing |
| AI | Cloudflare Workers AI, Gemini or Groq behind a provider-independent `AiProvider` interface |
| Testing | Vitest, Supertest, WebSocket integration & 50+ client load tests |
| Deployment | Vercel (frontend), persistent Node.js host (backend), managed PostgreSQL |

Do not swap these out (e.g., do not replace `ws` with Socket.io, do not replace PostgreSQL/Prisma with MongoDB or SQLite for production).

---

## 3. Mandatory Requirements (M1–M7)

- **M1 Authentication**: Signup & login; Bearer JWT auth; server-enforced `FAN` / `ADMIN` roles; users can never assign themselves `ADMIN`.
- **M2 Live Feed**: Always-live demo match with ID `demo`; generate ≥ 1 delivery every 3 seconds; loop continuously across cycles; persist every delivery with a monotonically increasing `seq`; accurate runs, wickets, legal-ball overs, run rate, wides, and no-balls.
- **M3 Realtime**: Native WebSocket endpoint `/ws?matchId=<id>&since=<seq>`; deliver balls within 1 second; support ≥ 50 concurrent clients; reconnect from `lastSeq`; replay all missed deliveries in strict ascending order before live events; zero duplicates and zero replay race conditions.
- **M4 Predictions**: Next over runs bucket (`0-5`, `6-10`, `11+`); lock when over begins; 1 prediction per fan per over; score `10` exact / `3` adjacent / `0` otherwise; realtime leaderboard; DB-level uniqueness and concurrency safety; unique across demo match cycles (use `cycle` column).
- **M5 Fan Chat**: Realtime match-specific chat; persisted messages; rate limit of 5 messages / 10 seconds; AI moderation; abusive messages return HTTP `422` and are **never** broadcast.
- **M6 Artificial Intelligence**: One line of AI commentary per ball generated strictly from verified ball data; AI **never** blocks the score feed or broadcast; Ask the Match grounded strictly in stored match data, never invents stats, refuses unsupported questions; safe handling of timeouts/failures; **never** label template fallback text as AI output.
- **M7 Product Quality**: Mobile-first responsive UI; loading, empty, and error states; keyboard accessibility; screen-reader basics; clear connection and reconnection indicators.

---

## 4. Exact Required API Contracts (Do Not Rename or Replace)

- `GET /api/health` → `{"status":"ok"}`
- `POST /api/auth/signup` — Body: `{email,password,name}` → Response: `{token,user}`
- `POST /api/auth/login` — Body: `{email,password}` → Response: `{token,user}`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → Response: `{"balls":[...]}`
- WebSocket: `/ws?matchId=<id>&since=<seq>`
  - Every delivery message must contain: `{"type":"ball","seq":<increasing integer>, ...}`
- `POST /api/matches/:id/predictions` — Body: `{innings,over,bucket}`
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` — Body: `{text}`
- `POST /api/matches/:id/ask` — Body: `{question}` → Response: `{"answer":"..."}`
- `POST /api/matches/:id/simulate` — Admin only

---

## 5. Engineering & Design Standards

- **Strict TypeScript** (`strict: true`, avoid `any`).
- **Input validation** on every route and WebSocket query parameter (Zod recommended).
- **Server-side authorization** on protected endpoints; derive `userId`, `role`, and `cycle` on the server, never trust client-sent values.
- **Transaction-safe writes**: Use PostgreSQL transactions + unique constraints for sequence allocation, ball persistence, prediction submission, and over scoring.
- **Restart resilience**: Match state, `lastSeq`, and `cycle` are persisted in PostgreSQL and recovered cleanly on server restart.
- **AI decoupling**: Ball scoring + DB commit + WS broadcast run synchronously first; commentary runs asynchronously afterward for **every** ball (even when zero fans are connected) with timeout and honest `source` labeling (`"ai"` vs `"fallback"`).
- **Blocked chat privacy**: Abusive chat messages return HTTP `422`, are **never** broadcast, and are **not** stored in PostgreSQL.
- **UI direction**: Original premium cricket broadcast product. Editorial sports typography, broadcast-style scoreboard, stadium-inspired palette, compact live hierarchy, meaningful wicket/boundary animations. **Avoid**: generic AI dashboards, purple gradients, excessive glassmorphism, rounded-card spam, excessive animations, or copying Cricbuzz's exact design.

---

## 6. Windows / Local Environment Note

- Current shell (Windows PowerShell 5.1) blocks `npm.ps1` due to default ExecutionPolicy (`Restricted`).
- Use `npm.cmd` (verified `11.21.3`) in commands unless the user explicitly chooses to change their PowerShell execution policy.
- Current Node.js version is `v26.15.1` (bleeding edge — see `docs/IMPLEMENTATION_PLAN.md` for compatibility risks).

## 7. Phase 7B operating rules

- Run one persistent backend. Use the 2,400 ms simulator target or a shorter verified interval. Measure delivery **publication** gaps after database writes, including over settlement. Viewer count and AI availability never control the clock.
- Keep Groq moderation independent. Cloudflare Granite is approved for single-delivery commentary and Ask. Gemini Ask requires documented audience, region and quota eligibility before public use. NVIDIA, automatic failover and batching remain off.
- Treat the local AI budget as an estimate. Check the provider dashboard before deployment and after restarts. Retain only verified calls, with explicit fallback labels. Continuous genuine commentary is still an open M6 verification item.
