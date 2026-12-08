import { BarChart3 } from "lucide-react";
import Link from "next/link";
import type { AIWorkspaceSnapshot, WorkspaceAnalytics } from "@/lib/research-schema";
import { formatUsd } from "./research-feed";

const dateFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const formatDay = (date: string) => dateFormat.format(new Date(date));

export function WorkspaceAnalyticsPanel({ analytics, days, sectors }: {
  analytics: WorkspaceAnalytics; days: number; sectors: AIWorkspaceSnapshot["sectors"];
}) {
  const total = analytics.daily.reduce((sum, day) => sum + day.count, 0);
  const maxDaily = Math.max(1, ...analytics.daily.map(({ count }) => count));
  const maxSector = Math.max(1, ...sectors.map(({ funding_usd }) => funding_usd));

  return (
    <section className="panel analytics-panel" aria-labelledby="activity-title">
      <div className="panel-heading analytics-heading">
        <div>
          <h2 id="activity-title"><BarChart3 size={17} /> Tracker activity</h2>
          <p className="muted">Saved updates and startup funding by sector over the selected period</p>
        </div>
        <nav className="range-tabs" aria-label="Activity date range">
          {[7, 14, 30].map((range) => (
            <Link key={range} href={`/?range=${range}`} scroll={false} aria-current={range === days ? "true" : undefined}>
              {range} days
            </Link>
          ))}
        </nav>
      </div>
      <div className="analytics-grid">
          <div className="analytics-daily">
            <p><strong>{total.toLocaleString("en-IN")}</strong> saved in the last {days} days</p>
            {total > 0 ? (
              <>
                <div className="activity-chart" aria-hidden="true">
                  <div className="activity-scale"><span>{maxDaily}</span><span>0</span></div>
                  <div className="activity-days" style={{ gridTemplateColumns: `repeat(${analytics.daily.length}, minmax(0, 1fr))` }}>
                    {analytics.daily.map(({ date, count }, index) => (
                      <div title={`${formatDay(date)} · ${count}`} key={date}>
                        <span className={index === analytics.daily.length - 1 ? "activity-today" : undefined} style={{ height: `${count / maxDaily * 100}%` }} />
                      </div>
                    ))}
                  </div>
                  <div className="activity-axis"><span>{formatDay(analytics.daily[0].date)}</span><span>{formatDay(analytics.daily.at(-1)!.date)}</span></div>
                </div>
                <details className="chart-values">
                  <summary>Daily counts</summary>
                  <dl>{analytics.daily.map(({ date, count }) => (
                    <div key={date}><dt><time dateTime={date}>{formatDay(date)}</time></dt><dd>{count}</dd></div>
                  ))}</dl>
                </details>
              </>
            ) : <p className="panel-note">No developments were added during this period.</p>}
          </div>
          <div className="analytics-domains">
            <h3>Startup funding by sector</h3>
            {sectors.length > 0 ? (
              <ul>{sectors.map(({ name, count, funding_usd }) => (
                <li key={name}>
                  <div>
                    <Link href={`/?${new URLSearchParams({ view: "startups", q: name })}`}>{name}</Link>
                    <strong>{formatUsd(funding_usd)} · {count}</strong>
                  </div>
                  <div className="bar-track" aria-hidden="true"><span style={{ width: `${funding_usd / maxSector * 100}%` }} /></div>
                </li>
              ))}</ul>
            ) : <p className="muted">Save funded startups with a sector to compare where money is going.</p>}
          </div>
        </div>
    </section>
  );
}
