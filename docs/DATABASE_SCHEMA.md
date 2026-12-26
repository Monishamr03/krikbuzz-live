# Proposed Database Schema — Krikbuzz Live

**Database:** PostgreSQL  
**ORM:** Prisma ORM

This document explains *what* data we store, *why* each table and constraint exists, and how we prevent race conditions (two requests happening at the exact same millisecond).

---

## 1. Plain-Language Overview (ER Diagram)

Think of our database like 5 neatly organized spreadsheets connected by IDs:

- **User**: Everyone who signs up (`FAN` or `ADMIN`).
- **Match**: A cricket match (including the always-live `demo` match). Holds the *current* scoreboard snapshot, `lastSeq`, and `cycle`.
- **Ball**: Every single delivery ever bowled, numbered forever (`seq` = 1, 2, 3, ...).
- **Prediction**: Each fan's guess for the next over's runs bucket (`0-5`, `6-10`, `11+`).
- **ChatMessage**: Approved fan chat messages shown in the match room.

```mermaid
erDiagram
    USER ||--o{ PREDICTION : places
    USER ||--o{ CHAT_MESSAGE : sends
    MATCH ||--o{ BALL : records
    MATCH ||--o{ PREDICTION : tracks
    MATCH ||--o{ CHAT_MESSAGE : hosts

    USER {
        string id PK
        string email UK
        string name
        string passwordHash
        enum role "FAN | ADMIN"
        datetime createdAt
    }

    MATCH {
        string id PK "e.g. 'demo'"
        string title
        string teamA
        string teamB
        string format "T20 | DEMO_MINI"
        int maxOversPerInnings
        enum status "LIVE | COMPLETED"
        int cycle "starts at 1, increments on loop"
        int lastSeq "never resets"
        int currentInnings "1 or 2"
        int currentOver "1-based over in progress"
        int runs
        int wickets
        int legalBallsBowled
        int targetRuns "nullable"
        boolean isAutoLive
        datetime updatedAt
    }

    BALL {
        string id PK
        string matchId FK
        int seq "unique per match, never resets"
        int cycle
        int innings "1 or 2"
        int over "1-based"
        int legalBallInOver "1..6 or null for illegal"
        boolean isLegal
        enum extraType "NONE | WIDE | NO_BALL | BYE | LEG_BYE"
        int batterRuns
        int extraRuns
        int totalRuns
        boolean isWicket
        string wicketType "nullable"
        string batterName
        string bowlerName
        int inningsRuns "snapshot after ball"
        int inningsWickets "snapshot after ball"
        int legalBallsBowled "snapshot after ball"
        string commentary "nullable until ready"
        enum commentarySource "PENDING | AI | FALLBACK"
        datetime createdAt
    }

    PREDICTION {
        string id PK
        string matchId FK
        int cycle "server-derived from Match.cycle"
        string userId FK
        int innings
        int over
        enum bucket "ZERO_FIVE | SIX_TEN | ELEVEN_PLUS"
        enum status "OPEN | SCORED"
        int actualRuns "nullable"
        enum actualBucket "nullable"
        int pointsAwarded "nullable (0, 3, or 10)"
        datetime createdAt
        datetime scoredAt "nullable"
    }

    CHAT_MESSAGE {
        string id PK
        string matchId FK
        string userId FK
        string text
        enum moderationStatus "APPROVED | BLOCKED"
        string moderationReason "nullable"
        datetime createdAt
    }
```

---

## 2. Key Design Decisions (Explained Simply)

### A. Why `cycle` + `lastSeq` both exist on `Match`
- The `demo` match loops forever. When an innings/match finishes, we start a fresh match scorecard **without erasing history or resetting `seq`**.
- `lastSeq` **always goes up** (`1, 2, 3, ... 48, 49, 50 ...`). That way WebSocket clients reconnecting with `?since=48` never get confused after a loop!
- `cycle` goes `1 → 2 → 3 ...` every time the demo match loops.
- Predictions use the unique rule: `(matchId, cycle, userId, innings, over)`.
  - Inside Cycle 1, a fan can predict Innings 1 Over 3 **only once**.
  - When Cycle 2 starts, the same fan can predict Innings 1 Over 3 **again**, because `cycle` is now `2`. No old predictions are deleted, and uniqueness holds across every cycle forever!

### B. Why `Ball` stores a scoreboard snapshot (`inningsRuns`, `inningsWickets`, `legalBallsBowled`)
- Imagine a fan disconnects for 30 seconds and misses 10 balls.
- When they reconnect, the server replays those 10 `Ball` rows in order.
- Because each `Ball` stores the exact score *after* that delivery, the client updates its scoreboard instantly without re-summing the whole match history or risking a mismatch.

### C. How Wides and No-Balls Are Modeled
- A normal dot/run ball has `isLegal = true`, `extraType = NONE`, `extraRuns = 0`, `batterRuns = 0..6`, `totalRuns = batterRuns`.
- A **wide** has `isLegal = false`, `extraType = WIDE`, `extraRuns = 1 + additionalRuns`, `batterRuns = 0`, `totalRuns = extraRuns`. Legal balls do **not** increment.
- A **no-ball** has `isLegal = false`, `extraType = NO_BALL`, `extraRuns = 1`, `batterRuns = 0..6`, `totalRuns = 1 + batterRuns`. Legal balls do **not** increment.
- **Overs display** is always derived from `legalBallsBowled`:
  - `completedOvers = Math.floor(legalBallsBowled / 6)`
  - `ballsInCurrentOver = legalBallsBowled % 6`
  - Display: `"${completedOvers}.${ballsInCurrentOver}"` (e.g., `19` legal balls = `"3.1"` overs).
- **Run rate**:
  - If `legalBallsBowled === 0`, run rate is `0.00` (avoid dividing by zero!).
  - Otherwise: `inningsRuns / (legalBallsBowled / 6)` rounded to 2 decimals.

### D. How AI Commentary Avoids Blocking Scoring
- A new `Ball` row is first inserted with `commentary = null` and `commentarySource = PENDING`.
- The transaction commits immediately and broadcasts the ball over WebSocket.
- Later (typically 0.5–3s), the async AI worker updates that row to `commentary = "..."` and `commentarySource = AI` (or `FALLBACK` if the AI provider timed out/failed) and sends a separate `"commentary"` WebSocket event.
- That way, even if Gemini/Groq goes completely offline, **the live scoreboard never stops or slows down**.

### E. Keeping Blocked Chat Out of the Live Feed
- Two valid options:
  1. Do not insert blocked messages at all (just return HTTP `422`).
  2. Insert blocked messages with `moderationStatus = BLOCKED` for admin audit, and **strictly filter `WHERE moderationStatus = 'APPROVED'`** in every read query.
- Proposed choice: Store `BLOCKED` rows *only* if helpful for audit/debugging without exposing them to anyone (never returned in history, never broadcast over WebSocket). In fact, for minimum storage and simplicity in INR 0–500 tier, we can keep a `moderationStatus` column defaulting to `APPROVED`, and **do not persist abusive messages** (just log a sanitized metric + return HTTP `422`), OR keep `moderationStatus` if judges want to see moderation audit records. Let's confirm which you prefer before building! (Default recommendation: **do not persist abusive text** in DB — cleaner privacy and smaller DB, still strictly returns HTTP `422` and never broadcasts.)

---

## 3. Proposed `schema.prisma` Blueprint

> Blueprint only — not yet generated into `server/prisma/schema.prisma`.

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum UserRole {
  FAN
  ADMIN
}

enum MatchStatus {
  LIVE
  COMPLETED
}

enum ExtraType {
  NONE
  WIDE
  NO_BALL
  BYE
  LEG_BYE
}

enum CommentarySource {
  PENDING
  AI
  FALLBACK
}

enum PredictionBucket {
  ZERO_FIVE    // API value: "0-5"
  SIX_TEN      // API value: "6-10"
  ELEVEN_PLUS  // API value: "11+"
}

enum PredictionStatus {
  OPEN
  SCORED
}

model User {
  id           String        @id @default(cuid())
  email        String        @unique
  name         String
  passwordHash String
  role         UserRole      @default(FAN)
  createdAt    DateTime      @default(now())

  predictions  Prediction[]
  chatMessages ChatMessage[]

  @@index([role])
}

model Match {
  id                 String        @id // e.g., "demo"
  title              String
  teamA              String
  teamB              String
  battingTeam        String
  bowlingTeam        String
  maxOversPerInnings Int           @default(4) // Short T4 demo loop so overs/cycles rotate quickly
  status             MatchStatus   @default(LIVE)
  cycle              Int           @default(1)
  lastSeq            Int           @default(0)
  currentInnings     Int           @default(1)
  currentOver        Int           @default(1) // 1-based over currently in progress
  runs               Int           @default(0)
  wickets            Int           @default(0)
  legalBallsBowled   Int           @default(0)
  firstInningsRuns   Int?
  targetRuns         Int?
  isAutoLive         Boolean       @default(false)
  createdAt          DateTime      @default(now())
  updatedAt          DateTime      @updatedAt

  balls              Ball[]
  predictions        Prediction[]
  chatMessages       ChatMessage[]
}

model Ball {
  id               String           @id @default(cuid())
  matchId          String
  seq              Int
  cycle            Int
  innings          Int
  over             Int              // 1-based over number
  legalBallInOver  Int?             // 1..6 for legal balls; null for wide/no-ball
  isLegal          Boolean
  extraType        ExtraType        @default(NONE)
  batterRuns       Int              @default(0)
  extraRuns        Int              @default(0)
  totalRuns        Int
  isWicket         Boolean          @default(false)
  wicketType       String?
  batterName       String
  bowlerName       String
  inningsRuns      Int
  inningsWickets   Int
  legalBallsBowled Int
  commentary       String?
  commentarySource CommentarySource @default(PENDING)
  createdAt        DateTime         @default(now())

  match            Match            @relation(fields: [matchId], references: [id], onDelete: Cascade)

  @@unique([matchId, seq])
  @@index([matchId, seq])
  @@index([matchId, cycle, innings, over])
}

model Prediction {
  id            String           @id @default(cuid())
  matchId       String
  cycle         Int
  userId        String
  innings       Int
  over          Int              // 1-based over predicted
  bucket        PredictionBucket
  status        PredictionStatus @default(OPEN)
  actualRuns    Int?
  actualBucket  PredictionBucket?
  pointsAwarded Int?
  createdAt     DateTime         @default(now())
  scoredAt      DateTime?

  match         Match            @relation(fields: [matchId], references: [id], onDelete: Cascade)
  user          User             @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([matchId, cycle, userId, innings, over])
  @@index([matchId, cycle, innings, over, status])
  @@index([matchId, userId, status])
}

model ChatMessage {
  id        String   @id @default(cuid())
  matchId   String
  userId    String
  text      String
  createdAt DateTime @default(now())

  match     Match    @relation(fields: [matchId], references: [id], onDelete: Cascade)
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([matchId, createdAt])
}
```

> **Note on demo `maxOversPerInnings`:** Using 4 overs per innings (instead of 20) makes an entire 2-innings cycle take ~2.5–3 minutes at 1 ball every 3 seconds. That means judges can actually *watch* multiple overs score predictions, an innings break, a target chase, and a full cycle reset during a quick demo! This is configurable per match row.

---

## 4. Database-Level Concurrency & Transaction Safety

| Operation | Risk if done naively | How Postgres + Prisma makes it safe |
| --- | --- | --- |
| Recording a ball & assigning `seq` | Two balls could read `lastSeq = 10` and both write `seq = 11` | Single `prisma.$transaction`: atomically lock/update `Match` (`lastSeq = lastSeq + 1`), compute next score state, insert `Ball`. `@@unique([matchId, seq])` backs it up as a hard safety net. |
| Submitting a prediction | Fan double-clicks Submit and creates 2 predictions for the same over | `prisma.$transaction`: read `Match` (`cycle`, `currentInnings`, `currentOver`), verify `over` has not started, insert `Prediction`. `@@unique([matchId, cycle, userId, innings, over])` throws Prisma `P2002` on duplicates → return clean HTTP `409 Conflict`. |
| Locking prediction right as over starts | Request checks "over 3 hasn't started" 1ms before ball 1 of over 3 commits | Inside the prediction transaction, acquire row-level lock on `Match` (`SELECT ... FOR UPDATE` via `$queryRaw`) so ball commit and prediction submit serialize cleanly per match. |
| Scoring predictions when over completes | Double-scoring an over awards 20 points instead of 10 | Inside the same transaction that commits the 6th legal ball of an over, query `WHERE status = 'OPEN'`, compute exact total runs for `(matchId, cycle, innings, over)` from `Ball` rows, and update rows to `status = 'SCORED'`. |
| Leaderboard aggregation | Stale points or wrong tie order | Indexed SQL `GROUP BY userId` over `Prediction WHERE matchId = ? AND status = 'SCORED'`, ordered by `totalPoints DESC, exactHits DESC, userName ASC`. |

---

## 5. Additive Phase 7B–10C Tables (Implemented & Applied on Neon)

The live Prisma schema ([server/prisma/schema.prisma](../server/prisma/schema.prisma)) includes four additive migrations beyond the initial blueprint:

- **`AiQuotaState`** *(Phase 7B — `20261225000000_ai_reliability`)*: Tracks per-provider rolling recent call timestamps (`recent` JSON) and durable upstream `cooldownUntil` timestamps.
- **`AiQuotaDay`** *(Phase 7B)*: Composite PK `(provider, task, day)` tracking daily `requests`, `estimatedUsage`, `reportedInput`, `reportedOutput`, `reportedCalls`, `failures`, `exhausted`, `approvals`, and `rejections`. Separate tasks: `commentary`, `ask`, `moderation`, and `summary`.
- **`InningsSummary`** *(Phase 10A — `20261226000000_innings_summary`)*: Stores grounded 3-highlight summaries with `@@unique([matchId, cycle, innings])`, `source` (`PENDING` | `AI` | `FALLBACK`), `headline`, `highlights` (JSON), authoritative `facts` (JSON), `asOfSeq`, `attempts`, and `retryAt` lease column.
- **`PushSubscription`** *(Phase 10C — `20261226010000_push_subscriptions`)*: Stores authenticated Web Push subscriptions linked to `User` and `Match` with `@@unique([userId, matchId, endpoint])`, `endpoint`, `p256dh`, and `auth`, plus indexes on `matchId` and `endpoint`.
