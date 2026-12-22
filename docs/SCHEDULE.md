# Realistic Solo Development Schedule — Krikbuzz Live

**Target budget:** 20–30 hours total (26 hours planned + 4 hours buffer)  
**Guiding rule:** Mandatory features (M1–M7), tests, and deployment first. Optional features only if time remains inside the 30-hour cap.

---

| Phase | Focus Area | Hours | Cumulative | Deliverable / Exit Criteria |
| --- | --- | --- | --- | --- |
| **0** | Foundation & Planning *(done)* | 1.0 | 1.0 | `AGENTS.md`, `.gitignore`, schema, API contracts, checklist, plan, schedule approved |
| **1** | Repo Scaffolding, DB & Health | 2.5 | 3.5 | npm workspaces (`server/`, `client/`), Prisma migration, idempotent `seed.ts`, `GET /api/health` passing |
| **2** | M1 Authentication & Roles | 2.0 | 5.5 | Signup, login, bcrypt, JWT, role enforcement, Supertest auth tests passing |
| **3** | M2 Cricket Engine & Live Loop | 3.5 | 9.0 | `cricketMath` unit tests, atomic ball recording, `GET /api/matches`, `GET /balls?since=`, admin `/simulate`, 3s auto-live loop, restart persistence verified |
| **4** | M3 Native WebSocket & Replay | 3.0 | 12.0 | `/ws?matchId&since`, `REPLAYING` buffer, heartbeat, reconnect integration test, 50+ client load test executed |
| **5** | M4 Predictions & Leaderboard | 3.0 | 15.0 | Atomic prediction lock & uniqueness across cycles, auto over scoring (`10/3/0`), live leaderboard WS updates, concurrency tests |
| **6** | M5 Chat Moderation & M6 AI | 4.0 | 19.0 | `AiProvider` (Gemini/Groq/fallback), non-blocking commentary, 5/10s chat rate limit, `422` block (no broadcast), grounded Ask the Match, failure/timeout tests |
| **7** | M7 Broadcast UI (Mobile-First) | 5.0 | 24.0 | Original editorial stadium UI, responsive tabs, resilient WS reconnect UI, loading/empty/error states, accessibility pass |
| **8** | Docs, Deploy & Walkthrough Prep | 2.0 | 26.0 | `README.md`, `ARCHITECTURE.md`, `.env.example`, live deployment verified end-to-end, test login & judging demo checklist |
| **Buffer** | Debugging, polish & optional stretch | 4.0 | 30.0 | Fix real bugs surfaced in deployment/load test; optionally add *one* high-value extra (e.g., AI 3-highlight innings summary) **only** if M1–M7 are 100% green |

---

## Recommended Daily Cadence (Example 5-Day Sprint)

- **Day 1 (5.5 hrs):** Phases 0–2 — Plan approved, DB live, Health + Auth tested.
- **Day 2 (6.5 hrs):** Phases 3–4 — Live scoring engine, WebSocket replay, 50-client load test.
- **Day 3 (7.0 hrs):** Phases 5–6 — Predictions/leaderboard, chat moderation, AI commentary + Ask the Match.
- **Day 4 (5.0 hrs):** Phase 7 — Full mobile-first editorial UI & reconnect polish.
- **Day 5 (2–6 hrs):** Phase 8 + Buffer — Deploy, end-to-end smoke test, `README.md` + `ARCHITECTURE.md`, practice technical walkthrough explanations.

## Time-Box Safety Rules
1. If any single bug takes > 45 minutes, stop and simplify the approach rather than burning hours.
2. Never start an optional feature until every checkbox under **M1–M7** in `REQUIREMENTS_CHECKLIST.md` is verified `[x]`.
3. Reserve at least the last 30 minutes before submission for checking live URLs, test login credentials, and ensuring zero secrets exist in Git history.
