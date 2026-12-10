import assert from "node:assert/strict";
import { test } from "node:test";
import { planBackfill, type SavedStory } from "../src/lib/ingestion/backfill";
import { audienceOf, classifyRecord, cleanTarget, type RecordFacts } from "../src/lib/ingestion/classify";
import { crossref, summarize } from "../src/lib/ingestion/crossref";
import { parsePubmedArticle, pubmed } from "../src/lib/ingestion/pubmed";
import { canonicalUrl, cognitionInput, startupInput, storyUpsertInput } from "../src/lib/story-schema";

test("normalizes Crossref metadata while preserving a resolvable DOI and source link", () => {
  const { story, paper } = crossref.normalize({
    DOI: "10.1162/TACL.A.643",
    title: ["Accelerating Language Model Workflows with <scp>Prompt Choreography</scp>"],
    type: "journal-article",
    ISSN: ["2307-387X"],
    published: { "date-parts": [[2026, 3, 16]] },
    author: [{ given: "Author", family: "Name" }],
  });
  assert.equal(story.title, "Accelerating Language Model Workflows with Prompt Choreography");
  assert.equal(story.canonical_url, "https://doi.org/10.1162/tacl.a.643");
  assert.equal(story.source_records[0].source_url, "https://api.crossref.org/works/10.1162/tacl.a.643");
  assert.equal(story.published_at, "2026-03-16T00:00:00.000Z");
  assert.deepEqual(story.domains, ["ai-ml"]);
  assert.match(story.summary, /did not share an abstract/);
  assert.deepEqual(paper.authors, ["Author Name"]);
});

test("uses the Crossref abstract as the summary and files journals under their domain", () => {
  const { story } = crossref.normalize({
    DOI: "10.1016/j.neuropsychologia.2026.01.001",
    title: ["Gaze and recall"],
    abstract: "<jats:title>Abstract</jats:title><jats:p>Participants looked away more often while recalling difficult items &#x2014; an effect seen in 3 studies.</jats:p>",
    type: "journal-article",
    ISSN: ["0028-3932"],
  });
  assert.equal(story.summary, "Participants looked away more often while recalling difficult items — an effect seen in 3 studies.");
  assert.deepEqual(story.domains, ["neuroscience"]);
  assert.equal(summarize("One. Two three four five.", 12), "One. Two…");
});

const pubmedXml = `
  <MedlineCitation Status="MEDLINE"><PMID Version="1">40000001</PMID>
  <Article><Journal><Title>Emotion (Washington, D.C.)</Title></Journal>
    <ArticleTitle>Reading &lt;i&gt;micro&lt;/i&gt; expressions in conversation.</ArticleTitle>
    <ELocationID EIdType="doi" ValidYN="Y">10.1037/EMO0001234</ELocationID>
    <Abstract><AbstractText Label="BACKGROUND">People infer feelings from faces.</AbstractText>
      <AbstractText Label="RESULTS">Accuracy was 58% (n = 412), barely above chance.</AbstractText></Abstract>
    <AuthorList><Author><LastName>Rao</LastName><ForeName>Priya</ForeName></Author><Author><CollectiveName>Emotion Lab</CollectiveName></Author></AuthorList>
    <PublicationTypeList><PublicationType UI="D016428">Journal Article</PublicationType><PublicationType UI="D017418">Meta-Analysis</PublicationType></PublicationTypeList>
    <ArticleDate DateType="Electronic"><Year>2026</Year><Month>11</Month><Day>30</Day></ArticleDate>
  </Article></MedlineCitation>
  <PubmedData><ReferenceList><Reference><ArticleIdList><ArticleId IdType="doi">10.9999/cited</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData>`;

test("parses a PubMed article into a cognition paper with its own DOI and abstract", () => {
  const parsed = parsePubmedArticle(pubmedXml);
  assert.deepEqual(parsed, {
    pmid: "40000001", doi: "10.1037/emo0001234",
    title: "Reading micro expressions in conversation",
    abstract: "Background: People infer feelings from faces. Results: Accuracy was 58% (n = 412), barely above chance.",
    journal: "Emotion (Washington, D.C.)", published_at: "2026-11-30T00:00:00.000Z",
    authors: ["Priya Rao", "Emotion Lab"], publication_type: "meta-analysis",
    publication_types: ["journal article", "meta-analysis"], corrections: [],
  });
  const { story, paper } = pubmed.normalize(parsed);
  assert.equal(story.canonical_url, "https://doi.org/10.1037/emo0001234");
  assert.deepEqual(story.domains, ["psychology"]);
  assert.equal(story.source_records[0].source_url, "https://pubmed.ncbi.nlm.nih.gov/40000001/");
  assert.equal(paper.publication_type, "meta-analysis");
  assert.throws(() => pubmed.normalize({ ...parsed, doi: undefined }), "Articles without a DOI are skipped");
});

const sourced = {
  canonical_url: "https://example.org/announcement", title: "Example", summary: "Example",
  domains: ["startups"], idempotency_key: "test-key",
  source_records: [{ source_name: "Example", source_url: "https://example.org/announcement?utm_source=x", source_title: "Example" }],
} as const;

test("startup and cognition inputs require their evidence and honest structure", () => {
  const startup = {
    company: "Example", sector: "Robotics", idea: "Idea", product: "Product", problem_solved: "Problem",
    funding: { round: "seed", amount_usd: 4_000_000 },
  };
  assert.equal(startupInput.safeParse({ ...sourced, startup }).success, true);
  assert.equal(startupInput.safeParse({ ...sourced, startup, source_records: [{ ...sourced.source_records[0], source_url: "https://example.org/other" }] }).success, false);
  assert.equal(startupInput.safeParse({ ...sourced, startup: { ...startup, funding: { round: "seed", amount_usd: -1 } } }).success, false);
  const cognition = {
    finding: "Finding", domain: "emotion", practical_takeaway: "Takeaway", caveats: "Small sample",
    study: { design: "experiment", peer_reviewed: true, evidence_strength: "weak" },
  };
  const parsed = cognitionInput.parse({ ...sourced, domains: ["cognition"], cognition });
  assert.equal(parsed.cognition.study.replication, "unknown");
  assert.equal(cognitionInput.safeParse({ ...sourced, domains: ["cognition"], cognition: { ...cognition, caveats: undefined } }).success, false);
  assert.equal(cognitionInput.safeParse({ ...sourced, domains: ["cognition"], cognition: { ...cognition, domain: "astrology" } }).success, false);
});

test("normalizes optional transport noise and rejects incomplete or unsafe story inputs", () => {
  assert.equal(canonicalUrl("https://dx.doi.org/10.1162/TACL.A.643?utm_source=example#section"), "https://doi.org/10.1162/tacl.a.643");
  assert.equal(canonicalUrl("https://example.org/report?version=2&utm_campaign=test#chapter"), "https://example.org/report?version=2");
  assert.equal(storyUpsertInput.safeParse({
    canonical_url: "https://example.org/report",
    title: "Example",
    summary: "Example",
    domains: ["ai-ml", "ai-ml"],
    source_records: [{ source_name: "Example", source_url: "javascript:alert(1)", source_title: "example" }],
    idempotency_key: "test-key",
  }).success, false);
  assert.equal(storyUpsertInput.safeParse({ ...sourced, domains: ["geopolitics"] }).success, false);
  assert.throws(() => crossref.normalize({ DOI: "invalid", title: ["Example"] }));
});

const facts = (title: string, extra: Partial<RecordFacts> = {}): RecordFacts => ({
  title, abstract: "", publicationTypes: ["journal-article"], doi: "10.5555/fixture", url: "https://doi.org/10.5555/fixture",
  updates: [], noticesOnSelf: [], ...extra,
});

test("classifies the live junk examples and keeps clinical and youth research with a label", () => {
  const decide = (title: string, extra?: Partial<RecordFacts>) => classifyRecord(facts(title, extra));
  assert.deepEqual(decide("Supplemental Material for Reciprocal Effects Between Loneliness and Self-Esteem"), { action: "skip", reason: "supplement" });
  assert.deepEqual(decide("Reciprocal effects", { supplementTo: true }), { action: "skip", reason: "supplement" });
  assert.deepEqual(decide("Cognition outstanding reviewer awards - 2026"), { action: "skip", reason: "award_or_announcement" });
  assert.deepEqual(decide("Editorial Board"), { action: "skip", reason: "front_matter" });
  assert.deepEqual(decide("Issue Information"), { action: "skip", reason: "front_matter" });
  assert.deepEqual(decide("Correction to Rao et al. (2026)"), { action: "skip", reason: "correction_untracked" });
  assert.deepEqual(decide("Gaze and recall", { doi: undefined }), { action: "skip", reason: "missing_doi" });
  assert.deepEqual(decide("The Building Blocks of Cooperation in Schizophrenia: Evidence from Joint Action"),
    { action: "keep", audience: "clinical", notices: [] });
  assert.deepEqual(decide("Developmental Changes in the Precision of Children's Representations of Number"),
    { action: "keep", audience: "youth", notices: [] });
  // Mentions alone do not trigger a rule.
  for (const title of [
    "How reviewers judge awards: a field experiment on fairness",
    "Correction for guessing in emotion recognition tests",
    "Contents of working memory guide attention",
    "Childhood memories and adult trust",
  ]) {
    const decision = decide(title, { abstract: "A".repeat(500) });
    assert.deepEqual(decision, { action: "keep", audience: "general", notices: [] }, title);
  }
});

test("audience labels need a population named in the title or a sample-defining phrase in the abstract", () => {
  assert.equal(audienceOf("Trust in faces", "Patients with schizophrenia and healthy controls rated faces."), "clinical");
  assert.equal(audienceOf("Trust in faces", "We tested 5-year-olds and adults."), "youth");
  assert.equal(audienceOf("Trust in faces", "Infants aged 9 months looked longer at happy faces."), "youth");
  assert.equal(audienceOf("Trust in faces", "Participants were 18-year-olds at a university."), "general");
  assert.equal(audienceOf("Trust in faces", "Depression and stress were measured as covariates."), "general");
  assert.equal(audienceOf("Emotion recognition in children with autism", ""), "clinical");
  assert.equal(audienceOf("Adolescent peer influence on risk taking", ""), "youth");
});

test("a correction becomes a notice only when the corrected paper is already saved", () => {
  const saved = new Map([["doi:10.1037/emo0001234", "paper-a"], ["title:faces we trust at a glance", "paper-b"]]);
  const byDoi = facts("Correction to Rao et al. (2026)", {
    url: "https://doi.org/10.1037/emo0001300", updates: [{ kind: "correction", target: { doi: "10.1037/emo0001234" } }],
  });
  assert.deepEqual(classifyRecord(byDoi, saved), {
    action: "notice", kind: "correction", noticeUrl: "https://doi.org/10.1037/emo0001300",
    noticeTitle: "Correction to Rao et al. (2026)", storyIds: ["paper-a"],
  });
  const byTitle = facts("Retraction notice to “Faces we trust at a glance”");
  assert.deepEqual(classifyRecord(byTitle, saved), {
    action: "notice", kind: "retraction", noticeUrl: byTitle.url, noticeTitle: byTitle.title, storyIds: ["paper-b"],
  });
  assert.deepEqual(classifyRecord(byDoi, new Map()), { action: "skip", reason: "correction_untracked" });
  assert.equal(cleanTarget("Smith et al., Faces we trust at a glance"), "Faces we trust at a glance");
  assert.equal(cleanTarget("“Faces we trust at a glance” [Cognition 245 (2026) 105001]"), "Faces we trust at a glance");
});

test("Crossref and PubMed expose correction links, supplements and retractions to screening", () => {
  const notice = crossref.inspect({
    DOI: "10.1037/EMO0001300", title: ["Correction to Rao et al. (2026)"], type: "journal-article",
    "update-to": [{ DOI: "10.1037/EMO0001234", type: "correction" }, { DOI: "10.1037/emo0001235", type: "new_version" }, { broken: true }],
    relation: { "is-supplement-to": [{ "id-type": "doi", id: "10.1037/emo0001234" }] },
  });
  assert.deepEqual(notice.updates, [{ kind: "correction", target: { doi: "10.1037/emo0001234" } }]);
  assert.equal(notice.supplementTo, true);
  assert.equal(notice.url, "https://doi.org/10.1037/emo0001300");
  assert.throws(() => crossref.inspect({ DOI: "invalid", title: ["Broken"], type: "journal-article" }));

  const erratum = parsePubmedArticle(`<MedlineCitation><PMID Version="1">41000010</PMID><Article><Journal><Title>Emotion</Title></Journal>
    <ArticleTitle>Erratum: Gaze cues in conversation.</ArticleTitle><Abstract></Abstract>
    <PublicationTypeList><PublicationType>Published Erratum</PublicationType></PublicationTypeList></Article>
    <CommentsCorrectionsList><CommentsCorrections RefType="ErratumFor"><RefSource>Emotion. 2026;26(1):1-9. doi: 10.1037/emo0001234.</RefSource>
    <PMID Version="1">41000001</PMID></CommentsCorrections><CommentsCorrections RefType="CommentOn"><PMID Version="1">1</PMID></CommentsCorrections>
    </CommentsCorrectionsList></MedlineCitation>`);
  assert.equal(erratum.pmid, "41000010");
  assert.deepEqual(erratum.corrections, [{ type: "ErratumFor", pmid: "41000001", doi: "10.1037/emo0001234" }]);
  const inspected = pubmed.inspect(erratum);
  assert.deepEqual(inspected.updates, [{ kind: "correction", target: { pmid: "41000001", doi: "10.1037/emo0001234" } }]);
  assert.equal(inspected.url, "https://pubmed.ncbi.nlm.nih.gov/41000010/");
  assert.deepEqual(classifyRecord(inspected, new Map([["pmid:41000001", "paper-a"]])), {
    action: "notice", kind: "correction", noticeUrl: inspected.url, noticeTitle: "Erratum: Gaze cues in conversation", storyIds: ["paper-a"],
  });
});

test("the backfill plan labels, excludes and reports notices without touching unchanged papers", () => {
  const saved = (id: string, title: string, extra: Partial<SavedStory> = {}): SavedStory => ({
    id, title, summary: "New article in Cognition. The publisher did not share an abstract with Crossref; open the DOI to read it.",
    canonical_url: `https://doi.org/10.5555/${id}`, kind: "paper", audience: null, excluded_reason: null,
    doi: `10.5555/${id}`, publication_type: "journal-article", ...extra,
  });
  const plans = planBackfill([
    saved("award", "Cognition outstanding reviewer awards - 2026"),
    saved("supplement", "Supplemental Material for Reciprocal Effects Between Loneliness and Self-Esteem"),
    saved("clinical", "The Building Blocks of Cooperation in Schizophrenia: Evidence from Joint Action"),
    saved("youth", "Developmental Changes in the Precision of Children's Representations of Number"),
    saved("general", "Faces we trust at a glance", { audience: "general" }),
    saved("notice", "Correction to “Faces we trust at a glance”"),
    saved("arxiv", "Agents that read faces", { canonical_url: "https://arxiv.org/abs/2601.00001", doi: null }),
    saved("insight", "An insight", { kind: "cognition" }),
  ]);
  assert.deepEqual(plans.map(({ id, change }) => [id, change]), [
    ["award", { audience: null, excluded_reason: "award_or_announcement" }],
    ["supplement", { audience: null, excluded_reason: "supplement" }],
    ["clinical", { audience: "clinical", excluded_reason: null }],
    ["youth", { audience: "youth", excluded_reason: null }],
    ["general", null],
    ["notice", { audience: null, excluded_reason: "correction_notice" }],
    ["arxiv", { audience: "general", excluded_reason: null }],
  ]);
  const notice = plans.find(({ id }) => id === "notice")!.decision;
  assert.deepEqual(notice.action === "notice" && notice.storyIds, ["general"]);
});
