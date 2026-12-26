import type { Snapshot } from "./stream";

const storageKey = "krikbuzz:offline-snapshot:v1";

export type OfflineSnapshot = {
  version: 1;
  syncedAt: string;
  match: Snapshot["match"];
  balls: Snapshot["balls"];
};

export function saveOfflineSnapshot(snapshot: Snapshot, now = new Date()): void {
  try {
    if (!snapshot?.match?.id || !Number.isInteger(snapshot.match.lastSeq)) return;
    // Persist ONLY public match & delivery data — never tokens, emails, or private picks.
    const record: OfflineSnapshot = {
      version: 1,
      syncedAt: now.toISOString(),
      match: snapshot.match,
      balls: snapshot.balls.slice(-60),
    };
    localStorage.setItem(storageKey, JSON.stringify(record));
  } catch {
    // Storage full or disabled; gracefully ignore.
  }
}

export function loadOfflineSnapshot(): OfflineSnapshot | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSnapshot>;
    if (
      parsed.version !== 1 ||
      typeof parsed.syncedAt !== "string" ||
      !parsed.match ||
      typeof parsed.match.id !== "string" ||
      !Number.isInteger(parsed.match.lastSeq) ||
      !Number.isInteger(parsed.match.cycle) ||
      !Array.isArray(parsed.balls)
    ) {
      return null;
    }
    // Enforce cycle consistency inside the cached snapshot.
    const cycleBalls = parsed.balls.filter((b) => b && b.cycle === parsed.match!.cycle);
    return {
      version: 1,
      syncedAt: parsed.syncedAt,
      match: parsed.match,
      balls: cycleBalls,
    };
  } catch {
    return null;
  }
}

export function formatSyncTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
