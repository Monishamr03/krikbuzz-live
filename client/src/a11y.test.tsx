import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Arena, { Indicator } from "./Arena";
import { CompactScore } from "./MatchCentre";
import Chat from "./Chat";
import { describe, type Ball, type Match } from "./cricket";

const baseMatch: Match = {
  id: "demo",
  title: "Demo Match",
  cycle: 2,
  currentInnings: 1,
  currentOver: 2,
  nextOpenOver: 3,
  lastSeq: 12,
  battingTeam: "Bengaluru Blazers",
  bowlingTeam: "Mumbai Meteors",
  maxOversPerInnings: 5,
  runs: 20,
  wickets: 1,
  overs: "2.0",
  runRate: 10,
  legalBallsBowled: 12,
  targetRuns: null,
  result: null,
  previousResult: null,
  striker: "A. Kumar",
  nonStriker: "B. Rao",
  bowler: "C. Singh",
};

const ball: Ball = {
  seq: 12,
  cycle: 2,
  innings: 1,
  over: 2,
  overLabel: "1.6",
  batterRuns: 4,
  extraType: "NONE",
  totalRuns: 4,
  isWicket: false,
  batterName: "A. Kumar",
  bowlerName: "C. Singh",
  inningsRuns: 20,
  inningsWickets: 1,
  commentary: "Cracked through cover for four.",
  commentarySource: "fallback",
};

it("does not wrap live scoreboards in aria-live regions that announce every ball", () => {
  const arenaHtml = renderToStaticMarkup(<Arena match={baseMatch} balls={[ball]} status="Live" liveSeq={12} />);
  expect(arenaHtml).not.toContain('aria-live="polite"');
  expect(arenaHtml).not.toContain('aria-live="assertive"');

  const compactHtml = renderToStaticMarkup(<CompactScore match={baseMatch} status="Live" />);
  expect(compactHtml).not.toContain('aria-live="polite"');
  expect(compactHtml).not.toContain('aria-live="assertive"');
  expect(compactHtml).toContain("Live · #12");
});

it("labels non-live scoreboards with stale status and last sequence", () => {
  const arenaHtml = renderToStaticMarkup(<Arena match={baseMatch} balls={[ball]} status="Reconnecting" />);
  expect(arenaHtml).toContain("Reconnecting · #12");

  const compactHtml = renderToStaticMarkup(<CompactScore match={baseMatch} status="Offline" />);
  expect(compactHtml).toContain("Offline · Last #12");
});

it("gives ball indicators an accessible img role and descriptive label", () => {
  const html = renderToStaticMarkup(<Indicator ball={ball} />);
  expect(html).toContain('role="img"');
  expect(html).toContain('aria-label="4: Four"');
});

it("falls back cleanly when describing unexpected high run totals", () => {
  expect(describe({ ...ball, totalRuns: 7 })).toBe("7 runs");
});

it("does not duplicate the header connection role=status inside chat", () => {
  const html = renderToStaticMarkup(
    <Chat messages={[]} merge={vi.fn()} history="ready" retry={vi.fn()} session={null} status="Reconnecting" />,
  );
  expect(html).not.toContain('<span role="status">Reconnecting</span>');
  expect(html).toContain("<span>Reconnecting</span>");
});
