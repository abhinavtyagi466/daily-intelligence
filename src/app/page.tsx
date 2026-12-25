import { Activity, Search } from "lucide-react";
import type { SupabaseClient } from "@supabase/supabase-js";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AwaitingTakeaways, CognitionCards, CognitionDomainTabs, cognitionHref, type CognitionFilters } from "@/components/cognition-feed";
import { DashboardShell, sections, type View } from "@/components/dashboard-shell";
import { RunResearchButton } from "@/components/dashboard-controls";
import { DashboardOverview } from "@/components/dashboard-overview";
import { EvidenceAuditPanel } from "@/components/evidence-audit";
import { FeedAlertList, FeedWindows } from "@/components/feed-health";
import { FocusView } from "@/components/focus-panel";
import { DueReviewsPanel } from "@/components/learning-review";
import { ObservedTrends, PatternExplorer } from "@/components/patterns";
import { CardDisclosure, LastCompletedRuns, localTime, RunSummary, StoryFeed } from "@/components/research-feed";
import { StartupCards, TopRaises } from "@/components/startups-board";
import { Button } from "@/components/ui/button";
import { getFeedHealth } from "@/lib/ingestion/health";
import { patternFocus } from "@/lib/pattern-schema";
import { getLearningCards, getLearningOverview, listDueStories } from "@/lib/learning";
import { getAIPatterns } from "@/lib/patterns";
import {
  cognitionDomain, evidenceStrength, fundingRound, fundingRoundLabels, mindDomains, paperAudience, paperAudienceLabels,
} from "@/lib/story-schema";
import { lastCompletedRuns, listRuns, listSources, listStories, type StoryListOptions } from "@/lib/stories";
import { trendCanonicalUrl } from "@/lib/trend-publication";
import { requireDashboardAccess } from "@/lib/supabase/session";

export const maxDuration = 60;
const pageSize = 12;

const subtitles: Record<View, string> = {
  overview: "AI frontier and human cognition in one place: what is new, who is funded, and what the research says about people.",
  focus: "One question for the week: your current answer, the evidence on both sides, and what would change your mind.",
  trends: "Follow emerging AI topics, the evidence behind them, and what to watch next.",
  technologies: "Track technology releases and research-backed engineering methods.",
  startups: "Recently funded startups: what they are building, the problem they solve, and who backed them.",
  cognition: "New findings in neuropsychology and cognitive science, each with a practical takeaway for reading people better.",
  papers: "Browse AI and cognition papers, with links to the paper and code when available.",
  patterns: "Compare recurring topics across periods, find related themes, and trace links between developments.",
  stories: "Search all saved updates and open their original sources.",
  sources: "Inspect registered research feeds and submitted reference origins.",
  health: "Review the status and record counts of recent ingestion runs.",
};

function Pagination({ page, count, href }: { page: number; count: number; href: (page: number) => string }) {
  const pages = Math.max(1, Math.ceil(count / pageSize));
  if (pages <= 1 && page <= 1) return null;
  return (
    <nav className="pagination" aria-label="Results pages">
      {page > 1 && <Link href={href(Math.min(page - 1, pages))} prefetch={false}>Previous</Link>}
      <span>Page {page} of {pages}</span>
      {page < pages && <Link href={href(page + 1)} prefetch={false}>Next</Link>}
    </nav>
  );
}

function SearchPanel({ view, label, query, count, filters, modified, children }: {
  view: View; label: string; query: string; count: number; filters?: ReactNode; modified?: boolean; children: ReactNode;
}) {
  return (
    <section className="panel reading-board" aria-label={`${label} results`}>
      <div className="panel-heading search-heading reading-toolbar">
        <form method="get" className={filters ? "search-form filter-search" : "search-form"}>
          <input type="hidden" name="view" value={view} />
          <label className="search-input"><Search size={17} /><span className="sr-only">Search {label}</span>
            <input name="q" type="search" key={query} defaultValue={query} placeholder="Search keywords" maxLength={120} />
          </label>
          {filters}
          <Button variant="outline" type="submit">Apply</Button>
        </form>
        <div className="reading-filter-status">
          <span>{count.toLocaleString("en-IN")} {count === 1 ? "result" : "results"}</span>
          {(modified || query) && <Link href={`/?view=${view}`} prefetch={false}>Clear filters</Link>}
        </div>
      </div>
      {children}
    </section>
  );
}

function DateSort({ sort }: { sort: "recent" | "oldest" }) {
  return <select className="filter-select" name="sort" aria-label="Sort by date" key={sort} defaultValue={sort}>
    <option value="recent">Newest first</option>
    <option value="oldest">Oldest first</option>
  </select>;
}

function FeedLoading() {
  return <p className="panel panel-loading" role="status">Loading updates…</p>;
}

async function WithStoryList({ data, children }: {
  data: ReturnType<typeof listStories>; children: (feed: Awaited<ReturnType<typeof listStories>>) => ReactNode | Promise<ReactNode>;
}) {
  return children(await data);
}

async function PendingPapers({ client, includeAll }: { client: SupabaseClient; includeAll: boolean }) {
  const { stories, count } = await listStories(client, { kind: "paper", domainCodes: mindDomains, audience: includeAll ? "any" : "general", size: 6 });
  return <AwaitingTakeaways stories={stories} count={count} includeAll={includeAll} />;
}

export default async function Dashboard({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, role } = await requireDashboardAccess();
  const params = await searchParams;
  const param = (name: string) => typeof params[name] === "string" ? params[name] : undefined;
  const section = sections.find(({ id }) => id === params.view) ?? sections[0];
  const view = section.id;
  const query = param("q")?.trim().slice(0, 120) ?? "";
  const dateSort = param("sort") === "oldest" ? "oldest" : "recent";
  const candidate = Number(param("page") ?? 1);
  const page = Number.isSafeInteger(candidate) ? Math.max(1, Math.min(candidate, 10000)) : 1;
  const link = (values: Record<string, string | undefined>) => `/?${new URLSearchParams(
    Object.entries({ view, ...(query ? { q: query } : {}), ...values }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )}`;

  let body;
  if (view === "overview") {
    const selectedRange = params.range === "7" ? 7 : params.range === "30" ? 30 : 14;
    body = <DashboardOverview client={client} days={selectedRange} role={role} />;
  } else if (view === "focus") {
    body = <FocusView client={client} role={role} />;
  } else if (view === "patterns") {
    const days = params.range === "14" ? 14 : params.range === "30" ? 30 : 7;
    const focus = patternFocus.catch("all").parse(param("focus"));
    body = <PatternExplorer report={await getAIPatterns(client, days, true, focus)} days={days} focus={focus} />;
  } else if (view === "startups") {
    const sort = param("sort") === "recent" ? "recent" : param("sort") === "earliest" ? "earliest" : "funding";
    const round = fundingRound.safeParse(param("round")).data;
    const options: StoryListOptions = { kind: "startup", query, round, sort, page, size: pageSize };
    const feedRequest = listStories(client, options);
    const top = page === 1 && !query && !round ? listStories(client, { kind: "startup", sort: "funding", size: 8, withCount: false }) : null;
    body = (
      <div className="panel-stack">
        <Suspense fallback={<FeedLoading />}><WithStoryList data={feedRequest}>{(feed) =>
        <SearchPanel view={view} label={section.label} query={query} count={feed.count} modified={Boolean(round) || sort !== "funding"} filters={<>
          <select className="filter-select" name="sort" aria-label="Sort startups" key={`sort-${sort}`} defaultValue={sort}>
            <option value="funding">Largest raise first</option>
            <option value="earliest">Smallest or undisclosed raise first</option>
            <option value="recent">Most recent first</option>
          </select>
          <select className="filter-select" name="round" aria-label="Funding round" key={`round-${round}`} defaultValue={round ?? ""}>
            <option value="">All rounds</option>
            {fundingRound.options.map((value) => <option value={value} key={value}>{fundingRoundLabels[value]}</option>)}
          </select>
        </>}>
          <StartupCards stories={feed.stories} query={query} />
          <Pagination page={page} count={feed.count} href={(next) => link({ sort, round, page: String(next) })} />
        </SearchPanel>}</WithStoryList></Suspense>
        {top && <CardDisclosure label="Compare the largest disclosed raises">
          <Suspense fallback={<FeedLoading />}><WithStoryList data={top}>{(result) => <TopRaises stories={result.stories} />}</WithStoryList></Suspense>
        </CardDisclosure>}
      </div>
    );
  } else if (view === "cognition") {
    const filters: CognitionFilters = {
      domain: cognitionDomain.safeParse(param("domain")).data,
      strength: evidenceStrength.safeParse(param("strength")).data,
      learn: param("learn") === "1",
      due: param("learn") === "1" && param("due") === "1",
      query,
      sort: dateSort,
      includeAll: param("audience") === "all",
    };
    const dueIds = filters.due ? await getLearningOverview(client).then(({ due }) => due.map(({ story_id }) => story_id), (error) => {
      console.error("Could not load due reviews", error instanceof Error ? error.message : error);
      return [];
    }) : null;
    const feedRequest = dueIds
      ? listDueStories(client, { dueIds, cognitionDomain: filters.domain, strength: filters.strength, query, page, size: pageSize, sort: dateSort })
      : listStories(client, { kind: "cognition", cognitionDomain: filters.domain, strength: filters.strength, query, page, size: pageSize, sort: dateSort });
    body = (
      <div className="panel-stack">
        <section className="panel cognition-controls">
          <CognitionDomainTabs filters={filters} />
          <div className="feed-meta">
            <Link prefetch={false} href={cognitionHref({ ...filters, learn: !filters.learn })} className="learn-toggle" aria-pressed={filters.learn}>
              {filters.learn ? "Learning mode on: write your answer, then see the takeaway" : "Turn on learning mode"}
            </Link>
            {filters.learn && (
              <Link prefetch={false} href={cognitionHref({ ...filters, due: !filters.due })} className="learn-toggle" aria-pressed={filters.due}>
                {filters.due ? "Showing only insights due today" : "Show only insights due today"}
              </Link>
            )}
          </div>
        </section>
        <Suspense fallback={<FeedLoading />}><WithStoryList data={feedRequest}>{async (feed) => {
          const learning = filters.learn ? await getLearningCards(client, feed.stories.map(({ id }) => id)).catch((error) => {
            console.error("Could not load review progress", error instanceof Error ? error.message : error);
            return {};
          }) : {};
          return <SearchPanel view={view} label={section.label} query={query} count={feed.count} modified={Boolean(filters.domain || filters.strength || filters.learn || filters.includeAll || dateSort === "oldest")} filters={<>
          <DateSort sort={dateSort} />
          {filters.includeAll && <input type="hidden" name="audience" value="all" />}
          {filters.domain && <input type="hidden" name="domain" value={filters.domain} />}
          {filters.learn && <input type="hidden" name="learn" value="1" />}
          {filters.due && <input type="hidden" name="due" value="1" />}
          <select className="filter-select" name="strength" aria-label="Evidence strength" key={`strength-${filters.strength}`} defaultValue={filters.strength ?? ""}>
            <option value="">Any evidence</option>
            <option value="strong">Strong evidence</option>
            <option value="moderate">Moderate evidence</option>
            <option value="weak">Weak evidence</option>
          </select>
        </>}>
          <CognitionCards stories={feed.stories} filters={filters} learning={learning} />
          <Pagination page={page} count={feed.count} href={(next) => `${cognitionHref(filters)}&page=${next}`} />
        </SearchPanel>;
        }}</WithStoryList></Suspense>
        <Suspense fallback={null}><DueReviewsPanel client={client} /></Suspense>
        <CardDisclosure label="Evidence audit and incoming papers">
          <Suspense fallback={null}><EvidenceAuditPanel client={client} role={role} /></Suspense>
          <Suspense fallback={null}><PendingPapers client={client} includeAll={Boolean(filters.includeAll)} /></Suspense>
        </CardDisclosure>
      </div>
    );
  } else if (view === "stories" || "kind" in section) {
    const kind = "kind" in section ? section.kind : undefined;
    const area = kind === "paper" ? (param("area") === "ai" ? "ai" : param("area") === "mind" ? "mind" : undefined) : undefined;
    const domainCodes = area === "mind" ? mindDomains : area === "ai" ? ["ai-ml", "startups"] : undefined;
    const trendDays = 14;
    const trendKey = kind === "trend" ? param("trendKey") : undefined;
    const exactCanonicalUrl = trendKey ? trendCanonicalUrl(process.env.MCP_SERVER_URL, trendKey) : undefined;
    const observed = kind === "trend" && page === 1 && !query && !trendKey
      ? getAIPatterns(client, trendDays, false, "ai").catch(() => {
        console.error("Could not load tracked coverage on AI Trends");
        return null;
      })
      : null;
    // Papers hide records screened out as supplements or notices unless "Filtered out" is chosen.
    const audienceParam = param("audience");
    const audience = kind !== "paper" ? undefined
      : audienceParam === "filtered" ? "filtered" : paperAudience.safeParse(audienceParam).data;
    const feedRequest = trendKey !== undefined && !exactCanonicalUrl ? Promise.resolve({ stories: [], count: 0 }) : listStories(client, {
      query: trendKey === undefined ? query : undefined, page: trendKey === undefined ? page : 1,
      size: trendKey === undefined ? pageSize : 1, kind, domainCodes, exactCanonicalUrl, sort: dateSort,
      ...(kind === "paper" ? audience === "filtered" ? { excludedOnly: true } : { audience: audience ?? "any" } : {}),
    });
    if (trendKey !== undefined) {
      const [story] = (await feedRequest).stories;
      if (story) redirect(`/stories/${story.id}`);
    }
    body = (
      <div className="panel-stack">
        {kind === "trend" && (
          <p className="reading-deck muted">
            {trendKey !== undefined ? <>No trend found at this link. <Link href="/?view=trends" prefetch={false}>See all AI trends</Link></>
              : "Editorial trends draw on independently published evidence. Tracked coverage below measures what was saved, not adoption."}
          </p>
        )}
        <Suspense fallback={<FeedLoading />}><WithStoryList data={feedRequest}>{(feed) =>
        <SearchPanel view={view} label={section.label} query={query} count={feed.count} modified={Boolean(area || audience || dateSort === "oldest")} filters={<>
          <DateSort sort={dateSort} />
          {kind === "paper" && <>
          <select className="filter-select" name="area" aria-label="Paper area" key={`area-${area}`} defaultValue={area ?? ""}>
            <option value="">All papers</option>
            <option value="ai">AI and computing</option>
            <option value="mind">Cognition and neuroscience</option>
          </select>
          <select className="filter-select" name="audience" aria-label="Study population" key={`audience-${audience}`} defaultValue={audience ?? ""}>
            <option value="">All populations</option>
            {paperAudience.options.map((value) => <option value={value} key={value}>{paperAudienceLabels[value]}</option>)}
            <option value="filtered">Filtered out</option>
          </select>
          </>}
        </>}>
          <StoryFeed stories={feed.stories} query={query} kind={kind} />
          <Pagination page={page} count={feed.count} href={(next) => link({ area, audience, sort: dateSort, page: String(next) })} />
        </SearchPanel>}</WithStoryList></Suspense>
        {observed && <CardDisclosure label="Tracked coverage">
          <Suspense fallback={null}><ObservedTrends data={observed} days={trendDays} /></Suspense>
        </CardDisclosure>}
      </div>
    );
  } else if (view === "sources") {
    const sources = await listSources(client);
    body = (
      <section className="panel">
        <div className="panel-heading"><h2>Registered sources</h2><span className="muted">Up to 100 sources</span></div>
        <ul className="list">
          {sources.map((source) => (
            <li key={source.id}>
              <a href={source.base_url} target="_blank" rel="noreferrer">{source.name}</a>
              <span className="muted">{source.enabled ? "Active feed" : "Submitted reference"}</span>
              {source.enabled && <span className="muted">Last fetched {localTime(source.last_successful_fetch)}</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  } else {
    const [runs, feeds, health] = await Promise.all([listRuns(client), lastCompletedRuns(client), getFeedHealth(client)]);
    body = (
      <div className="panel-stack">
        <FeedAlertList alerts={health.alerts} />
        <section className="panel">
          <div className="panel-heading"><h2>Feed health</h2><span className="muted">Partial runs do not count as successful</span></div>
          <LastCompletedRuns feeds={feeds} />
        </section>
        {health.feeds.some(({ window }) => window) && (
          <section className="panel">
            <div className="panel-heading"><h2>Reading progress</h2><span className="muted">By date window</span></div>
            <FeedWindows feeds={health.feeds} />
          </section>
        )}
        <section className="panel">
          <div className="panel-heading"><h2>Recent runs</h2></div>
          {runs.length ? runs.map((run) => <RunSummary key={run.id} run={run} />)
            : <div className="empty"><Activity size={24} /><h3>No runs recorded</h3><p>Use Run Research Now on the Command Center to fetch PubMed and journal papers.</p></div>}
        </section>
      </div>
    );
  }

  return (
    <DashboardShell selected={view}>
      <div className="page-heading">
        <div><h1>{section.label}</h1><p>{subtitles[view]}</p></div>
        {(view === "overview" || view === "cognition") && role === "operator" && <RunResearchButton />}
      </div>
      {body}
    </DashboardShell>
  );
}
