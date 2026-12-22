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
- **Auth:** Required (`Authorization: Bearer <token>`, any authenticated user).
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
  - **Lock rule:** Rejected with `409 Conflict` if the over has already started or finished (i.e., `innings < match.currentInnings`, or `innings === match.currentInnings && over <= match.currentOver`).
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
- **Error Statuses:** `400` invalid input, `401` missing/invalid token, `404` match not found, `409` over locked or duplicate prediction.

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
        "scoredCount": 3,
        "exactHits": 2,
        "adjacentHits": 1
      }
    ]
  }
  ```
  - Sorted by `points DESC`, then `exactHits DESC`, then `name ASC`.
  - Accumulates scored predictions for the match across cycles so scores are never wiped when the demo loops.
- **Error Statuses:** `404` match not found.

---

### 1.8 Fan Chat
`POST /api/matches/:id/chat`  
- **Auth:** Required (`Authorization: Bearer <token>`).
- **Rate limit:** **5 messages per 10 seconds** per `(userId, matchId)`. Exceeding returns `429 Too Many Requests` with `Retry-After` header.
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

> **Helper read endpoint (non-conflicting addition for UI reload):**  
> `GET /api/matches/:id/chat?limit=50` — returns recent persisted approved chat messages (`{ "messages": [...] }`).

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

The public read-only stream implements A and a ready message under E. B, C and D remain future work. Browser clients use the API origin or the Vite proxy, with wss on HTTPS.

- Use one matchId (1–128 ASCII letters, digits, underscores or hyphens) and at most one since (decimal 0–2147483647, default 0). Extra parameters, invalid values and future cursors close with 4400. Unknown matches close with 4404. The path must be /ws.
- Each flat ball message above also includes a match object with the post-delivery scoreboard, players and result. The client carries previousResult forward from HTTP or the preceding full-time frame. A final first-innings ball and its chase scoreboard can have different innings numbers.
- Register before reading Match.lastSeq. Replay through that fixed sequence in pages of 128, rebuilding the score from the first affected cycle. Sort buffered events and skip overlaps. A jump during live delivery triggers database catch-up. Incomplete replay closes with 1011.
- After draining, send {"type":"match_state","event":"ready","matchId":"demo","lastSeq":15} with the actual cursor. This control message never advances the client cursor. Only consecutive ball frames advance it.
- Ping every 30 seconds and terminate peers still awaiting pong on the next check. Client messages close with 1008 (oversized frames may close with 1009). More than 512 buffered deliveries or a send exceeding the 1 MiB queue budget closes with 1013. Shutdown uses 1001.
- The dashboard loads the newest 30 balls through the HTTP snapshot sequence and opens the stream from that cursor. It keeps the last score on disconnect, retries with jitter up to 15 seconds, and reconnects on gaps or 15 seconds of silence. The timeline shows up to 30 balls in the current cycle.
