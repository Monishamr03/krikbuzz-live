ALTER TABLE "Ball"
ADD COLUMN "commentaryAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "commentaryRetryAt" TIMESTAMP(3);

CREATE INDEX "Ball_commentary_recovery_idx"
ON "Ball"("commentarySource", "commentaryRetryAt", "createdAt", "matchId", "seq");
CREATE INDEX "Ball_matchId_createdAt_idx" ON "Ball"("matchId", "createdAt");
CREATE INDEX "Ball_commentary_backlog_idx" ON "Ball"("matchId", "commentarySource", "createdAt");

CREATE TABLE "AiQuotaState" (
    "provider" TEXT NOT NULL,
    "recent" JSONB NOT NULL,
    "cooldownUntil" TIMESTAMP(3),
    CONSTRAINT "AiQuotaState_pkey" PRIMARY KEY ("provider")
);

CREATE TABLE "AiQuotaDay" (
    "provider" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "estimatedUsage" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reportedInput" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reportedOutput" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "reportedCalls" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "exhausted" INTEGER NOT NULL DEFAULT 0,
    "approvals" INTEGER NOT NULL DEFAULT 0,
    "rejections" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "AiQuotaDay_pkey" PRIMARY KEY ("provider", "task", "day")
);
