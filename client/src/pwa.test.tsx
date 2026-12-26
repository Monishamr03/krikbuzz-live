import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { InstallAppButton } from "./InstallApp";
import { formatSyncTime, loadOfflineSnapshot, saveOfflineSnapshot } from "./offline";
import type { Snapshot } from "./stream";

const publicDir = resolve(process.cwd(), "public");

afterEach(() => {
  vi.unstubAllGlobals();
});

it("provides a valid web app manifest with 192, 512, and maskable PNG icons", () => {
  const manifestPath = resolve(publicDir, "manifest.webmanifest");
  expect(existsSync(manifestPath)).toBe(true);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  expect(manifest.name).toBe("Krikbuzz Live");
  expect(manifest.short_name).toBe("Krikbuzz");
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons).toHaveLength(3);
  for (const icon of manifest.icons as { src: string }[]) {
    expect(existsSync(resolve(publicDir, icon.src.replace(/^\//, "")))).toBe(true);
  }
});

it("preserves push and notificationclick handlers in sw.js and excludes API/POST/WS from caching", () => {
  const sw = readFileSync(resolve(publicDir, "sw.js"), "utf8");
  expect(sw).toContain('addEventListener("push"');
  expect(sw).toContain('addEventListener("notificationclick"');
  expect(sw).toContain('showNotification');
  expect(sw).toContain('url.pathname.startsWith("/api/")');
  expect(sw).toContain('url.pathname.startsWith("/ws")');
  expect(sw).toContain('request.method !== "GET"');
});

it("persists and loads only valid public cycle-consistent snapshots", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  });

  const snapshot = {
    match: {
      id: "demo", title: "Demo", teamA: "A", teamB: "B", battingTeam: "A", bowlingTeam: "B",
      maxOversPerInnings: 4, status: "LIVE", cycle: 5, lastSeq: 120, currentInnings: 1,
      currentOver: 2, runs: 18, wickets: 1, legalBallsBowled: 8, firstInningsRuns: null,
      targetRuns: null, isAutoLive: true, createdAt: "", updatedAt: "", overs: "1.2",
      runRate: 13.5, result: null, nextOpenOver: 3, striker: "A. Mehta", nonStriker: "R. Patil", bowler: "R. Khan",
    },
    balls: [
      { seq: 119, cycle: 4, innings: 2, over: 4, legalBallInOver: 6, overLabel: "3.6", isLegal: true, extraType: "NONE", batterRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false, wicketType: null, batterName: "S. Reddy", bowlerName: "N. Kulkarni", inningsRuns: 20, inningsWickets: 2, legalBallsBowled: 24, overs: "4.0", runRate: 5, commentary: null, commentarySource: "pending", createdAt: "" },
      { seq: 120, cycle: 5, innings: 1, over: 2, legalBallInOver: 2, overLabel: "1.2", isLegal: true, extraType: "NONE", batterRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, wicketType: null, batterName: "A. Mehta", bowlerName: "R. Khan", inningsRuns: 18, inningsWickets: 1, legalBallsBowled: 8, overs: "1.2", runRate: 13.5, commentary: null, commentarySource: "pending", createdAt: "" },
    ],
  } as unknown as Snapshot;

  saveOfflineSnapshot(snapshot, new Date("2026-12-26T07:30:00.000Z"));
  const loaded = loadOfflineSnapshot();
  expect(loaded?.match.cycle).toBe(5);
  expect(loaded?.match.lastSeq).toBe(120);
  // Stale cycle-4 ball filtered out automatically
  expect(loaded?.balls.map((b) => b.seq)).toEqual([120]);
  expect(formatSyncTime(loaded!.syncedAt)).toBeTruthy();

  store.set("krikbuzz:offline-snapshot:v1", "{bad-json");
  expect(loadOfflineSnapshot()).toBeNull();
});

it("renders Install App button only when installation is available", () => {
  expect(renderToStaticMarkup(<InstallAppButton available={false} onInstall={() => {}} />)).toBe("");
  expect(renderToStaticMarkup(<InstallAppButton available onInstall={() => {}} />)).toContain("Install App");
});

it("precaches every emitted hashed production JS, CSS, and media asset in dist/sw.js", () => {
  const distDir = resolve(process.cwd(), "dist");
  const distSwPath = resolve(distDir, "sw.js");
  if (!existsSync(distSwPath)) return; // Skipped before first production build

  const distSw = readFileSync(distSwPath, "utf8");
  expect(distSw).not.toContain("__KRIKBUZZ_CACHE_VERSION__");
  expect(distSw).not.toContain("__KRIKBUZZ_PRECACHE_ASSETS__");

  const assets = readdirSync(resolve(distDir, "assets")).filter((n) => !n.endsWith(".map"));
  expect(assets.some((n) => n.endsWith(".css"))).toBe(true);
  expect(assets.some((n) => n.endsWith(".js"))).toBe(true);
  for (const name of assets) {
    expect(distSw).toContain(`"/assets/${name}"`);
  }
});
