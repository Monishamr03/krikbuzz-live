-- Additive migration for Phase 10C: browser push notifications for wicket events.
-- Non-destructive: creates only table PushSubscription and its indexes.

CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PushSubscription_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "PushSubscription_userId_matchId_endpoint_key"
ON "PushSubscription"("userId", "matchId", "endpoint");

CREATE INDEX "PushSubscription_matchId_idx"
ON "PushSubscription"("matchId");

CREATE INDEX "PushSubscription_endpoint_idx"
ON "PushSubscription"("endpoint");
