-- Zero-data-loss storage optimization: remove proven duplicate btree indexes.
-- Both dropped indexes are exact non-unique duplicates of existing UNIQUE indexes
-- with identical column lists, order, and predicates:
--   1. "Ball_matchId_seq_idx" (1,240 KB, 0 scans) == "Ball_matchId_seq_key" (UNIQUE, 872 KB, 43,428 scans)
--   2. "InningsSummary_matchId_cycle_innings_idx" (32 KB) == "InningsSummary_matchId_cycle_innings_key" (UNIQUE, 32 KB)
--
-- Rollback SQL (restores both indexes with zero data loss):
--   CREATE INDEX "Ball_matchId_seq_idx" ON "Ball"("matchId", "seq");
--   CREATE INDEX "InningsSummary_matchId_cycle_innings_idx" ON "InningsSummary"("matchId", "cycle", "innings");

-- Conservative lock timeout prevents prolonged simulator blocking if lock acquisition contends.
SET LOCAL lock_timeout = '2s';

DROP INDEX IF EXISTS "Ball_matchId_seq_idx";
DROP INDEX IF EXISTS "InningsSummary_matchId_cycle_innings_idx";
