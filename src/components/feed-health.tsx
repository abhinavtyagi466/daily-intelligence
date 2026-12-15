import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getFeedHealth, type FeedAlert, type FeedHealth } from "@/lib/ingestion/health";
import { formatReviewDay } from "@/lib/learning";

const count = (value: number) => value.toLocaleString("en-IN");

export function FeedAlertList({ alerts, linked = false }: { alerts: FeedAlert[]; linked?: boolean }) {
  if (!alerts.length) return null;
  return (
    <div className="panel feed-alerts" role="alert">
      <TriangleAlert size={18} aria-hidden="true" />
      <ul>{alerts.map(({ source, kind, message }) => <li key={`${source}-${kind}`}>{message}</li>)}</ul>
      {linked && <Link href="/?view=health">System Health</Link>}
    </div>
  );
}

/** Command Center alert. Silent when every feed is healthy. */
export async function FeedAlerts({ client }: { client: SupabaseClient }) {
  const health = await getFeedHealth(client).catch(() => null);
  return health && <FeedAlertList alerts={health.alerts} linked />;
}

/** How much of each feed's current date window has been read. */
export function FeedWindows({ feeds }: { feeds: FeedHealth[] }) {
  const windows = feeds.flatMap(({ source, window }) => window ? [{ source, ...window }] : []);
  if (!windows.length) return null;
  return (
    <ul className="last-completed feed-windows">
      {windows.map(({ source, start, end, read, total, complete }) => (
        <li key={source}>
          <strong>{source}</strong>
          <span className="muted">{formatReviewDay(start)} to {formatReviewDay(end)}</span>
          <span className={complete ? "muted" : "review-outdated"}>
            {complete ? `All ${count(read)} matches read` : `${count(read)} of ${total === null ? "unknown" : count(total)} matches read; the next run continues`}
          </span>
        </li>
      ))}
    </ul>
  );
}
