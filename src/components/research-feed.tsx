import { ArrowUpRight, ChevronDown, CircleDot, FileText, Search } from "lucide-react";
import Link from "next/link";
import { skipReasonLabels, type SkipReason } from "@/lib/ingestion/classify";
import {
  cognitionDomainLabels, fundingRoundLabels, paperAudienceLabels, storyKind, type AIKind, type IngestionRun, type Story,
} from "@/lib/story-schema";
import { storyTodayLabel, workspaceDay } from "@/lib/workspace-date";

export const kindLabels = {
  trend: "AI trend", technology: "Technology", startup: "Startup", cognition: "Cognition insight", paper: "Research paper", development: "Development",
};
const entryHints: Record<AIKind, string> = {
  trend: "Save a source-backed observation with the trend category to populate this list.",
  technology: "Save a release announcement with the technology category to populate this list.",
  startup: "Save a sourced funding announcement with save_startup to populate this list.",
  cognition: "Run research, then save a takeaway for a paper with save_cognition_insight.",
  paper: "Run research to fetch PubMed and journal papers, or save a sourced paper.",
};

const indianTime = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export const indianDate = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
});
const compactUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

export function formatUsd(value: number | null | undefined) {
  return value ? compactUsd.format(value) : "Undisclosed";
}

export function localTime(value: string | null) {
  return value ? `${indianTime.format(new Date(value))} IST` : "—";
}

export function storyDate(story: Story) {
  if (!story.original_published_at) return `Added ${localTime(story.first_seen_at)}`;
  const kind = storyKind(story);
  const published = kind === "paper" || kind === "cognition"
    ? indianDate.format(new Date(story.original_published_at))
    : localTime(story.original_published_at);
  return `Published ${published}`;
}

function RunStatus({ status }: { status: IngestionRun["execution_status"] }) {
  const labels = { running: "Running", completed: "Completed", partial: "Completed with errors", failed: "Failed" };
  return <span className={`status status-${status}`}><CircleDot size={12} />{labels[status]}</span>;
}

export function EvidenceBadge({ strength }: { strength: "weak" | "moderate" | "strong" }) {
  return <span className={`evidence-badge evidence-${strength}`}>{strength[0].toUpperCase() + strength.slice(1)} evidence</span>;
}

export function EmptyFeed({ query, kind, hint }: { query?: string; kind?: AIKind; hint?: string }) {
  return (
    <div className="empty">
      {query ? <Search size={24} /> : <FileText size={24} />}
      <h3>{query ? "No matching updates" : kind ? `No ${kindLabels[kind].toLowerCase()} entries yet` : "No updates yet"}</h3>
      <p>{query ? "Try another keyword or filter." : hint ?? (kind ? entryHints[kind] : "Add a sourced update through Intelligence Tool.")}</p>
    </div>
  );
}

export function CardDisclosure({ label, className = "", children }: { label: string; className?: string; children: React.ReactNode }) {
  return <details className={`card-disclosure ${className}`}>
    <summary>{label}<ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="card-disclosure-body">{children}</div>
  </details>;
}

export function StoryCardFooter({ story, original = "Original source", children }: { story: Story; original?: string; children?: React.ReactNode }) {
  const isEditorial = storyKind(story) === "trend";
  const record = isEditorial
    ? story.story_sources.find(({ source_url }) => source_url !== story.canonical_url)
    : story.story_sources.find(({ source_url }) => source_url === story.canonical_url);
  const url = record?.source_url ?? story.canonical_url;
  const source = story.ai_profile?.kind === "cognition"
    ? story.ai_profile.cognition.study.journal ?? record?.source.name
    : record?.source.name;
  return <div className="feed-bottom reading-card-footer">
    <span className="reading-card-origin">{source ? `${source} · ` : ""}{storyDate(story)}</span>
    {children}
    <a href={url} target="_blank" rel="noreferrer">{isEditorial && record ? "Lead source" : original} <ArrowUpRight size={14} aria-hidden="true" /></a>
  </div>;
}

export function StoryFeed({ stories, query, kind }: { stories: Story[]; query?: string; kind?: AIKind }) {
  const today = workspaceDay();
  if (!stories.length) return <EmptyFeed query={query} kind={kind} />;
  return (
    <ul className="feed">
      {stories.map((story) => {
        const profile = story.ai_profile;
        const category = storyKind(story);
        const startup = profile?.kind === "startup" ? profile.startup : undefined;
        const cognition = profile?.kind === "cognition" ? profile.cognition : undefined;
        const todayLabel = storyTodayLabel(story.original_published_at, story.first_seen_at, today);
        return (
        <li key={story.id} className={`reading-card${todayLabel === "Published today" ? " today-update" : ""}`} data-category={category}>
          <div className="feed-meta">
            {todayLabel && <span className={todayLabel === "Published today" ? "today-badge" : "muted"}>{todayLabel}</span>}
            <span className={cognition ? "domain-tag mind-tag" : "domain-tag"}>{cognition ? cognitionDomainLabels[cognition.domain] : story.domain.name}</span>
            <span className="reading-category">{kindLabels[category]}</span>
            {cognition && <EvidenceBadge strength={cognition.study.evidence_strength} />}
            {profile?.kind === "paper" && profile.paper?.peer_review_status === "preprint" && <span>Preprint</span>}
            {story.audience && story.audience !== "general" && <span className="audience-tag">{paperAudienceLabels[story.audience]}</span>}
            {story.story_notices?.map((notice) => (
              <a key={notice.notice_url} href={notice.notice_url} target="_blank" rel="noreferrer" className={`notice-tag notice-${notice.kind}`}>
                {notice.kind === "retraction" ? "Retraction notice" : "Correction notice"}
              </a>
            ))}
          </div>
          <h3><Link href={`/stories/${story.id}`} prefetch={false}>{story.title}</Link></h3>
          {startup && (
            <div className="feed-meta entity-meta">
              <strong>{startup.company}</strong>
              <span>{fundingRoundLabels[startup.funding.round]} · {formatUsd(startup.funding.amount_usd)}</span>
              <span>{startup.sector}</span>
            </div>
          )}
          <p className="reading-summary">{cognition ? cognition.finding : story.summary}</p>
          {cognition && <p className="takeaway"><strong>Reading people: </strong>{cognition.practical_takeaway}</p>}
          <StoryCardFooter story={story}>
            <Link href={`/stories/${story.id}`} prefetch={false}>Read details</Link>
          </StoryCardFooter>
        </li>
        );
      })}
    </ul>
  );
}

const count = (value: number) => value.toLocaleString("en-IN");

function reasonLabel(reason: string) {
  return skipReasonLabels[reason as SkipReason] ?? reason.replaceAll("_", " ");
}

export function RunSummary({ run }: { run: IngestionRun }) {
  // Runs recorded before screening only have one combined failure count.
  const legacy = run.records_invalid === null && run.records_save_failed === null;
  const reasons = Object.entries(run.filter_reasons).filter(([, value]) => value > 0).sort(([, a], [, b]) => b - a);
  return (
    <div className="run-summary">
      <div className="run-heading"><strong>{run.source.name}</strong><RunStatus status={run.execution_status} /></div>
      <p className="muted">Started {localTime(run.started_at)}</p>
      <dl className="run-counts">
        <div><dt>Collected</dt><dd>{count(run.records_collected)}</dd></div>
        <div><dt>New papers</dt><dd>{count(run.records_created)}</dd></div>
        <div><dt>Filtered out</dt><dd>{count(run.records_filtered)}</dd></div>
        {legacy ? <div><dt>Rejected</dt><dd>{count(run.records_rejected)}</dd></div> : <>
          <div><dt>Invalid</dt><dd>{count(run.records_invalid ?? 0)}</dd></div>
          <div><dt>Not saved</dt><dd>{count(run.records_save_failed ?? 0)}</dd></div>
        </>}
        {run.records_noticed > 0 && <div><dt>Notices added</dt><dd>{count(run.records_noticed)}</dd></div>}
      </dl>
      {reasons.length > 0 && (
        <p className="run-reasons">Filtered: {reasons.map(([reason, value]) => `${reasonLabel(reason)} ${count(value)}`).join(" · ")}</p>
      )}
      {run.errors.length > 0 && <ul className="run-errors">{run.errors.map((error) => <li key={error}>{error}</li>)}</ul>}
    </div>
  );
}

/** The latest fully completed run per feed. Partial runs are not counted as successful. */
export function LastCompletedRuns({ feeds }: { feeds: { source: string; run: IngestionRun | null }[] }) {
  if (!feeds.length) return null;
  return (
    <ul className="last-completed">
      {feeds.map(({ source, run }) => (
        <li key={source}>
          <strong>{source}</strong>
          <span className="muted">{run ? `Last fully successful run ${localTime(run.completed_at)}` : "No fully successful run yet"}</span>
          {run && <span className="muted">{count(run.records_created)} new · {count(run.records_filtered)} filtered out</span>}
        </li>
      ))}
    </ul>
  );
}
