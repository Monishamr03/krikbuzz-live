import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InningsSummaryCard } from "./InningsSummary";
import type { InningsSummaryData } from "./stream";

const aiSummary: InningsSummaryData = {
  type: "summary",
  matchId: "demo",
  cycle: 2,
  innings: 1,
  source: "ai",
  headline: "Team A posted 42/2 in 4.0 overs (RR 10.50).",
  highlights: [
    { category: "batting", title: "Top scorer: A. Verma", detail: "22 runs off 10 balls." },
    { category: "bowling", title: "Best bowler: R. Khan", detail: "1 wicket for 8 runs in 1.0 overs." },
    { category: "over", title: "Decisive over: Over 3", detail: "16 runs scored in over 3." },
  ],
  asOfSeq: 24,
  updatedAt: "2026-12-26T05:00:00.000Z",
};

const fallbackSummary: InningsSummaryData = {
  ...aiSummary,
  innings: 2,
  source: "fallback",
  headline: "Team B chased 43/1 in 3.2 overs (RR 12.90).",
};

it("renders loading, error, and in-progress states clearly", () => {
  expect(renderToStaticMarkup(<InningsSummaryCard summaries={[]} loading error="" cycle={2} />)).toContain("Loading");
  expect(renderToStaticMarkup(<InningsSummaryCard summaries={[]} loading={false} error="Summary unavailable." cycle={2} />)).toContain("Summary unavailable.");
  expect(renderToStaticMarkup(<InningsSummaryCard summaries={[]} loading={false} error="" cycle={2} />)).toContain("In progress");
});

it("renders AI-generated summary with 3 highlight cards and honest AI badge", () => {
  const html = renderToStaticMarkup(<InningsSummaryCard summaries={[aiSummary]} loading={false} error="" cycle={2} />);
  expect(html).toContain("AI Summary");
  expect(html).toContain("Innings 1 Summary");
  expect(html).toContain("Top scorer: A. Verma");
  expect(html).toContain("Best bowler: R. Khan");
  expect(html).toContain("Decisive over: Over 3");
});

it("renders fallback summary with honest Factual Fallback badge and innings switcher", () => {
  const html = renderToStaticMarkup(
    <InningsSummaryCard summaries={[aiSummary, fallbackSummary]} loading={false} error="" cycle={2} />,
  );
  expect(html).toContain("Factual Fallback");
  expect(html).toContain("Innings 2 Summary");
  expect(html).toContain("Inn 1");
  expect(html).toContain("Inn 2");
});
