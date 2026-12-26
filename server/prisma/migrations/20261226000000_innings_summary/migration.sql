-- Additive migration for Phase 10A: AI innings summary with three highlights.
-- Non-destructive: creates only new enum SummarySource and table InningsSummary.

CREATE TYPE "SummarySource" AS ENUM ('PENDING', 'AI', 'FALLBACK');

CREATE TABLE "InningsSummary" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "cycle" INTEGER NOT NULL,
    "innings" INTEGER NOT NULL,
    "source" "SummarySource" NOT NULL DEFAULT 'PENDING',
    "headline" TEXT,
    "highlights" JSONB,
    "facts" JSONB,
    "asOfSeq" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InningsSummary_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InningsSummary_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "InningsSummary_matchId_cycle_innings_key"
ON "InningsSummary"("matchId", "cycle", "innings");

CREATE INDEX "InningsSummary_recovery_idx"
ON "InningsSummary"("source", "retryAt", "createdAt");

CREATE INDEX "InningsSummary_matchId_cycle_innings_idx"
ON "InningsSummary"("matchId", "cycle", "innings");
