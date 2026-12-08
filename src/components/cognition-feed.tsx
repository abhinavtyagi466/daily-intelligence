import { BookOpen, Eye, Lightbulb } from "lucide-react";
import Link from "next/link";
import {
  cognitionDomain, cognitionDomainLabels, replicationLabels, studyDesignLabels,
  type CognitionDomain, type EvidenceStrength, type Story,
} from "@/lib/story-schema";
import { EmptyFeed, EvidenceBadge, storyDate } from "./research-feed";

type CognitionStory = Story & { ai_profile: Extract<NonNullable<Story["ai_profile"]>, { kind: "cognition" }> };
const isInsight = (story: Story): story is CognitionStory => story.ai_profile?.kind === "cognition";

export type CognitionFilters = { domain?: CognitionDomain; strength?: EvidenceStrength; learn: boolean; query: string };

export function cognitionHref(filters: Partial<CognitionFilters>) {
  const params = new URLSearchParams({ view: "cognition" });
  if (filters.domain) params.set("domain", filters.domain);
  if (filters.strength) params.set("strength", filters.strength);
  if (filters.learn) params.set("learn", "1");
  if (filters.query) params.set("q", filters.query);
  return `/?${params}`;
}

export function CognitionDomainTabs({ filters, counts }: {
  filters: CognitionFilters; counts: Partial<Record<CognitionDomain, number>>;
}) {
  return (
    <nav className="range-tabs domain-tabs" aria-label="Cognition domains">
      <Link href={cognitionHref({ ...filters, domain: undefined })} aria-current={!filters.domain ? "true" : undefined}>All domains</Link>
      {cognitionDomain.options.map((domain) => (
        <Link key={domain} href={cognitionHref({ ...filters, domain })} aria-current={filters.domain === domain ? "true" : undefined}>
          {cognitionDomainLabels[domain]}{counts[domain] ? <span className="tab-count">{counts[domain]}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

export function CognitionCards({ stories, filters }: { stories: Story[]; filters: CognitionFilters }) {
  const insights = stories.filter(isInsight);
  if (!insights.length) return <EmptyFeed query={filters.query} kind="cognition" />;
  return (
    <ul className="feed cognition-cards">
      {insights.map((story) => {
        const { cognition } = story.ai_profile;
        const { study } = cognition;
        const takeaway = (
          <>
            <p>{cognition.practical_takeaway}</p>
            {cognition.observable_cues?.length ? (
              <div className="cue-list">
                <span><Eye size={14} aria-hidden="true" /> What you can notice</span>
                <ul className="topic-list">{cognition.observable_cues.map((cue) => <li key={cue}>{cue}</li>)}</ul>
              </div>
            ) : null}
          </>
        );
        return (
          <li key={story.id}>
            <div className="feed-meta">
              <span className="domain-tag mind-tag">{cognitionDomainLabels[cognition.domain]}</span>
              <EvidenceBadge strength={study.evidence_strength} />
              <span>{studyDesignLabels[study.design]}</span>
              {study.sample_size && <span>n = {study.sample_size.toLocaleString("en-IN")}</span>}
              <span>{study.peer_reviewed ? "Peer reviewed" : "Not peer reviewed"}</span>
              <span>{replicationLabels[study.replication]}</span>
            </div>
            <h3><Link href={`/stories/${story.id}`} prefetch={false}>{story.title}</Link></h3>
            <p className="finding"><strong>Finding: </strong>{cognition.finding}</p>
            <div className="takeaway-box">
              <h4><Lightbulb size={15} aria-hidden="true" /> How to read people with this</h4>
              {filters.learn
                ? <details><summary>Think first, then reveal the takeaway</summary>{takeaway}</details>
                : takeaway}
            </div>
            <p className="caveat"><strong>Caveats: </strong>{cognition.caveats}</p>
            <div className="feed-bottom">
              {study.journal && <span>{study.journal}</span>}
              {study.population && <span>{study.population}</span>}
              <span>{storyDate(story)}</span>
              <a href={story.canonical_url} target="_blank" rel="noreferrer">Open study</a>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Ingested psychology and neuroscience papers that still need a practical takeaway. */
export function AwaitingTakeaways({ stories, count }: { stories: Story[]; count: number }) {
  return (
    <section className="panel" aria-labelledby="awaiting-title">
      <div className="panel-heading">
        <h2 id="awaiting-title"><BookOpen size={17} /> New research awaiting a takeaway</h2>
        <Link href="/?view=papers&area=mind">{count.toLocaleString("en-IN")} papers</Link>
      </div>
      {stories.length ? (
        <ul className="list compact-list">
          {stories.map((story) => (
            <li key={story.id}>
              <Link href={`/stories/${story.id}`} prefetch={false}>{story.title}</Link>
              <span className="muted">{story.research_papers?.publication_type.replaceAll("-", " ") ?? "Paper"} · {storyDate(story)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="panel-note">Run research to fetch new PubMed and journal papers. Ask Claude to turn them into insights with save_cognition_insight.</p>}
    </section>
  );
}
