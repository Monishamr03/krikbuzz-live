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
