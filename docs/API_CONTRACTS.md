# API & WebSocket Contracts — Krikbuzz Live

All required endpoints and message formats below are **locked** to match competition evaluation requirements. Do **not** rename or replace any required route.

**Conventions**
- Base URL (local dev): `http://localhost:4000`
- WebSocket URL (local dev): `ws://localhost:4000/ws?matchId=<id>&since=<seq>`
- Content type: `application/json`
- Protected routes header: `Authorization: Bearer <jwt_token>`
- Error response format (consistent everywhere):
  ```json
  {
    "error": "Human-readable error message",
    "code": "OPTIONAL_MACHINE_CODE"
  }
  ```
- **Over numbering convention:** 1-based (`1, 2, 3, ...`), matching standard cricket commentary ("Over 1" = balls `0.1` to `0.6`, "Over 2" = balls `1.1` to `1.6`).

---

## 1. Required HTTP Endpoints

### 1.1 Health Check
`GET /api/health`  
- **Auth:** Public  
- **Response `200 OK`:**
  ```json
  {
    "status": "ok"
  }
  ```

---

### 1.2 Authentication — Signup
`POST /api/auth/signup`  
- **Auth:** Public  
- **Request Body:**
  ```json
  {
    "email": "fan@example.com",
    "password": "StrongPassword123",
    "name": "Aarav"
  }
  ```
- **Validation & Security:**
  - `email`: valid email, trimmed, lowercased.
  - `password`: minimum 8 characters (max 128).
  - `name`: 2–60 characters, trimmed.
  - **Role escalation blocked:** Even if the client sends `"role": "ADMIN"` in the JSON body, the server **ignores it** and always assigns `role: "FAN"`.
  - Password stored as `bcrypt` hash (cost factor 10). Never returned in responses.
- **Response `201 Created`:**
  ```json
  {
    "token": "<jwt>",
    "user": {
      "id": "clx...",
      "email": "fan@example.com",
      "name": "Aarav",
      "role": "FAN"
    }
  }
  ```
- **Error Statuses:** `400` validation error, `409` email already exists.

---

### 1.3 Authentication — Login
`POST /api/auth/login`  
- **Auth:** Public  
- **Request Body:**
  ```json
  {
    "email": "fan@example.com",
    "password": "StrongPassword123"
  }
  ```
- **Response `200 OK`:**
  ```json
  {
    "token": "<jwt>",
    "user": {
      "id": "clx...",
      "email": "fan@example.com",
      "name": "Aarav",
      "role": "FAN"
    }
  }
  ```
- **Error Statuses:** `400` validation error, `401` invalid email or password (same generic message to avoid user enumeration).

---

### 1.4 List Matches
`GET /api/matches`  
- **Auth:** Public  
- **Response `200 OK`:**
  ```json
  {
    "matches": [
      {
        "id": "demo",
        "title": "Krikbuzz Super Showcase",
        "teamA": "Mumbai Mavericks",
        "teamB": "Bengaluru Blazers",
        "battingTeam": "Mumbai Mavericks",
        "bowlingTeam": "Bengaluru Blazers",
        "maxOversPerInnings": 4,
        "status": "LIVE",
        "cycle": 1,
        "lastSeq": 14,
        "currentInnings": 1,
        "currentOver": 3,
        "nextOpenOver": 4,
        "runs": 27,
        "wickets": 1,
        "legalBallsBowled": 13,
        "overs": "2.1",
        "runRate": 12.46,
        "targetRuns": null,
        "isAutoLive": true,
        "updatedAt": "2026-12-22T09:00:00.000Z"
      }
    ]
  }
  ```
  - `nextOpenOver` tells the frontend immediately which over is still unlocked for predictions (or `null` if no over remains open in the current innings/match).

---

### 1.5 Fetch Missed / Historical Balls
`GET /api/matches/:id/balls?since=<seq>`  
- **Auth:** Public  
- **Query Params:**
  - `since` (optional integer `>= 0`, defaults to `0`). Returns balls with `seq > since` in strict ascending order.
- **Response `200 OK`:**
  ```json
  {
    "balls": [
      {
        "seq": 15,
        "cycle": 1,
        "innings": 1,
        "over": 3,
        "legalBallInOver": 2,
        "overLabel": "2.2",
        "isLegal": true,
        "extraType": "NONE",
        "batterRuns": 4,
        "extraRuns": 0,
        "totalRuns": 4,
        "isWicket": false,
        "wicketType": null,
        "batterName": "R. Sharma",
        "bowlerName": "M. Siraj",
        "inningsRuns": 31,
        "inningsWickets": 1,
        "legalBallsBowled": 14,
        "overs": "2.2",
        "runRate": 13.29,
        "commentary": "Crisp drive through extra cover races away for four.",
        "commentarySource": "ai",
        "createdAt": "2026-12-22T09:00:03.000Z"
      }
    ]
  }
  ```
- **Error Statuses:** `400` invalid `since`, `404` match not found.

---

### 1.6 Submit Prediction
`POST /api/matches/:id/predictions`  
- **Auth:** Required (`Authorization: Bearer <token>`, FAN only).
- **Request Body:**
  ```json
  {
    "innings": 1,
    "over": 4,
    "bucket": "6-10"
  }
  ```
- **Validation Rules:**
  - `innings`: integer (`1` or `2`).
  - `over`: integer (`1` to `match.maxOversPerInnings`).
  - `bucket`: strictly one of `"0-5"`, `"6-10"`, `"11+"`.
  - Server attaches `userId` from JWT and `cycle` from `Match.cycle` inside a DB transaction.
  - **Lock rule:** Only the current innings and its exact `nextOpenOver` qualify. Over 1 opens before any delivery in an innings. The first delivery, including a wide or no-ball, closes that over and opens the next if one remains. Completed matches have no window. Wrong innings, skipped and expired windows return 409.
  - **Uniqueness rule:** Rejected with `409 Conflict` if the user already predicted `(matchId, cycle, innings, over)`.
- **Response `201 Created`:**
  ```json
  {
    "prediction": {
      "id": "clx...",
      "matchId": "demo",
      "cycle": 1,
      "innings": 1,
      "over": 4,
      "bucket": "6-10",
      "status": "OPEN",
      "pointsAwarded": null,
      "createdAt": "2026-12-22T09:00:10.000Z"
    }
  }
  ```
- **Scoring Rules (executed automatically when the over completes its 6th legal ball):**
  - Actual bucket from total runs in that over (including wides & no-balls):
    - `0–5` → `"0-5"`
    - `6–10` → `"6-10"`
    - `11+` → `"11+"`
  - Exact match → **10 points**
  - Adjacent bucket (`0-5` ↔ `6-10`, or `6-10` ↔ `11+`) → **3 points**
  - Opposite bucket (`0-5` ↔ `11+`) → **0 points**
- **Error Statuses:** `400` invalid input, `401` missing/invalid token, `403` non-fan, `404` match not found, `409` over locked or duplicate prediction.

---

### 1.7 Leaderboard
`GET /api/matches/:id/leaderboard`  
- **Auth:** Public  
- **Response `200 OK`:**
  ```json
  {
    "matchId": "demo",
    "leaderboard": [
      {
        "rank": 1,
        "userId": "clx...",
        "name": "Aarav",
        "points": 23,
        "accuracy": 66.67,
        "scoredCount": 3,
        "exactHits": 2,
        "adjacentHits": 1
      }
    ]
  }
  ```
  - Sorted by `points DESC`, then `exactHits DESC`, then `name ASC`, then `userId ASC`. Accuracy is 100 × exactHits / scoredCount rounded to two decimal places.
  - Accumulates scored predictions for the match across cycles so scores are never wiped when the demo loops.
- **Error Statuses:** `404` match not found.

---

### 1.8 Fan Chat
`POST /api/matches/:id/chat`  
- **Auth:** Required (`Authorization: Bearer <token>`).
- **Rate limit:** **5 messages per 10 seconds** per authenticated user across all matches (including when switching matches). Exceeding returns `429 Too Many Requests` with `Retry-After` header.
- **Request Body:**
  ```json
  {
    "text": "What a cover drive!"
  }
  ```
- **Validation & Moderation Flow:**
  1. Validate `text`: trimmed non-empty string, length 1–280 chars.
  2. Enforce rate limit (5 / 10s).
  3. Run fast deterministic local profanity/abuse filter.
  4. Run AI moderation via `AiProvider.moderateChat(text)` with timeout (2.5s).
  5. If flagged abusive (by local filter **or** AI moderation):
     - Return **`422 Unprocessable Entity`** `{ "error": "Message blocked by moderation", "code": "MODERATION_BLOCKED", "reason": "..." }`.
     - **Never** broadcast over WebSocket.
  6. If AI moderation times out / errors (and local filter passed):
     - Fail safely (do **not** silently broadcast unmoderated content; return `503` so the user can retry cleanly — documented trade-off in `IMPLEMENTATION_PLAN.md`).
  7. If approved: persist in `ChatMessage`, broadcast `{"type":"chat","message":{...}}` to match WS subscribers, and return `201 Created`.
- **Response `201 Created`:**
  ```json
  {
    "message": {
      "id": "clx...",
      "matchId": "demo",
      "userId": "clx...",
      "userName": "Aarav",
      "text": "What a cover drive!",
      "createdAt": "2026-12-22T09:00:12.000Z"
    }
  }
  ```
- **Error Statuses:** `400` validation error, `401` unauthorized, `404` match not found, **`422` abusive message blocked**, `429` rate limit exceeded, `503` moderation service temporarily unavailable.

Both FAN and ADMIN can post. Send only text, on one line, measured in UTF-16 units after trimming. Control characters and invisible-only input fail validation. Treat names and messages as plain text in every client.

A valid authenticated submission consumes one of five slots even if the match lookup, moderation or storage subsequently fails. Invalid input, authentication failures and 429 responses consume no slots. Retry-After is the rounded-up number of seconds until the oldest slot expires. Provider rate limits return 503.

**Public history** — GET /api/matches/:id/chat?limit=50 returns {"messages":[...]} in ascending creation time and ID order. The default and maximum page size is 50, minimum 1. Pass the oldest returned message ID as before to fetch the preceding page, excluding that ID. For example, GET /api/matches/demo/chat?limit=10&before=clx123. History spans demo cycles.

After every WebSocket ready, the dashboard reloads the newest 50. Messages during replay are recovered through this read. The browser merges history, live frames and POST confirmations by ID, retaining the latest 50. Older gaps require paging. Chat has no ball sequence and never advances the replay cursor.

---

### 1.9 Ask the Match (Grounded AI)
`POST /api/matches/:id/ask`  
- **Auth:** Public (rate-limited, e.g., 10 requests/minute per IP to protect free AI quota).
- **Request Body:**
  ```json
  {
    "question": "How many wickets have fallen and what is the run rate?"
  }
  ```
- **Response `200 OK`:**
  ```json
  {
    "answer": "In the current innings, 1 wicket has fallen and the run rate is 13.29.",
    "grounded": true,
    "source": "ai",
    "cycle": 1,
    "asOfSeq": 15
  }
  ```
- **Grounding & Refusal Rules:**
  - Server queries stored match state & ball rows from PostgreSQL first.
  - LLM receives *only* those computed facts and strict instructions:
    - Never invent stats not in the facts.
    - Refuse off-topic or unsupported questions (e.g., player career averages, weather, match history outside this DB).
    - If refusing, respond clearly why (still HTTP `200` with `{"answer": "I can only answer questions about the recorded match data...", "grounded": false, "source": "ai" | "fallback"}`).
  - If the AI provider times out or fails, return a safe honest response (`source: "fallback"` or `"unavailable"`) — **never** label fallback text as AI output.
- **Error Statuses:** `400` invalid question, `404` match not found, `429` rate limit exceeded.

---

### 1.10 Admin Simulate Delivery
`POST /api/matches/:id/simulate`  
- **Auth:** Required (`Authorization: Bearer <token>`) **AND** server-verified `user.role === "ADMIN"`.
- **Request Body (optional):** Allows triggering either a random delivery or a controlled event (great for testing wides, no-balls, wickets, boundaries, and over completion!).
  ```json
  {
    "batterRuns": 4,
    "extraType": "NONE",
    "isWicket": false
  }
  ```
  Empty `{}` simulates a realistic random delivery.
- **Response `201 Created`:**
  ```json
  {
    "ball": { "seq": 16, "...": "..." },
    "match": { "id": "demo", "lastSeq": 16, "overs": "2.3", "...": "..." }
  }
  ```
- **Error Statuses:** `400` invalid payload, `401` missing/invalid token, **`403` forbidden (FAN role)**, `404` match not found.

---

## 2. Helper Endpoints (Additive Only — Do Not Alter Required Routes)

**Readiness** — `GET /api/ready` returns HTTP 200 with `{"status":"ready"}` when the auto-live demo row is reachable and both a simulator tick and a demo publication succeeded within three seconds. Otherwise it returns HTTP 503 with `{"status":"not_ready"}`. The database check has a one-second response budget and shares results for two seconds. Use `GET /api/health` for process liveness, so a temporary database outage does not trigger a liveness restart.

- `GET /api/auth/me` requires a Bearer token and returns `{ "user": { "id": "...", "email": "...", "name": "...", "role": "FAN" } }` with the current server role. Missing, invalid or expired tokens return 401. Signup and login share a 10-request per minute IP limit (429 with Retry-After).
- `GET /api/matches/:id/predictions/me` *(Auth required)* — returns the logged-in fan's predictions for the current match & cycle so the UI can show locked/pending/scored states after refresh.
- `GET /api/matches/:id/chat?limit=50` *(Public)* — returns recent approved chat history so messages persist across page reloads.

---

## 3. WebSocket Protocol

**Endpoint:** `/ws?matchId=<id>&since=<seq>`

- `matchId`: required (must exist in DB, otherwise close with code `4404`).
- `since`: optional integer `>= 0` (default `0`). Replays every ball with `seq > since` in strict ascending order before switching to live events.

### Server → Client Messages

#### A. Ball Delivery (REQUIRED FORMAT)
Every delivery **must** include `"type": "ball"` and `"seq": <increasing integer>`:
```json
{
  "type": "ball",
  "seq": 15,
  "matchId": "demo",
  "cycle": 1,
  "innings": 1,
  "over": 3,
  "legalBallInOver": 2,
  "overLabel": "2.2",
  "isLegal": true,
  "extraType": "NONE",
  "batterRuns": 4,
  "extraRuns": 0,
  "totalRuns": 4,
  "isWicket": false,
  "wicketType": null,
  "batterName": "R. Sharma",
  "bowlerName": "M. Siraj",
  "inningsRuns": 31,
  "inningsWickets": 1,
  "legalBallsBowled": 14,
  "overs": "2.2",
  "runRate": 13.29,
  "targetRuns": null,
  "currentInnings": 1,
  "currentOver": 3,
  "nextOpenOver": 4,
  "commentary": null,
  "commentarySource": "pending",
  "createdAt": "2026-12-22T09:00:03.000Z"
}
```

#### B. Async Commentary Update (Non-Blocking AI)
```json
{
  "type": "commentary",
  "matchId": "demo",
  "seq": 15,
  "text": "Crisp drive through extra cover races away for four.",
  "source": "ai"
}
```
(`source` is `"ai"` or `"fallback"` — UI labels them differently!)

#### C. Chat Message (Approved Only)
```json
{
  "type": "chat",
  "matchId": "demo",
  "message": {
    "matchId": "demo",
    "id": "clx...",
    "userId": "clx...",
    "userName": "Aarav",
    "text": "What a cover drive!",
    "createdAt": "2026-12-22T09:00:12.000Z"
  }
}
```

#### D. Leaderboard Update (Sent After Over Scores)
```json
{
  "type": "leaderboard",
  "matchId": "demo",
  "cycle": 1,
  "asOfSeq": 19,
  "scoredInnings": 1,
  "scoredOver": 3,
  "actualRuns": 9,
  "actualBucket": "6-10",
  "leaderboard": [
    {
      "rank": 1,
      "userId": "clx...",
      "name": "Aarav",
      "points": 23,
      "accuracy": 66.67,
      "scoredCount": 3,
      "exactHits": 2,
      "adjacentHits": 1
    }
  ]
}
```

#### E. Match Snapshot / Cycle Change (Optional Control Event)
```json
{
  "type": "match_state",
  "matchId": "demo",
  "cycle": 2,
  "currentInnings": 1,
  "currentOver": 1,
  "nextOpenOver": 2,
  "runs": 0,
  "wickets": 0,
  "overs": "0.0",
  "runRate": 0,
  "targetRuns": null,
  "event": "cycle_started"
}
```

### Zero-Gap, Zero-Duplicate Replay Algorithm
1. On connection, immediately register the socket in `REPLAYING` mode with an in-memory `replayBuffer`.
2. Any live event emitted while the DB query is running goes into `replayBuffer` (not straight to the socket).
3. Query Postgres for all `Ball` rows where `matchId = ? AND seq > since ORDER BY seq ASC`.
4. Send each DB ball in order and track `lastSentSeq`.
5. Drain `replayBuffer`, skipping any ball with `seq <= lastSentSeq` (prevents duplicates!).
6. Switch socket to `LIVE` mode. All future live balls check `ball.seq > lastSentSeq` before sending.
7. Client also deduplicates by `lastSeqRef` and reconnects with exponential backoff + jitter using `?matchId=demo&since=<lastSeq>`.

## Phase 3 implementation notes

- Public match snapshots include `firstInningsRuns`, `striker`, `nonStriker`, `bowler`, `result` and `previousResult`. Player fields are null at full time. The last chase score is visible as COMPLETED until the next delivery opens a new cycle. The list also recovers the previous result from both innings' last persisted deliveries. The final ball of innings one retains its original score while the returned match snapshot opens the chase.
- Over numbers are one-based. `currentOver` tracks the most recently started over, initially 1. Before the first delivery `nextOpenOver` is 1. Even an opening wide starts the over. A wide or no-ball shows the upcoming ball position in `overLabel`, with `legalBallInOver: null`. The scoreboard `overs` counts legal balls only.
- The history cursor is a decimal integer from 0 through 2147483647 (PostgreSQL Int). Omitting it starts at zero. Results cover all cycles after the cursor, ordered by sequence. Commentary remains null with source `pending` in this phase.
- Simulation accepts no body or an empty object for a weighted random delivery. A nonempty body controls the delivery. Optional fields are `batterRuns` (integer 0–6), `extraType` (NONE, WIDE, NO_BALL), `isWicket` (boolean) and `additionalRuns` (integer 0–4, for wides only). Omitted fields default to zero, NONE or false. Wickets are bowled on legal dots. Wides cannot include batter runs. Invalid combinations, unknown fields and client-assigned sequences return 400.

## Phase 4 implementation notes

The public read-only stream implements A and a ready message under E. Phase 5 adds D and Phase 6 adds C. B remains future work. Browser clients use the API origin or the Vite proxy, with wss on HTTPS.

- Use one matchId (1–128 ASCII letters, digits, underscores or hyphens) and at most one since (decimal 0–2147483647, default 0). Extra parameters, invalid values and future cursors close with 4400. Unknown matches close with 4404. The path must be /ws.
- Each flat ball message above also includes a match object with the post-delivery scoreboard, players and result. The client carries previousResult forward from HTTP or the preceding full-time frame. A final first-innings ball and its chase scoreboard can have different innings numbers.
- Register before reading Match.lastSeq. Replay through that fixed sequence in pages of 128, rebuilding the score from the first affected cycle. Sort buffered events and skip overlaps. A jump during live delivery triggers database catch-up. Incomplete replay closes with 1011.
- After draining, send {"type":"match_state","event":"ready","matchId":"demo","lastSeq":15} with the actual cursor. This control message never advances the client cursor. Only consecutive ball frames advance it.
- Ping every 30 seconds and terminate peers still awaiting pong on the next check. Client messages close with 1008 (oversized frames may close with 1009). More than 512 buffered deliveries or a send exceeding the 1 MiB queue budget closes with 1013. Shutdown uses 1001.
- The dashboard loads the newest 30 balls through the HTTP snapshot sequence and opens the stream from that cursor. It keeps the last score on disconnect, retries with jitter up to 15 seconds, and reconnects on gaps or 15 seconds of silence. The timeline shows up to 30 balls in the current cycle.

## Phase 5 prediction and leaderboard details

- POST accepts only the three fields in §1.6. The dashboard optionally sends X-Match-Cycle as a stale-window check. A mismatch returns 409. The server always assigns the stored cycle from the locked match row. Without the header, the request applies to the current server window.
- Both a delivery and a prediction acquire SELECT FOR UPDATE on the same match. The writer holding the lock first determines which window applies. The existing unique key includes match, cycle, fan, innings and over. A duplicate insert returns 409.
- The sixth legal ball triggers a sum of totalRuns across all rows in that over, including extras. In the delivery transaction a single conditional update changes only OPEN rows to SCORED and stores actualRuns, actualBucket, pointsAwarded and scoredAt. A retry cannot award points again. Settlement uses the saved ball’s cycle and innings even when the match has already advanced to the chase.
- An innings ending before six legal balls leaves unfinished and unplayed picks unscored. They stay OPEN in storage with null points and are excluded from rankings and accuracy. The private endpoint flags them as unscored once the innings ends. Expired windows never reopen in that cycle.
- GET /api/matches/:id/predictions/me requires FAN authentication. The response contains cycle and predictions for this fan in that cycle, newest innings and over first. Each row includes the §1.6 response fields plus actualRuns, actualBucket and unscored. The dashboard derives submitted versus locked from the current window. The endpoint disables caching.
- The public leaderboard aggregates SCORED rows across cycles. Fans without settlements are absent. Rank starts at 1. The only public user fields are userId and display name.
- When settlement changes rows, the server sends the ball first and then the §3.D leaderboard message after commit. It includes cycle, asOfSeq (the final ball sequence), scoredInnings, scoredOver, actualRuns and actualBucket. The leaderboard frame does not advance the ball cursor. No private picks or credentials are broadcast.
- Reconnect replays balls. At every ready message the dashboard reloads standings and the signed-in fan’s current picks over HTTP. Each new settlement replaces the displayed standings and refreshes private results. No historical leaderboard frames are required.

## Phase 7B implementation notes

The earlier pending-only description was for Phase 3. No URL, authentication rule or request shape changed.

- Newly committed ball frames initially carry null commentary and source `pending`. The existing commentary frame in section B is emitted after the conditional database update. Its independent sequence identifies a delivery and never advances the ball cursor. Real output uses `ai` and local text uses `fallback`. A recorded four might produce "Four runs!" without any shot location. Descriptive examples above do not authorize inventing a shot.
- History and replay carry stored annotations. Reconnect with the last delivery sequence. During replay the server buffers annotations for unseen balls. After ready the client re-reads history from immediately before the first visible pending sequence. It merges missing text by match and sequence and ignores duplicate or stale events. This also covers an update between HTTP snapshot and subscription.
- Ask remains public. POST one JSON question (1 to 240 trimmed characters, no controls or extra keys, no query parameters). Each IP has 10 requests per minute. Errors use 400, 404 and 429 as above. See section 1.9 for the success shape.
- The server reads the current cycle under repeatable read. The score, leading batter, wickets, boundary counts and rates refer to the current innings. The last six events may cross innings within the same cycle. Overs bowled use legal deliveries. Current over is one-based. Ask about the first innings total, chase requirement, match result or match summary for wider context.
- The supported English question patterns are deliberately narrow. Unsupported or injected questions return HTTP 200 with grounded false, source fallback and a refusal. Supported answers include cycle and asOfSeq. A validated model sentence uses source ai. Local facts, unverified wording, timeout and unavailability use source fallback. No raw question, personal name or chat history enters the generation prompt.
- A bounded cache shares requests only for identical match, cycle, sequence and computed facts. Each request checks the persisted snapshot before lookup. Answers retain their original asOfSeq even if another delivery lands during generation.

## Phase 10A innings summary details

- `GET /api/matches/:id/summaries?cycle=<n>` *(Public)* returns `{ matchId, cycle, summaries: [...] }` for the specified cycle (defaults to the match's current `cycle`). Unknown match returns `404`; invalid match ID or cycle returns `400`.
- Each summary entry contains `{ type: "summary", matchId, cycle, innings, source: "pending" | "ai" | "fallback", headline, highlights: [3 items], facts, asOfSeq, updatedAt }`.
- Uniqueness is enforced per `(matchId, cycle, innings)`. Real-time updates broadcast `type: "summary"` over `/ws?matchId=<id>` without advancing the ball replay cursor.
- Summaries use a separate persistent quota task (`"summary"`, controlled by `SUMMARY_PROVIDER`, default `"disabled"`, `500` Cloudflare neurons/day, `100` requests/day, `10` RPM). The AI selects & ranks 3 unique candidate highlight IDs and a `templateStyle` (`balanced`, `concise`, `analytical`), while the server renders all statistics, names, match outcomes, and cricket wording deterministically. On timeout, quota exhaustion, or invalid/duplicate/unknown selections, the server stores and broadcasts `source: "fallback"`.
- On restart, the worker recovers unfinished `PENDING` rows and reconciles missing completed innings only for the current and immediately preceding cycle (never backfilling all historical innings).

## Phase 10B multi-instance Redis Pub/Sub details

- Optional `REDIS_URL` (`redis://` or TLS `rediss://`) enables Redis Pub/Sub distribution across backend instances via `krikbuzz:match:<matchId>` channels with loop prevention (`origin: instanceId`) and per-match `seq` deduplication. Leaving `REDIS_URL` unset keeps the default single-instance in-process mode.
- Exactly one backend instance should run with `ENABLE_SIMULATOR=true` (no automatic leader election). On read-only replicas (`ENABLE_SIMULATOR=false`), `POST /api/matches/demo/simulate` returns HTTP `409 Conflict` (`{ error: "...", code: "READ_ONLY_REPLICA" }`).
- `GET /api/ready` returns `503 not_ready` when Redis is disconnected (`stage: "readiness.redis_disconnected"`), while preserving the existing `GET /api/health` contract.
- When the Redis subscriber reconnects, existing open WebSocket connections automatically trigger PostgreSQL `replay()` from their cursor to recover missed deliveries in strict ascending `seq` order without manual page refresh.

## Phase 10C Web Push wicket notifications

- `GET /api/push/config` *(Public)* returns `{ enabled: boolean, publicKey: string | null }`. Gracefully returns `{ enabled: false, publicKey: null }` when VAPID credentials are absent.
- `GET /api/push/matches/:id/status` *(Auth required)* returns `{ subscribed: boolean, count: number }` for the current user and match.
- `POST /api/push/matches/:id/subscribe` *(Auth required, rate-limited 20/min)* validates the push subscription endpoint against an HTTPS allowlist (SSRF protection; HTTP `localhost`/`127.0.0.1` permitted only outside production) and upserts `(userId, matchId, endpoint)`.
- `POST /api/push/matches/:id/unsubscribe` *(Auth required, rate-limited 20/min)* deletes only subscriptions owned by the authenticated user for the given match and endpoint.
- Notifications trigger strictly on committed wicket deliveries (`isWicket === true`) on the single writer instance (`ENABLE_SIMULATOR=true`), never during replay/reconnect. Expired endpoints returning HTTP `404` or `410` are pruned automatically.
- Dispatch deduplicates subscriptions by `endpoint` (shared browser receives at most one alert per wicket across accounts), uses process-local `seq` deduplication (`256` recent IDs), and caps queries at `256` subscriptions per match per wicket.

## Phase 10D installable PWA & offline scorecard

- `client/public/manifest.webmanifest` defines `Krikbuzz Live` (`short_name: "Krikbuzz"`, `display: "standalone"`, `192x192`, `512x512`, and `maskable` icons).
- A Vite build plugin (`krikbuzzPrecache` in `client/vite.config.ts`) injects all emitted hashed `/assets/*` JS, CSS, and media files into `dist/sw.js` with a deterministic SHA-256 `CACHE_VERSION`, preserving all Phase 10C `push` and `notificationclick` handlers and excluding all non-`GET`, cross-origin, `/api/*`, and `/ws*` requests.
- `client/src/offline.ts` persists only the latest public synchronized match snapshot (`match` + cycle-consistent `balls` + `syncedAt`) in `localStorage` (`krikbuzz:offline-snapshot:v1`). Never caches JWTs, credentials, private predictions, or authenticated API responses.

## Phase 10E Voice Ask

- Client-only enhancement using native browser `SpeechRecognition` / `webkitSpeechRecognition` with zero new backend endpoints, database fields, or dependencies.
- Recognized speech populates the editable question input and never auto-submits; all submissions flow through the existing `POST /api/matches/:id/ask` validation, grounding, and rate limits.
- Recognition stops automatically on navigation (`hashchange`), `offline` transition, logout/unmount, and question submission. No audio or transcripts are stored by Krikbuzz.
