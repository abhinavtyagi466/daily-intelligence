import Link from "next/link";
import { notFound } from "next/navigation";
import { DashboardShell, sections } from "@/components/dashboard-shell";
import { IndependentReviews } from "@/components/evidence-audit";
import { EvidenceBadge, formatUsd, localTime, storyDate } from "@/components/research-feed";
import {
  cognitionDomainLabels, fundingRoundLabels, replicationLabels, storyKind, storyReference, studyDesignLabels,
} from "@/lib/story-schema";
import { getStory } from "@/lib/stories";
import { requireDashboardAccess } from "@/lib/supabase/session";
import { storyTodayLabel } from "@/lib/workspace-date";

export default async function StoryDetail({ params }: { params: Promise<{ id: string }> }) {
  const { client, role } = await requireDashboardAccess();
  const parsed = storyReference.safeParse({ story_id: (await params).id });
  if (!parsed.success) notFound();
  const story = await getStory(client, parsed.data.story_id);
  if (!story) notFound();
  const indexedPaper = story.research_papers;
  const profile = story.ai_profile;
  const submittedPaper = profile?.kind === "paper" ? profile.paper : undefined;
  const doi = indexedPaper?.doi ?? submittedPaper?.doi;
  const authors = indexedPaper?.authors.length ? indexedPaper.authors : submittedPaper?.authors;
  const reviewStatus = indexedPaper && indexedPaper.peer_review_status !== "unknown"
    ? indexedPaper.peer_review_status : submittedPaper?.peer_review_status ?? "unknown";
  const publicationType = indexedPaper?.publication_type ?? submittedPaper?.publication_type;
  const docsUrl = profile?.kind === "technology" ? profile.docs_url : undefined;
  const startup = profile?.kind === "startup" ? profile.startup : undefined;
  const cognition = profile?.kind === "cognition" ? profile.cognition : undefined;
  const codeUrl = profile?.kind === "paper" ? profile.code_url : undefined;
  const kind = storyKind(story);
  const todayLabel = storyTodayLabel(story.original_published_at, story.first_seen_at);
  const section = sections.find((item) => "kind" in item && item.kind === kind) ?? sections.find((item) => item.id === "stories")!;

  return (
    <DashboardShell selected={section.id}>
      <div className={todayLabel === "Published today" ? "detail-heading today-update" : "detail-heading"}>
        <Link href={section.href}>{section.label}</Link>
        <div className="feed-meta">
          {todayLabel && <span className={todayLabel === "Published today" ? "today-badge" : "muted"}>{todayLabel}</span>}
          {story.story_domains.map(({ domain }) => <span className="domain-tag" key={domain.code}>{domain.name}</span>)}
          <span>Source-reported</span>
        </div>
        <h1>{story.title}</h1>
        <p className="muted">{storyDate(story)}</p>
        {story.story_notices?.map((notice) => (
          <p key={notice.notice_url}>
            <a href={notice.notice_url} target="_blank" rel="noreferrer" className={`notice-tag notice-${notice.kind}`}>
              {notice.kind === "retraction" ? "This paper has a retraction notice" : "This paper has a correction notice"}
            </a>
          </p>
        ))}
      </div>
      <section className="panel detail-panel">
        <div className="panel-heading"><h2>Summary</h2>
          <div className="entry-links">
            <a href={story.canonical_url} target="_blank" rel="noreferrer">{kind === "paper" || cognition ? "Open paper" : startup ? "Funding announcement" : "Open original"}</a>
            {docsUrl && <a href={docsUrl} target="_blank" rel="noreferrer">Documentation</a>}
            {startup?.website && <a href={startup.website} target="_blank" rel="noreferrer">Company website</a>}
            {codeUrl && <a href={codeUrl} target="_blank" rel="noreferrer">Source code</a>}
          </div>
        </div>
        <p className="detail-text">{story.summary}</p>
        {(indexedPaper || submittedPaper) && <dl className="paper-details">
          {doi && <div><dt>DOI</dt><dd>{doi}</dd></div>}
          <div><dt>Authors</dt><dd>{authors?.length ? authors.join(", ") : "Unlisted"}</dd></div>
          {submittedPaper?.venue && <div><dt>Venue</dt><dd>{submittedPaper.venue}</dd></div>}
          {publicationType && <div><dt>Publication type</dt><dd>{publicationType}</dd></div>}
          <div><dt>Peer review status</dt><dd>{reviewStatus === "peer_reviewed" ? "Peer reviewed" : reviewStatus === "preprint" ? "Preprint" : reviewStatus}</dd></div>
        </dl>}
      </section>
      {startup && (
        <section className="panel detail-panel">
          <div className="panel-heading"><h2>What they are building</h2><strong className="funding-amount">{formatUsd(startup.funding.amount_usd)}</strong></div>
          <dl className="entry-information entry-facts">
            <div><dt>Company</dt><dd>{startup.company}</dd></div>
            <div><dt>Sector</dt><dd>{startup.sector}</dd></div>
            <div><dt>Idea</dt><dd>{startup.idea}</dd></div>
            <div><dt>Product</dt><dd>{startup.product}</dd></div>
            <div><dt>Problem solved</dt><dd>{startup.problem_solved}</dd></div>
            <div><dt>Round</dt><dd>{fundingRoundLabels[startup.funding.round]}{startup.funding.announced_on && <> · <time dateTime={startup.funding.announced_on}>{startup.funding.announced_on}</time></>}</dd></div>
            {startup.go_to_market?.first_customer && <div><dt>First customer</dt><dd>{startup.go_to_market.first_customer}</dd></div>}
            {startup.go_to_market?.replaced && <div><dt>Replaced</dt><dd>{startup.go_to_market.replaced}</dd></div>}
            {startup.go_to_market?.channel && <div><dt>How they reached them</dt><dd>{startup.go_to_market.channel}</dd></div>}
            {startup.go_to_market?.open_questions?.length ? <div><dt>Still open</dt><dd>{startup.go_to_market.open_questions.join("; ")}</dd></div> : null}
            {startup.funding.lead_investors?.length ? <div><dt>Lead investors</dt><dd>{startup.funding.lead_investors.join(", ")}</dd></div> : null}
            {startup.funding.total_raised_usd && <div><dt>Total raised</dt><dd>{formatUsd(startup.funding.total_raised_usd)}</dd></div>}
            {startup.funding.valuation_usd && <div><dt>Valuation</dt><dd>{formatUsd(startup.funding.valuation_usd)}</dd></div>}
            {startup.founders?.length ? <div><dt>Founders</dt><dd>{startup.founders.join(", ")}</dd></div> : null}
            {(startup.hq || startup.founded) && <div><dt>Headquarters</dt><dd>{[startup.hq, startup.founded && `founded ${startup.founded}`].filter(Boolean).join(", ")}</dd></div>}
          </dl>
        </section>
      )}
      {cognition && (
        <section className="panel detail-panel mind-panel">
          <div className="panel-heading"><h2>How to read people with this</h2><EvidenceBadge strength={cognition.study.evidence_strength} /></div>
          <dl className="entry-information entry-facts">
            <div><dt>Domain</dt><dd>{cognitionDomainLabels[cognition.domain]}</dd></div>
            <div><dt>Finding</dt><dd>{cognition.finding}</dd></div>
            <div><dt>Practical takeaway</dt><dd className="takeaway">{cognition.practical_takeaway}</dd></div>
            {cognition.observable_cues?.length ? <div><dt>What you can notice</dt><dd><ul className="topic-list">{cognition.observable_cues.map((cue) => <li key={cue}>{cue}</li>)}</ul></dd></div> : null}
            <div><dt>Caveats</dt><dd>{cognition.caveats}</dd></div>
            <div><dt>Study</dt><dd>{[
              studyDesignLabels[cognition.study.design],
              cognition.study.sample_size && `n = ${cognition.study.sample_size.toLocaleString("en-IN")}`,
              cognition.study.population,
              cognition.study.journal,
              cognition.study.peer_reviewed ? "peer reviewed" : "not peer reviewed",
              replicationLabels[cognition.study.replication].toLowerCase(),
            ].filter(Boolean).join(" · ")}</dd></div>
          </dl>
        </section>
      )}
      {cognition && <IndependentReviews client={client} storyId={story.id} operator={role === "operator"} />}
      {(profile?.why_it_matters || profile?.watch_next || (profile?.kind === "paper" && profile.reading_focus)) && (
        <section className="panel detail-panel">
          <div className="panel-heading"><h2>Research notes</h2></div>
          <dl className="entry-information entry-facts">
            {profile.why_it_matters && <div><dt>Why it matters</dt><dd>{profile.why_it_matters}</dd></div>}
            {profile.watch_next && <div><dt>What to watch next</dt><dd>{profile.watch_next}</dd></div>}
            {profile.kind === "paper" && profile.reading_focus && <div><dt>What to read</dt><dd>{profile.reading_focus}</dd></div>}
          </dl>
        </section>
      )}
      <section className="panel detail-panel">
        <div className="panel-heading"><h2>Source records</h2><span className="muted">{story.story_sources.length}</span></div>
        <ul className="feed">
          {story.story_sources.map((source) => (
            <li key={source.id}>
              <div className="feed-meta"><span className="domain-tag">{source.source.name}</span>
                <span>{source.source_role === "citation_metadata" ? "Citation metadata" : "Submitted reference"}</span></div>
              <h3><a href={source.source_url} target="_blank" rel="noreferrer">{source.source_title}</a></h3>
              <p>Recorded {localTime(source.retrieved_at)}</p>
            </li>
          ))}
        </ul>
      </section>
    </DashboardShell>
  );
}
