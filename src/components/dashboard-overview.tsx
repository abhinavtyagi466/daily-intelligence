import { Activity, HandCoins, Lightbulb } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sections } from "./dashboard-shell";
import { FeedAlerts } from "./feed-health";
import { FocusPanel } from "./focus-panel";
import { DueReviewsPanel } from "./learning-review";
import { PatternDigest } from "./patterns";
import { ReadingQueue } from "./reading-queue";
import { CardDisclosure, EvidenceBadge, formatUsd, RunSummary, StoryFeed } from "./research-feed";
import { WorkspaceAnalyticsPanel } from "./workspace-analytics";
import type { getAIPatterns } from "@/lib/patterns";
import type { getAIWorkspaceSnapshot, getWorkspaceAnalytics } from "@/lib/research";
import { cognitionDomainLabels, fundingRoundLabels } from "@/lib/story-schema";
import type { listRuns, listStories } from "@/lib/stories";
import { loadWorkspaceOverview } from "@/lib/workspace-overview";

function PanelLoading({ label }: { label: string }) {
  return <div className="panel panel-loading" role="status">{label}</div>;
}

export function DashboardOverview({ client, days, role }: { client: SupabaseClient; days: number; role: "reader" | "operator" }) {
  const { feed, focus, reading, snapshot, analytics, patterns, runs, funded, insight } = loadWorkspaceOverview(client, days);
  return (
    <div className="panel-stack overview-panels">
      <Suspense fallback={null}><FeedAlerts client={client} /></Suspense>
      <Suspense fallback={<PanelLoading label="Loading workspace totals…" />}>
        <OverviewMetrics data={snapshot} />
      </Suspense>
      <div className="dashboard-grid">
        <div className="panel-stack">
          <Suspense fallback={<PanelLoading label="Loading reading priorities…" />}>
            <OverviewReading data={reading} />
          </Suspense>
          <section className="panel overview-news">
            <div className="panel-heading"><h2>Latest updates</h2><Link href="/?view=stories" prefetch={false}>View all</Link></div>
            <Suspense fallback={<p className="panel-note" role="status">Loading updates…</p>}>
              <OverviewFeed data={feed} />
            </Suspense>
          </section>
        </div>
        <div className="panel-stack">
          <Suspense fallback={null}><FocusPanel client={client} role={role} data={focus} /></Suspense>
          <Suspense fallback={null}><DueReviewsPanel client={client} compact /></Suspense>
          <Suspense fallback={<PanelLoading label="Loading cognition insight…" />}>
            <OverviewInsight data={insight} />
          </Suspense>
          <Suspense fallback={<PanelLoading label="Loading funded startups…" />}>
            <OverviewFunded data={funded} />
          </Suspense>
        </div>
      </div>
      <CardDisclosure label="Coverage, workspace analytics and ingestion" className="overview-support">
        <Suspense fallback={<PanelLoading label="Loading briefing…" />}>
          <OverviewBriefing data={patterns} days={days} />
        </Suspense>
        <Suspense fallback={<PanelLoading label="Loading activity chart…" />}>
          <OverviewAnalytics data={analytics} snapshot={snapshot} days={days} />
        </Suspense>
        <Suspense fallback={<PanelLoading label="Loading ingestion status…" />}>
          <OverviewRuns data={runs} />
        </Suspense>
      </CardDisclosure>
    </div>
  );
}

/** Names short enough for five columns on a phone. */
const shortLabels = { trend: "Trends", technology: "Tech", startup: "Startups", cognition: "Mind", paper: "Papers" };

async function OverviewMetrics({ data }: { data: ReturnType<typeof getAIWorkspaceSnapshot> }) {
  const snapshot = await data;
  return (
    <div className="metric-grid ai-metric-grid">
      {sections.filter((section) => "kind" in section).map(({ label, href, kind, icon: Icon }) => (
        <Link className={kind === "cognition" ? "metric metric-link metric-mind" : "metric metric-link"} href={href} key={kind} data-category={kind} prefetch={false}>
          <div className="metric-label"><span className="label-full">{label}</span><span className="label-short">{shortLabels[kind]}</span><Icon size={18} /></div>
          <strong>{(snapshot.counts[kind] ?? 0).toLocaleString("en-IN")}</strong>
        </Link>
      ))}
    </div>
  );
}

async function OverviewFunded({ data }: { data: ReturnType<typeof listStories> }) {
  const { stories } = await data;
  return (
    <section className="panel">
      <div className="panel-heading"><h2><HandCoins size={17} /> Top funded startups</h2><Link href="/?view=startups" prefetch={false}>All startups</Link></div>
      {stories.length ? (
        <ul className="list compact-list">
          {stories.map((story) => story.ai_profile?.kind === "startup" && (
            <li key={story.id}>
              <Link href={`/stories/${story.id}`} prefetch={false}>{story.ai_profile.startup.company}</Link>
              <span className="muted">
                {formatUsd(story.ai_profile.startup.funding.amount_usd)} · {fundingRoundLabels[story.ai_profile.startup.funding.round]} · {story.ai_profile.startup.problem_solved}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="panel-note">Ask Claude to find recently funded startups and save them with save_startup.</p>}
    </section>
  );
}

async function OverviewInsight({ data }: { data: ReturnType<typeof listStories> }) {
  const [story] = (await data).stories;
  const cognition = story?.ai_profile?.kind === "cognition" ? story.ai_profile.cognition : undefined;
  return (
    <section className="panel mind-panel">
      <div className="panel-heading"><h2><Lightbulb size={17} /> Latest takeaway on reading people</h2><Link href="/?view=cognition" prefetch={false}>All insights</Link></div>
      {story && cognition ? (
        <div className="insight-highlight">
          <div className="feed-meta">
            <span className="domain-tag mind-tag">{cognitionDomainLabels[cognition.domain]}</span>
            <EvidenceBadge strength={cognition.study.evidence_strength} />
          </div>
          <p className="takeaway">{cognition.practical_takeaway}</p>
          <p className="muted">From: <Link href={`/stories/${story.id}`} prefetch={false}>{story.title}</Link></p>
        </div>
      ) : <p className="panel-note">Run research, then ask Claude to turn new papers into insights with save_cognition_insight.</p>}
    </section>
  );
}

async function OverviewBriefing({ data, days }: { data: ReturnType<typeof getAIPatterns>; days: number }) {
  return <PatternDigest report={await data} days={days} />;
}

async function OverviewFeed({ data }: { data: ReturnType<typeof listStories> }) {
  return <StoryFeed stories={(await data).stories.slice(0, 6)} />;
}

async function OverviewReading({ data }: { data: ReturnType<typeof loadWorkspaceOverview>["reading"] }) {
  const { priorities, question } = await data;
  return <ReadingQueue priorities={priorities} question={question} />;
}

async function OverviewRuns({ data }: { data: ReturnType<typeof listRuns> }) {
  const [run] = await data;
  return (
    <section className="panel ingestion-panel">
      <div className="panel-heading"><h2><Activity size={17} /> Ingestion status</h2></div>
      {run ? <RunSummary run={run} /> : <div className="last-success"><span>Awaiting first run</span></div>}
      <Link href="/?view=health" prefetch={false} className="panel-link">Run history</Link>
    </section>
  );
}

async function OverviewAnalytics({ data, snapshot, days }: {
  data: ReturnType<typeof getWorkspaceAnalytics>;
  snapshot: ReturnType<typeof getAIWorkspaceSnapshot>;
  days: number;
}) {
  const [analytics, workspace] = await Promise.all([data, snapshot]);
  return <WorkspaceAnalyticsPanel analytics={analytics} sectors={workspace.sectors} days={days} />;
}
