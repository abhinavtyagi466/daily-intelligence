import { z } from "zod";
import type { View } from "./views";

const pageContent = z.object({
  path: z.string(),
  sections: z.array(z.string()),
  read_tools: z.array(z.string()),
  write_tools: z.array(z.string()),
  workflow: z.string(),
});

const dashboardPages = {
  overview: {
    path: "/",
    sections: ["Category totals", "Coverage briefing", "Latest updates", "Top funded startups", "Latest cognition takeaway", "Reading priorities", "Activity by day", "Startup sectors by funding", "Ingestion status"],
    read_tools: ["get_workspace_overview"],
    write_tools: ["save_ai_update", "save_startup", "save_cognition_insight", "run_neuro_ingestion"],
    workflow: "Save sourced updates in their categories. The Command Center calculates all counts, charts and reading priorities from saved content.",
  },
  focus: {
    path: "/?view=focus",
    sections: ["Pinned question", "Current answer", "Next test", "Search terms", "Supporting evidence", "Conflicting evidence", "Answer history"],
    read_tools: ["get_research_focus", "search_intelligence", "get_story"],
    write_tools: ["link_focus_evidence", "save_research_focus"],
    workflow: "Start each run with get_research_focus. Search saved stories with its search terms for evidence on both sides and link each with link_focus_evidence and a one-line note. Change the owner's answer only with save_research_focus, a reason grounded in a saved story and its story_id; say plainly when nothing changed. Saved stories matching the search terms lead the Command Center reading priorities.",
  },
  trends: {
    path: "/?view=trends",
    sections: ["Trends in tracked coverage", "AI trend cards", "Topics", "Implications", "What to watch next", "Sources"],
    read_tools: ["get_ai_patterns", "search_intelligence", "get_story"],
    write_tools: ["save_ai_update"],
    workflow: "Use ai_profile.kind=trend. Add a sourced summary, topics, why_it_matters and watch_next when supported.",
  },
  technologies: {
    path: "/?view=technologies",
    sections: ["Release cards", "Research-backed methods", "Official documentation links"],
    read_tools: ["search_intelligence", "get_story"],
    write_tools: ["save_ai_update"],
    workflow: "Use save_ai_update with kind=technology for model, tool and platform releases, citing the official announcement. For a paper that introduces a concrete engineering method, use kind=paper with technology_method=true to show it here and in Research Papers.",
  },
  startups: {
    path: "/?view=startups",
    sections: ["Top raises chart", "Startup cards", "Funding round and amount", "Lead investors", "Idea", "Product", "Problem solved", "Sector filter", "Sort by funding or date"],
    read_tools: ["list_startups", "search_intelligence", "get_story"],
    write_tools: ["save_startup"],
    workflow: "Use list_startups to check for duplicates, then save_startup with the funding announcement as canonical_url and in source_records. Summary explains what the company is building. Fill idea, product and problem_solved separately. Record amount_usd only when disclosed; convert other currencies to USD and say so in the summary.",
  },
  cognition: {
    path: "/?view=cognition",
    sections: ["Domain tabs", "Insight cards", "Finding", "Evidence badge (design, sample, peer review, strength, replication)", "How to read people with this", "Observable cues", "Caveats", "Research awaiting a takeaway", "Learning mode (answer first, then recall after 1, 3, 7 and 21 days)", "Due for recall today", "Evidence audit"],
    read_tools: ["list_cognition_insights", "get_cognition_digest", "list_insights_for_review", "search_intelligence", "get_story"],
    write_tools: ["save_cognition_insight", "run_neuro_ingestion", "submit_insight_review"],
    workflow: "Run run_neuro_ingestion to fetch new PubMed and journal papers. Read papers awaiting a takeaway with list_cognition_insights(pending=true), then save_cognition_insight reusing the paper's DOI canonical_url so the paper becomes an insight. Rate evidence honestly: single or unreplicated studies are weak. Takeaways must stay within what the study shows. Weekly evidence audit: call list_insights_for_review, grade each insight blind from its abstract, then submit_insight_review. Learning progress is private to each dashboard user and has no MCP tool.",
  },
  papers: {
    path: "/?view=papers",
    sections: ["Paper cards", "AI or cognition filter", "Original paper", "Code", "DOI", "Authors", "Venue", "Publication type", "Review status", "Reading focus"],
    read_tools: ["search_intelligence", "get_story"],
    write_tools: ["save_ai_update", "run_neuro_ingestion", "run_crossref_ingestion"],
    workflow: "Use ai_profile.kind=paper and its paper object for supported bibliographic fields. Use the DOI link as canonical_url when known. Papers in psychology, neuroscience or cognition domains appear under the cognition filter.",
  },
  patterns: {
    path: "/?view=patterns",
    sections: ["AI or cognition focus", "Period comparison", "Topic counts", "Shared coverage", "Citations", "Source-attributed links", "Supporting updates"],
    read_tools: ["get_ai_patterns", "get_story"],
    write_tools: ["save_story_connection"],
    workflow: "Topic counts and shared coverage derive from saved updates. Use save_story_connection after both stories are saved and an original source explicitly supports the directional relationship.",
  },
  stories: {
    path: "/?view=stories",
    sections: ["All updates", "Search", "Category and date", "Source links", "Published today and Added today labels"],
    read_tools: ["search_intelligence", "get_story"],
    write_tools: ["upsert_story"],
    workflow: "Use one canonical HTTPS URL per update and cite at least one source. To edit a story, read it first and save the full updated payload using its same canonical URL and a new idempotency key.",
  },
  sources: {
    path: "/?view=sources",
    sections: ["Source name and origin", "Active feed or submitted reference", "Last successful fetch"],
    read_tools: ["list_workspace_sources", "get_story"],
    write_tools: ["upsert_story", "run_neuro_ingestion"],
    workflow: "Saving a sourced story registers its source name and origin. Active feeds (PubMed and Crossref) are application configuration and fetch timestamps come from successful ingestion runs.",
  },
  health: {
    path: "/?view=health",
    sections: ["Newest ingestion runs", "Source", "Start and finish time", "Status", "Collected, created and rejected counts", "Errors"],
    read_tools: ["list_ingestion_runs", "get_system_status"],
    write_tools: ["run_neuro_ingestion", "run_crossref_ingestion"],
    workflow: "When the user requests ingestion, run the research feeds and read back the runs. Health records come from execution outcomes.",
  },
} satisfies Record<View, z.output<typeof pageContent>>;

const otherPages = {
  story_detail: {
    path: "/stories/{story_id}",
    sections: ["Title and summary", "Publication date", "Domains", "Original source", "Startup or cognition details", "Research notes", "Source records"],
    read_tools: ["get_story"],
    write_tools: ["upsert_story"],
    workflow: "Open a saved story ID. Its metadata, links, source records and details come from the same stored story payload.",
  },
  login: {
    path: "/login",
    sections: ["Dashboard login", "Workspace membership status"],
    read_tools: [],
    write_tools: [],
    workflow: "Supabase Auth and administrator-managed workspace membership control dashboard sign-in.",
  },
} satisfies Record<string, z.output<typeof pageContent>>;

export const workspaceContentMapResult = z.object({
  pages: z.array(pageContent.extend({ id: z.string() })),
});

export const workspaceContentMap = {
  pages: Object.entries({ ...dashboardPages, ...otherPages }).map(([id, page]) => ({ id, ...page })),
} satisfies z.output<typeof workspaceContentMapResult>;
