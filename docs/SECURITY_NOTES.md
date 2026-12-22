# Security Notes — Krikbuzz Live

This document tracks dependency security decisions, actual exposure, and mitigations honestly (no fabricated claims).

---

## 1. Completed Upgrades (Phase 1 Hardening)

| Package | Previous | Upgraded To | Reason |
| --- | --- | --- | --- |
| `zod` (`server`) | `^3.25.0` | `^4.6.7` | Patches `GHSA-mrhx-c7xc-m3w5` (memory exhaustion on oversized constrained collections in `<4.6.6`). Runtime dependency — minimal 1-file impact (`server/src/config/env.ts`). |
| `vitest` (`server`, `client`) | `^3.2.4` | `^5.1.2` | Patches `tinypool` (`GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr`) and `@vitest/mocker` (`GHSA-82fw-gwwq-j7x9`, `GHSA-qxg6-89mg-rqv8`). Officially supports Node `>=26.0.0` and Vite `^7.0.0`. |

---

## 2. Temporarily Retained Vulnerabilities — Prisma `6.19.3`

We intentionally keep **`prisma@6.19.3`** and **`@prisma/client@6.19.3`** temporarily rather than running `npm audit fix --force` to jump to `prisma@7.x`.

### Affected Packages (4 High Advisories in `npm audit`)
- `prisma` (`6.13.0-dev.1 - 7.10.0`) — transitive via `@prisma/config`
- `@prisma/config` (`>=6.13.0-dev.1`) — transitive via `deepmerge-ts` and `effect`
- `deepmerge-ts` (`<8.0.0`) — `GHSA-ggr8-5vv4-36mx`: stack exhaustion when merging recursive object graphs
- `effect` (`<=3.22.0`) — `GHSA-7589-6fvf-x4pw`: ReDoS in `Schema.TemplateLiteral` compiled regex

### Actual Runtime Exposure
- **Low / Not exposed to public HTTP or WebSocket traffic.**
- Both `deepmerge-ts` and `effect` are pulled in by `@prisma/config`, which is used by the **Prisma CLI** (`prisma generate`, `prisma migrate`) when reading local developer configuration files — **not** by Express routes, WebSocket handlers, or untrusted user input.
- The backend runtime only runs `@prisma/client` query execution with validated inputs and `express.json({ limit: "64kb" })`.

### Mitigation Plan
1. Keep `prisma` CLI as a `devDependency` only (already configured in `server/package.json`) and never expose Prisma CLI commands to user input.
2. Restrict request body sizes (`64kb` JSON limit) and validate all inputs strictly with `zod@4.x`.
3. Re-evaluate upgrading to `prisma@7.x` (planned migration to `prisma.config.ts` + PostgreSQL driver adapter) **or** a patched `prisma@6.x` release during **Phase 8 hardening** before final production launch, once M1–M7 are complete and tested.

---

## 3. Seed Script & Demo Account Security

- **Hardcoded credentials removed** from [seed.ts](file:///c:/Users/mona/Documents/krikbuzz-live/server/prisma/seed.ts).
- Creating new seeded users requires explicit `SEED_ADMIN_PASSWORD` and `SEED_FAN_PASSWORD` values in `server/.env`.
- Known weak/placeholder strings (including former local defaults) are rejected by `seed.ts`.
- In production (`NODE_ENV=production`), user seeding is **skipped by default** unless `ALLOW_PRODUCTION_SEED=true` is explicitly set, and admin passwords must be at least 12 characters.
- Existing dev rows (`admin@krikbuzz.demo`, `fan@krikbuzz.demo`) are left untouched on re-seed so rotated passwords are never overwritten.
- **Action before public deployment:** Because the initial local seed ran before this hardening, **rotate the password or remove the `admin@krikbuzz.demo` account** before exposing any public production database (and never publish an admin password in `README.md` or client code).

---

## 4. Secrets Hygiene
- `JWT_SECRET` in local `server/.env` is a cryptographically random 64-character hex string (256-bit entropy).
- `.env` files are ignored by `.gitignore` and verified clean via `git check-ignore` and automated secret scanning before the first commit.
