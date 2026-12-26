# Architecture — Krikbuzz Live

This document explains how **Krikbuzz Live** is designed, how data stays consistent under concurrency and failures, and how the current single-writer implementation differs from future large-scale deployment targets.

---

## 1. Complete System Architecture

```mermaid
flowchart LR
    Browser["React + Vite PWA\n(Match Centre, Offline Cache, Push SW)"]
    WS["Native WebSocket Server\n(/ws?matchId&since)"]
    API["Express 5 REST API\n(Auth, Matches, Predictions, Chat, Ask, Summaries, Push)"]
    Sim["Single-Writer Simulator\n(ENABLE_SIMULATOR=true)"]
    Workers["Async Background Workers\n(Commentary, Innings Summary, Web Push)"]
    DB[("Neon PostgreSQL\n(ap-southeast-1)")]
    Redis[("Optional Redis Pub/Sub\n(TLS rediss://)")]
    AI["AI Providers\n(Cloudflare Granite / Groq / Gemini)"]
    FCM["Browser Push Services\n(FCM / Mozilla / Apple)"]

    Browser <-->|"HTTPS JSON"| API
    Browser <-->|"WSS JSON"| WS
    Sim -->|"Atomic CTE Tx"| DB
    API <-->|"Prisma Transactions"| DB
    Workers <-->|"Leased Jobs & Quotas"| DB
    Workers -->|"Bounded HTTP"| AI
    Workers -->|"VAPID Web Push"| FCM
    Sim -->|"Post-Commit"| Redis
    API -->|"Post-Commit"| Redis
    Workers -->|"Post-Commit"| Redis
    Redis -->|"Fan-Out"| WS
    Sim -.->|"In-Process (no Redis)"| WS
```

**Why this stack was chosen**:
- **React + Vite + TypeScript**: Fast strict-typed builds, clean component boundaries, and straightforward PWA asset precaching.
- **Node.js + Express 5 + native `ws`**: Matches the competition's native WebSocket contract with minimal overhead and zero Socket.io lock-in.
- **PostgreSQL + Prisma 6.19.3**: ACID transactions, `SELECT ... FOR UPDATE` row locking, and unique constraints guarantee zero duplicate sequences or double-scored predictions. Redundant duplicate indexes (`Ball_matchId_seq_idx`, `InningsSummary_matchId_cycle_innings_idx`) were removed via `20261226020000_drop_redundant_indexes` while preserving valid unique constraints (`Ball_matchId_seq_key`, `InningsSummary_matchId_cycle_innings_key`).
- **Neon Singapore (`ap-southeast-1`)**: Serverless Postgres with PgBouncer pooling for low-latency co-located cloud deployment. *Note*: Continuous hosting through January 31, 2027 is not guaranteed by storage optimization alone — Neon free compute (`100 CU-hours/month` at `0.25 CU` continuous = `6.0 CU-hours/day`) and Railway trial credits (`$4.98` remaining, `30` days displayed) remain separate constraints.

---

## 2. Database Entity Relationships

```mermaid
erDiagram
    User ||--o{ Prediction : places
    User ||--o{ ChatMessage : posts
    User ||--o{ PushSubscription : registers
    Match ||--o{ Ball : records
    Match ||--o{ Prediction : tracks
    Match ||--o{ ChatMessage : hosts
    Match ||--o{ InningsSummary : summarizes
    Match ||--o{ PushSubscription : notifies

    Match {
        string id PK
        int cycle
        int lastSeq
        int currentInnings
        int currentOver
        int runs
        int wickets
        int legalBallsBowled
        enum status
    }
    Ball {
        string id PK
        string matchId FK
        int seq
        int cycle
        int innings
        int over
        enum commentarySource
    }
    Prediction {
        string id PK
        string matchId FK
        int cycle
        string userId FK
        int innings
        int over
        enum bucket
        enum status
        int pointsAwarded
    }
    InningsSummary {
        string id PK
        string matchId FK
        int cycle
        int innings
        enum source
        json highlights
    }
    PushSubscription {
        string id PK
        string userId FK
        string matchId FK
        string endpoint
    }
    AiQuotaState {
        string provider PK
        json recent
        datetime cooldownUntil
    }
    AiQuotaDay {
        string provider PK
        string task PK
        string day PK
        int requests
        float estimatedUsage
    }
```

---

## 3. Ball Generation, Atomic Persistence & Broadcast

```mermaid
sequenceDiagram
    participant Sim as Simulator (Single Writer)
    participant DB as PostgreSQL (Neon)
    participant Cache as In-Memory Innings Cache
    participant Bus as EventBus (Local / Redis)
    participant WS as WebSocket Clients
    participant AI as Async Commentary / Summary / Push

    Sim->>DB: BEGIN + SELECT Match FOR UPDATE
    Sim->>Cache: Validate (cycle, innings, lastSeq)
    alt Cache Miss or After Failure
        Sim->>DB: SELECT innings balls ORDER BY seq
    end
    Sim->>DB: Atomic CTE (INSERT Ball + UPDATE Match)
    opt 6th legal ball
        Sim->>DB: Conditional UPDATE Prediction OPEN → SCORED
    end
    Sim->>DB: COMMIT
    Sim->>Cache: Update post-commit cache
    Sim->>Bus: Publish ball (+ settlement if scored)
    Bus->>WS: Broadcast strictly post-commit
    Bus-->>AI: Async enqueue (never blocks simulator)
```

- **Persistent `seq` across cycles**: `Match.lastSeq` increments forever while `Match.cycle` increments on each new demo match. Reconnecting clients never confuse Cycle 2 with Cycle 1.
- **Ambiguous-commit recovery**: If a write throws after entering the persistence/commit stage (excluding deterministic `P2002`), `historyCache` is invalidated and `unpublishedFloor` records the lowest unconfirmed `seq`. On the next tick, if PostgreSQL already committed that delivery, `recordDelivery` replays `[floor .. current.lastSeq]` in ascending order **before** publishing the next ball.

---

## 4. Client Disconnection & Ordered Replay

```mermaid
sequenceDiagram
    participant Client as Browser / WS Client
    participant Stream as WS Handler (/ws)
    participant DB as PostgreSQL

    Client->>Stream: Connect /ws?matchId=demo&since=100
    Stream->>Stream: Register in REPLAYING mode + buffer live events
    Stream->>DB: Read Match.lastSeq (e.g., 104) & replay 101..104
    Stream->>Client: Send 101, 102, 103, 104 in ascending order
    Stream->>Stream: Drain buffered live events where seq > 104
    Stream->>Client: Send {"type":"match_state","event":"ready","lastSeq":104}
    Stream->>Stream: Switch to LIVE mode
    Client->>Client: Reconcile pending commentary, leaderboard & chat via HTTP
```

When Redis is enabled and the subscriber reconnects after an outage, `bus.onReconnect()` automatically triggers `queueReplay()` for all open WebSocket connections so missed balls are recovered without manual page refresh.

---

## 5. Prediction Locking & Settlement

```mermaid
flowchart TD
    Submit["POST /api/matches/:id/predictions"] --> TxLock["BEGIN + SELECT Match FOR UPDATE"]
    TxLock --> Check["Validate cycle header, current innings & nextOpenOver"]
    Check -->|"Expired / Locked / Wrong Cycle"| Reject409["HTTP 409 Conflict"]
    Check -->|"Open Window"| Insert["INSERT Prediction\nUNIQUE(matchId, cycle, userId, innings, over)"]
    Insert -->|"P2002 Duplicate"| Reject409
    Insert -->|"Committed"| OK201["HTTP 201 Created"]
    Sixth["6th legal ball committed"] --> Settle["Conditional UPDATE WHERE status='OPEN'\n10 exact / 3 adjacent / 0 miss"]
    Settle --> EmitLB["Post-commit WS leaderboard frame"]
```

---

## 6. AI Commentary, Grounded Ask & Innings Summary

```mermaid
flowchart LR
    subgraph Sync["Core Score Path (Never Blocked)"]
        Ball["Committed Ball"]
    end
    subgraph Async["Decoupled AI Workloads (Quota-Bounded)"]
        Comm["Commentary Worker\n(Leased DB retry, max 3 attempts)"]
        Sum["Innings Summary Worker\n(AI selects 3 candidate IDs; deterministic render)"]
        Ask["POST /api/matches/:id/ask\n(DB facts + strict grammar check)"]
        Mod["Chat Moderation\n(Local rules + Groq fail-closed)"]
    end
    Quota[("AiQuotaState / AiQuotaDay\n(Separate budgets per task)")]

    Ball -.-> Comm
    Ball -.-> Sum
    Comm --> Quota
    Sum --> Quota
    Ask --> Quota
    Mod --> Quota
```

- **Hallucination prevention**: Commentary restricts output to short event phrases; Ask validates full sentence wording against DB-computed facts; Innings Summary allows the AI **only** to rank 3 unique server-computed candidate IDs and pick a template style, while the server renders all numbers, player names, and match outcomes deterministically.
- **Honest labeling**: Every response records `"ai"` only when genuine inference passed validation; timeouts, quota denials, and invalid responses are explicitly labeled `"fallback"`.

---

## 7. Optional Redis Multi-Instance Topology

```mermaid
flowchart LR
    Writer["Writer Instance\nENABLE_SIMULATOR=true\nINSTANCE_ID=writer-1"]
    Rep1["Replica Instance\nENABLE_SIMULATOR=false\nINSTANCE_ID=replica-1"]
    Redis[("Redis Pub/Sub\nkrikbuzz:match:<id>")]
    DB[("Neon PostgreSQL")]

    Writer -->|"Authoritative Writes"| DB
    Writer -->|"PUBLISH (non-blocking)"| Redis
    Redis -->|"SUBSCRIBE (origin != self)"| Rep1
    Rep1 -.->|"409 READ_ONLY_REPLICA on /simulate"| Writer
    Rep1 -->|"Replay & Reads"| DB
```

- **Implemented today**: Single-writer `ENABLE_SIMULATOR` flag, separate pub/sub clients, TLS `rediss://`, loop prevention (`origin: instanceId`), per-match `seq` dedupe, automatic reconnect replay, and truthful `503` readiness on Redis disconnect.
- **Not implemented**: Automatic leader election or distributed rate limiting.

---

## 8. Security Boundaries & Offline PWA Strategy

- **Auth & Roles**: HS256 JWT verified against live DB user record; signup ignores client-sent `role`.
- **Chat Privacy**: Blocked messages return HTTP `422`, are never broadcast, and are never persisted.
- **Push SSRF Protection**: Strictly enforces HTTPS and an explicit allowlist of browser push hosts (no localhost/private-IP exception in any environment).
- **Offline PWA (`sw.js`)**: A Vite build plugin (`krikbuzzPrecache`) injects all emitted hashed `/assets/*` JS, CSS, and media files with a SHA-256 content-derived cache version. All non-`GET`, cross-origin, `/api/*`, and `/ws*` requests bypass the cache entirely so JWTs, private predictions, and authenticated responses are never cached. `localStorage` stores only the latest public cycle-consistent match snapshot (`krikbuzz:offline-snapshot:v1`).

---

## 9. Scaling to 100,000 Concurrent Fans *(Proposed Future Work — Not Yet Implemented)*

To move from the currently verified **50 concurrent WebSocket clients** to **100,000+**:
1. **Horizontal WS Gateway Tier**: Run multiple stateless `ENABLE_SIMULATOR=false` replicas behind a load balancer supporting sticky upgrades and high file-descriptor limits (e.g., ~5k–10k sockets per node).
2. **Managed High-Throughput Pub/Sub**: Move from free-tier Redis Pub/Sub to dedicated Redis Cluster or NATS JetStream with private VPC networking.
3. **Distributed Rate Limiting & Leader Election**: Replace in-memory rate limiters with atomic Redis Lua counters and add lease-based distributed leader election (e.g., PostgreSQL advisory locks or etcd) for simulator failover.
4. **Read Replicas & CDN**: Serve public `GET /api/matches` snapshots from short-TTL edge caches (`s-maxage=1`) and use PostgreSQL read replicas for replay storms.
5. **Sharded Push Fan-Out**: Replace the `take: 256` single-query push loop with a paginated background queue (e.g., BullMQ / SQS).
