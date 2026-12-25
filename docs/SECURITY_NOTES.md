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


## 5. Phase 6 fan chat

- The existing JWT middleware looks up the current account. Only the authenticated ID enters the Prisma write. Public chat includes the display name and public ID. Never put sensitive information in a display name or message. Only chat text is sent to the selected AI provider, which may process it under its own retention terms.
- React renders both name and text as escaped text nodes. Markup in stored plain text must never be inserted as raw HTML. The public API projects fields explicitly. The database relation selects only the name.
- A synchronous rolling window reserves a slot before database match lookup and AI work. Five validated attempts per authenticated ID across matches in ten seconds. Rejections and provider failures count. Requests refused at the limit do not extend it. Old slots expire individually. The window and WebSocket listeners live in one server process. Restart clears the limit. Multiple replicas would need a shared atomic limiter and event distribution. This provides no global quota protection against many accounts.
- Local rules catch common abuse, repetitive spam and explicit moderation overrides. The model is instructed to allow cricket criticism and block harassment, threats, hate, targeted insults, abuse and other harmful material. A separate JSON user message contains the submission. System instructions are fixed, and the model has no tools. Strict validation requires a completed response and one boolean allow field. The app supplies the rejection wording. Neither prompts nor pattern checks guarantee detection, particularly for obfuscation, multilingual abuse and indirect instructions. Review real model performance before public release.
- Local and model denials return 422. Missing configuration, timeouts, malformed responses and upstream errors including 429 return 503. No retry or automatic provider switch. No rejected message enters PostgreSQL or the stream. Moderation awaits network I/O before any chat write and holds no match lock. A committed message can be recovered from history if the process dies before publication. A second manual submission after a lost acknowledgement can create another row.
- Configure only server/.env. Set AI_PROVIDER to groq with GROQ_MODEL and GROQ_API_KEY or gemini with GEMINI_MODEL and GEMINI_API_KEY. Choose an account-enabled model supporting [Groq JSON object mode](https://console.groq.com/docs/structured-outputs) or [Gemini generateContent](https://ai.google.dev/api/generate-content) with JSON responses. Use a bare Gemini model ID. Check free quota and billing before enabling. Restart the server after changes. The default none and the alias disabled keep AI off. No key belongs in VITE variables.

## Phase 7B generation and deployment

Configure the server only. Keep one assignment per key in the ignored server/.env file. Phase 7B removed an empty duplicate of GEMINI_API_KEY. No client credentials or browser SDKs are needed.

| Purpose | Server configuration | Local selection |
| --- | --- | --- |
| Moderation | AI_PROVIDER, GROQ_API_KEY, GROQ_MODEL | groq, openai/gpt-oss-20b |
| Single-ball commentary | COMMENTARY_PROVIDER, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, CLOUDFLARE_MODEL | cloudflare, @cf/ibm-granite/granite-4.0-h-micro |
| Ask | ASK_AI_PROVIDER, same Cloudflare settings | cloudflare |
| Optional eligible Ask | GEMINI_API_KEY, GEMINI_MODEL | gemini-3.1-flash-lite, inactive |
| Simulation | DEMO_TICK_MS | 2400 |

New installs default to disabled generation. Select cloudflare separately for the two generation tasks after checking account access. Set either task to disabled for local facts only. Restart after changing settings. The Gemini adapter is configurable for Ask only among generation tasks. Existing chat moderation is independent. Do not enable billing, alternate keys on quota failure, or route traffic to an unverified backup.

[Google terms](https://ai.google.dev/gemini-api/terms) restrict audiences likely to include under-18s and require paid services for API clients available in the EEA, Switzerland or UK. Free-tier data handling also requires review. No Gemini public eligibility or project quota was established. Check [AI Studio](https://ai.google.dev/gemini-api/docs/rate-limits). NVIDIA failed the Phase 7A inference probes and remains outside runtime configuration. [NIM guidance](https://docs.api.nvidia.com/nim/docs/product) describes prototyping access.

Cloudflare is the tested alternative. [IBM's model card](https://huggingface.co/ibm-granite/granite-4.0-h-micro) lists Apache 2.0. Review the [Workers AI terms and data policies](https://developers.cloudflare.com/workers-ai/platform/data-usage/) and account plan before public launch. No deployment or paid upgrade occurred. Use a minimally scoped token and retain the provider free-plan enforcement. The [pricing table](https://developers.cloudflare.com/workers-ai/platform/pricing/) lists 10,000 free neurons daily. [Default text generation limits](https://developers.cloudflare.com/workers-ai/platform/limits/) list 300 RPM with paid model exceptions. Current account balance and other applications' consumption are unknown.

AI calls reserve capacity in PostgreSQL before dispatch. The default Cloudflare estimate is split into 7,500 neurons for commentary and 1,000 for Ask per UTC day. Commentary and Ask have separate rolling-minute ceilings of 40 and 20, respectively. Ask allows up to 250 requests per provider day, UTC for Cloudflare and Pacific time for Gemini. Groq moderation uses a conservative rolling 24-hour application limit and honors upstream reset metadata on rate-limit responses. Check the provider dashboards for actual entitlements and remaining headroom.

Set `MODERATION_REQUESTS_PER_MINUTE` and `MODERATION_REQUESTS_PER_DAY` to stay under the approved provider limits. Defaults are 8 and 90. The existing per-user limit still applies. Local quota denials return 429 with Retry-After. Provider failures or unavailable quota storage return 503 and the message is not stored or broadcast. HTTP 429 from a provider triggers a durable cooldown of at least one minute. Longer Retry-After values are honored. Other HTTP errors pause 30 seconds and connection or response failures pause at least 10 seconds. Provider usage metadata reconciles an estimate when available. Failed or uncertain calls keep their reservation. Application estimates do not account for activity outside this application.

The five-minute AI health log reports the current demo's recorded delivery total, a trailing one-hour coverage window, a backlog capped at 10,000 for reporting, and the age of the oldest pending delivery. Durable daily counters cover provider requests, verdicts, failures, quota denials and estimates. Local filter denials do not reach the provider and are excluded from its verdict counts. Groq's rolling application quota is independent of its UTC reporting day.

The worker claims pending rows with a durable lease across all cycles. It alternates queued live and recovery work, and scans at most two historical rows per sweep. Transient inference failures retry after the lease expires, with at most three provider attempts per delivery. Exhausted work uses recorded-facts fallback. A crash after inference and before the annotation commits can repeat a provider call, with its earlier quota reservation retained.

Apply the additive `20261225000000_ai_reliability` migration before running this version with PostgreSQL. From the repository root, run `npm.cmd run db:migrate:deploy` and generate the client with `npm.cmd run db:generate` during build or setup. Validate storage and index build time in staging before applying it to a busy database.

Phase 7A observed Groq headers for 100 daily requests and 8,000 tokens/minute. [Groq documentation](https://console.groq.com/docs/rate-limits) also listed 10 RPM and 200,000 daily tokens for the selected model. Moderation can therefore be unavailable under load. Preserve its fail-closed behavior. Confirm proxy configuration for IP limits on the actual host before public release.
