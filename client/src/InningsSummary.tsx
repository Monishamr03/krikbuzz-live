import { memo, useEffect, useState } from "react";
import { base } from "./auth";
import type { InningsSummaryData } from "./stream";

const categoryLabel: Record<InningsSummaryData["highlights"][number]["category"], string> = {
  batting: "Batting",
  bowling: "Bowling",
  over: "Decisive Over",
  team: "Team",
  boundaries: "Boundaries",
};

const sourceLabel: Record<InningsSummaryData["source"], string> = {
  ai: "AI Summary",
  fallback: "Factual Fallback",
  pending: "Generating…",
};

export function InningsSummaryCard({
  summaries,
  loading,
  error,
  cycle,
}: {
  summaries: InningsSummaryData[];
  loading: boolean;
  error: string;
  cycle: number;
}) {
  const cycleSummaries = summaries
    .filter((s) => s.cycle === cycle)
    .sort((a, b) => a.innings - b.innings);
  const [selectedInnings, setSelectedInnings] = useState<number>();
  const active =
    cycleSummaries.find((s) => s.innings === selectedInnings) ??
    cycleSummaries.at(-1);

  if (loading) {
    return (
      <section className="innings-summary" aria-label="Innings summary">
        <div className="summary-head">
          <h3>Innings Summary</h3>
          <span className="summary-badge" data-source="pending" role="status">
            Loading…
          </span>
        </div>
        <p className="summary-empty">Loading completed innings highlights…</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="innings-summary" aria-label="Innings summary">
        <div className="summary-head">
          <h3>Innings Summary</h3>
        </div>
        <p className="summary-empty" role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!active) {
    return (
      <section className="innings-summary" aria-label="Innings summary">
        <div className="summary-head">
          <h3>Innings Summary</h3>
          <span className="summary-badge" data-source="pending">
            In progress
          </span>
        </div>
        <p className="summary-empty">
          Three grounded highlights appear automatically once an innings finishes.
        </p>
      </section>
    );
  }

  return (
    <section
      className="innings-summary"
      aria-labelledby={`summary-heading-${active.cycle}-${active.innings}`}
    >
      <div className="summary-head">
        <div>
          <h3 id={`summary-heading-${active.cycle}-${active.innings}`}>
            Innings {active.innings} Summary
          </h3>
          <p className="summary-headline">{active.headline}</p>
        </div>
        <div className="summary-controls">
          {cycleSummaries.length > 1 && (
            <div className="innings-select" role="group" aria-label="Summary innings">
              {cycleSummaries.map((item) => (
                <button
                  key={item.innings}
                  type="button"
                  aria-pressed={active.innings === item.innings}
                  onClick={() => setSelectedInnings(item.innings)}
                >
                  Inn {item.innings}
                </button>
              ))}
            </div>
          )}
          <span
            className="summary-badge"
            data-source={active.source}
            role="status"
          >
            {sourceLabel[active.source]}
          </span>
        </div>
      </div>

      {active.source === "pending" ? (
        <p className="summary-empty" role="status">
          Preparing three grounded highlights for innings {active.innings}…
        </p>
      ) : (
        <ol className="summary-grid" aria-label="Innings highlights">
          {active.highlights.map((item, idx) => (
            <li key={idx} className="summary-card" data-category={item.category}>
              <span className="summary-cat">{categoryLabel[item.category]}</span>
              <strong>{item.title}</strong>
              <p>{item.detail}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const InningsSummary = memo(function InningsSummary({
  matchId,
  cycle,
  liveSummary,
}: {
  matchId: string;
  cycle: number;
  liveSummary?: InningsSummaryData;
}) {
  const [items, setItems] = useState<InningsSummaryData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    fetch(`${base}/api/matches/${encodeURIComponent(matchId)}/summaries?cycle=${cycle}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    })
      .then((res) => {
        if (!res.ok) throw new Error("Summary unavailable right now.");
        return res.json() as Promise<{ summaries: InningsSummaryData[] }>;
      })
      .then((data) => {
        if (!active) return;
        setItems(Array.isArray(data.summaries) ? data.summaries : []);
      })
      .catch(() => {
        if (!active) return;
        setError("Innings summary could not be loaded.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, cycle]);

  useEffect(() => {
    if (!liveSummary || liveSummary.matchId !== matchId || liveSummary.cycle !== cycle) return;
    setItems((prev) => {
      const rest = prev.filter(
        (s) => !(s.cycle === liveSummary.cycle && s.innings === liveSummary.innings),
      );
      return [...rest, liveSummary].sort((a, b) => a.innings - b.innings);
    });
    setLoading(false);
    setError("");
  }, [liveSummary, matchId, cycle]);

  return (
    <InningsSummaryCard
      summaries={items}
      loading={loading}
      error={error}
      cycle={cycle}
    />
  );
});

export default InningsSummary;
