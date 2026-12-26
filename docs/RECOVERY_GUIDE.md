# Recovery & Operations Guide — Krikbuzz Live

This guide documents disaster recovery, backup restoration, and operational procedures for **Krikbuzz Live** (`https://krikbuzz-live-dun-chi.vercel.app` and `https://krikbuzz-backend-production.up.railway.app`).

---

## 1. Local Backup Locations (Kept Outside Git)

Backups are stored locally outside the repository under `C:\Users\mona\krikbuzz-live-backups\2026-12-26\`:
- `db/` — Complete read-only Prisma JSON table snapshots (`User`, `Match`, `Ball`, `Prediction`, `ChatMessage`, `InningsSummary`, `AiQuotaState`, `AiQuotaDay`, `PushSubscription`, `_prisma_migrations`), `backup-manifest.json` (row counts, byte sizes, SHA-256 checksums), and `db/schema/` (`schema.prisma` + `migrations/`).
- `project/` — Complete project source backup (excluding `node_modules/`, `.git/`, `dist/`, `.vercel/`, and `.env*`).
- `env/` — Secure copies of local environment files (`server.env`, `client.env`, `root.env.local`).

> **Never commit** backup files, `.env` files, or credentials to Git.

---

## 2. Database Restoration Procedure

1. Provision an empty PostgreSQL database and set `DATABASE_URL` and `DIRECT_URL` in `server/.env`.
2. Apply the exact Prisma schema migrations:
   ```bash
   npm run db:generate
   npm run db:migrate:deploy
   ```
3. Verify the backup checksums in `backup-manifest.json` before importing.
4. Import table JSON files in foreign-key dependency order inside a script using `prisma.<model>.createMany({ data, skipDuplicates: true })`:
   1. `User`
   2. `Match`
   3. `Ball`
   4. `Prediction`
   5. `ChatMessage`
   6. `InningsSummary`
   7. `AiQuotaState`
   8. `AiQuotaDay`
   9. `PushSubscription`
5. Confirm row counts match `backup-manifest.json` and check `GET /api/matches` returns `demo` with the expected `lastSeq` and `cycle`.

---

## 3. Backend Failure Recovery (Railway Singapore)

1. Check health and readiness:
   - `GET https://krikbuzz-backend-production.up.railway.app/api/health`
   - `GET https://krikbuzz-backend-production.up.railway.app/api/ready`
2. Inspect deployment logs via `railway.cmd logs --lines 100`.
3. Restart the single replica or trigger a clean redeploy via Railway dashboard (or `railway.cmd up --detach`).
4. Confirm **`activeDeployments` = `1`** so only one simulator writes to `demo`.
5. On restart, `demo` automatically recovers `lastSeq`, `cycle`, `innings`, and pending commentary/summary jobs from PostgreSQL.

---

## 4. Database Failure Recovery (Neon PostgreSQL)

1. Confirm Neon project status and remaining CU-hours/storage in the Neon Console.
2. If Neon experiences a transient outage, the backend logs sanitized error codes and returns `503` on `/api/ready` while automatically retrying ticks after recovery.
3. If the database is unrecoverable, restore from the latest local snapshot (Section 2) or Neon point-in-time branch restore, update `DATABASE_URL` and `DIRECT_URL` in Railway, and redeploy once.

---

## 5. AI Quota Exhaustion Handling

- **Cloudflare Workers AI** resets daily at **`00:00 UTC`** (`10,000` free neurons/day). Our shared cross-task guard caps total usage at `9,500` neurons/day (`commentary: 5,500`, `summary: 2,000` / `2,200` req, `ask: 500` / `250` req).
- When a task hits its cap or the shared ceiling, Krikbuzz Live **automatically degrades to honest `FALLBACK` labels** (`commentarySource: "fallback"`, `FACTUAL FALLBACK` innings summaries, local grounded Ask replies) without blocking the live scoreboard.
- **Groq moderation** fails closed (`HTTP 503`) if unavailable or rate-limited (`8` RPM / `90` RPD), preventing unmoderated chat from broadcasting.
- **Never** reset `AiQuotaDay` rows artificially or relabel fallback text as AI.

---

## 6. Deployment Rollback

- **Railway backend**: In the Railway dashboard → **Deployments** → select the last known healthy deployment (e.g., `e82c7647-63bd-4adc-85a6-b46c060b0357`) → **Redeploy / Rollback**. Verify `GET /api/health` and `GET /api/ready` return `200`.
- **Vercel frontend**: In the Vercel dashboard → **Deployments** → select the last known healthy deployment (`dpl_2T3iTRNFDmmbx9qXX5ozVuYjo2x4`) → **Promote to Production**.
- **Git**: Revert the offending commit on `main` (`git revert <sha>`) rather than force-pushing.
