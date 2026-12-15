import { BookOpen, CalendarCheck, Eye, GraduationCap, Lightbulb } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  cognitionDomain, cognitionDomainLabels, replicationLabels, studyDesignLabels,
  type CognitionDomain, type EvidenceStrength, type Story,
} from "@/lib/story-schema";
import { formatReviewDay, nextReviewStep, type LearningCard } from "@/lib/learning";
import { LearningAttemptForm, LearningRatingForm } from "./learning-attempt";
import { MobileDetails, ScrollTabs } from "./mobile-layout";
import { EmptyFeed, EvidenceBadge, storyDate } from "./research-feed";

type CognitionStory = Story & { ai_profile: Extract<NonNullable<Story["ai_profile"]>, { kind: "cognition" }> };
const isInsight = (story: Story): story is CognitionStory => story.ai_profile?.kind === "cognition";

export type CognitionFilters = {
  domain?: CognitionDomain; strength?: EvidenceStrength; learn: boolean; query: string;
  /** Learning mode limited to the signed-in user's insights due for review today. */
  due?: boolean;
};

export function cognitionHref(filters: Partial<CognitionFilters>) {
  const params = new URLSearchParams({ view: "cognition" });
  if (filters.domain) params.set("domain", filters.domain);
  if (filters.strength) params.set("strength", filters.strength);
  if (filters.learn) params.set("learn", "1");
  if (filters.learn && filters.due) params.set("due", "1");
  if (filters.query) params.set("q", filters.query);
  return `/?${params}`;
}

export function CognitionDomainTabs({ filters, counts }: {
  filters: CognitionFilters; counts: Partial<Record<CognitionDomain, number>>;
}) {
  return (
    <ScrollTabs className="range-tabs domain-tabs" label="Cognition domains" current={filters.domain ?? "all"}>
      <Link href={cognitionHref({ ...filters, domain: undefined })} aria-current={!filters.domain ? "true" : undefined}>All domains</Link>
      {cognitionDomain.options.map((domain) => (
        <Link key={domain} href={cognitionHref({ ...filters, domain })} aria-current={filters.domain === domain ? "true" : undefined}>
          {cognitionDomainLabels[domain]}{counts[domain] ? <span className="tab-count">{counts[domain]}</span> : null}
        </Link>
      ))}
    </ScrollTabs>
  );
}

const inDays = (days: number | null) => days === null ? "marks it learned" : days === 1 ? "brings it back tomorrow" : `brings it back in ${days} days`;

/** Learning mode: the takeaway reaches the page only after the user's own answer is saved. */
function LearningStep({ storyId, card, takeaway }: { storyId: string; card?: LearningCard; takeaway: ReactNode }) {
  if (card?.open_review) {
    const stage = card.stage;
    const hint = `Recalled it ${inDays(nextReviewStep(stage, "recalled").days)}; need to see it again ${inDays(nextReviewStep(stage, "again").days)}.`;
    return <LearningRatingForm reviewId={card.open_review.id} attempt={card.open_review.attempt} hint={hint}>{takeaway}</LearningRatingForm>;
  }
  if (card && !card.due) {
    if (!card.due_on) return <><p className="learning-status"><GraduationCap size={15} aria-hidden="true" /> Learned</p>{takeaway}</>;
    return <p className="learning-status"><CalendarCheck size={15} aria-hidden="true" /> Next review on {formatReviewDay(card.due_on)}</p>;
  }
  return <LearningAttemptForm storyId={storyId} due={Boolean(card)} />;
}

export function CognitionCards({ stories, filters, learning = {} }: {
  stories: Story[]; filters: CognitionFilters;
  /** The signed-in user's review state per story id, used in learning mode. */
  learning?: Record<string, LearningCard>;
}) {
  const insights = stories.filter(isInsight);
  if (!insights.length && filters.learn && filters.due) {
    return (
      <div className="empty">
        <CalendarCheck size={24} />
        <h3>Nothing due today</h3>
        <p><Link href={cognitionHref({ ...filters, due: false })}>Keep learning new insights</Link></p>
      </div>
    );
  }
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
          <li key={story.id} id={`insight-${story.id}`}>
            <div className="feed-meta">
              <span className="domain-tag mind-tag">{cognitionDomainLabels[cognition.domain]}</span>
              <EvidenceBadge strength={study.evidence_strength} />
              <span className="wide-only">{studyDesignLabels[study.design]}</span>
              {study.sample_size && <span className="wide-only">n = {study.sample_size.toLocaleString("en-IN")}</span>}
              <span className="wide-only">{study.peer_reviewed ? "Peer reviewed" : "Not peer reviewed"}</span>
              <span className="wide-only">{replicationLabels[study.replication]}</span>
            </div>
            <h3><Link href={`/stories/${story.id}`} prefetch={false}>{story.title}</Link></h3>
            <p className="finding"><strong>Finding: </strong>{cognition.finding}</p>
            <div className="takeaway-box">
              <h4><Lightbulb size={15} aria-hidden="true" /> How to read people with this</h4>
              {filters.learn ? <LearningStep storyId={story.id} card={learning[story.id]} takeaway={takeaway} /> : takeaway}
            </div>
            <MobileDetails label="Caveats and study details">
              <p className="caveat"><strong>Caveats: </strong>{cognition.caveats}</p>
              <p className="study-facts">
                {[studyDesignLabels[study.design], study.sample_size && `n = ${study.sample_size.toLocaleString("en-IN")}`,
                  study.peer_reviewed ? "Peer reviewed" : "Not peer reviewed", replicationLabels[study.replication],
                  study.journal, study.population].filter(Boolean).join(" · ")}
              </p>
            </MobileDetails>
            <div className="feed-bottom">
              {study.journal && <span className="wide-only">{study.journal}</span>}
              {study.population && <span className="wide-only">{study.population}</span>}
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
export function AwaitingTakeaways({ stories, count, includeAll = false }: { stories: Story[]; count: number; includeAll?: boolean }) {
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
      <p className="panel-note">
        {includeAll ? "Showing all studies, including clinical and child or teen studies. " : "Showing studies of everyday adults. "}
        <Link href={includeAll ? "/?view=cognition" : "/?view=cognition&audience=all"}>
          {includeAll ? "Show everyday adults only" : "Include clinical and child or teen studies"}
        </Link>
      </p>
    </section>
  );
}
