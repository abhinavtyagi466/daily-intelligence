import type { PaperAudience } from "../story-schema";

/**
 * Screening for research feed records, run after a record is parsed and before anything is saved.
 * Each record gets one decision:
 * - keep: save it as a paper with an audience label (general, clinical or youth);
 * - skip: not research (supplements, awards, front matter, records without a DOI, corrections to papers we never saved);
 * - notice: a correction or retraction of a paper already saved; it is recorded on that paper instead of becoming a paper.
 * Filtering is a normal decision, never an error. Clinical and youth studies are always kept and only labelled.
 */

export type NoticeKind = "correction" | "retraction";
export type NoticeTarget = { doi?: string; pmid?: string; title?: string };

/** What a feed knows about one record, extracted before normalization. */
export type RecordFacts = {
  title: string;
  abstract: string;
  /** Lower-case publication types reported by the source. */
  publicationTypes: string[];
  /** Lower-case DOI, when the record has one. */
  doi?: string;
  /** HTTPS link to this record, used as the notice link when it is a correction or retraction. */
  url: string;
  /** Crossref says this record is a supplement to another work. */
  supplementTo?: boolean;
  /** This record corrects or retracts these works (Crossref update-to, PubMed ErratumFor/RetractionOf). */
  updates: { kind: NoticeKind; target: NoticeTarget }[];
  /** Corrections or retractions already published about this record (PubMed ErratumIn/RetractionIn). */
  noticesOnSelf: { kind: NoticeKind; url: string }[];
};

export const skipReasons = ["supplement", "award_or_announcement", "front_matter", "correction_untracked", "missing_doi"] as const;
export type SkipReason = (typeof skipReasons)[number];
export const skipReasonLabels: Record<SkipReason, string> = {
  supplement: "Supplements",
  award_or_announcement: "Awards and announcements",
  front_matter: "Front matter",
  correction_untracked: "Corrections to papers not saved here",
  missing_doi: "No DOI",
};

export type ClassifyDecision =
  | { action: "keep"; audience: PaperAudience; notices: { kind: NoticeKind; url: string }[] }
  | { action: "skip"; reason: SkipReason }
  | { action: "notice"; kind: NoticeKind; noticeUrl: string; noticeTitle: string; storyIds: string[] };

/** Saved story IDs keyed by `targetKeys`. */
export type SavedTargets = ReadonlyMap<string, string>;

// Skip rules match the start of the title so an article that merely mentions an award or a supplement is kept.
const supplement = /^(online |electronic )?(supplement(al|ary)?|supporting) (material|materials|information|data|file|files|appendix|appendices|tables?)\b/i;
const award = [
  /\b(reviewer|editorial|early[- ]career|distinguished|lifetime|best|outstanding)( reviewer| paper| article| contribution| achievement| scientific contribution)? awards?\b/i,
  /^(\d{4} )?awards? (for|of|in)\b/i,
  /\b(thank(s| you) to (our )?reviewers|reviewer (acknowledg\w*|list|thanks)|acknowledg\w* (of|to) (our )?reviewers)\b/i,
  /^(call for (papers|submissions|nominations|proposals)|announcement|announcing|in memoriam|obituary)\b/i,
];
const frontMatter = /^(editorial board|masthead|table of contents|contents|issue information|cover (image|picture|art)|front matter|back matter|(instructions|information|guidelines) for (authors|contributors)|copyright( page)?|title page|author index|subject index)\b\s*([-–—:(].*)?$/i;
// A correction or retraction notice by title: "Correction to …", "Corrigendum to “…”", "Erratum", "Retraction note: …".
// Used only when the record has no abstract to speak of, so a study titled "Correction for guessing…" is still kept.
const correctionTitle = /^(correction|corrigendum|erratum|errata)( notice| note)?(\s*:|\s+(to|for|regarding)\b:?|\s*$)\s*(.*)$/i;
const retractionTitle = /^(retraction|retracted( article)?|notice of retraction|expression of concern)( notice| note)?(\s*:|\s+(to|for|of|regarding)\b:?|\s*$)\s*(.*)$/i;
const noticeAbstractLimit = 400;
const noticeTypes: Record<string, NoticeKind> = {
  "published erratum": "correction", "retraction of publication": "retraction", "expression of concern": "correction",
};

/*
 * Audience labels are conservative: a paper is general unless its title names a clinical or young population,
 * or its abstract describes such a sample in words that only fit that sample ("patients with", "healthy controls",
 * "5-year-olds"). Broad words that also appear in general research (depression, stress, childhood, lesion) are not used.
 * Clinical wins over youth when both match, so "children with autism" is clinical.
 */
const clinicalTitle = /\b(schizophreni\w*|psychos[ie]s|psychotic|autis\w*|adhd|attention[- ]deficit|bipolar|major depressi\w*|depressive disorders?|clinical (depression|samples?|populations?|groups?|trials?)|dementia|alzheimer\w*|parkinson\w*|huntington\w*|epilep\w*|stroke|aphasi\w*|brain injur\w*|ptsd|post-?traumatic stress|obsessive[- ]compulsive|ocd|anorexi\w*|bulimi\w*|borderline personality|psychopatholog\w*|psychiatr\w*|patients?|disorders?|multiple sclerosis|neurodegenerat\w*|delusion\w*|hallucinat\w*)\b/i;
const clinicalAbstract = /\b(patients (with|who|diagnosed)|diagnosed with|healthy controls?|clinical (samples?|populations?|groups?)|psychiatric (patients|inpatients|outpatients|samples?))\b/i;
const youthTitle = /\b(child|child's|children|children's|infants?|infancy|toddlers?|preschool\w*|kindergarten\w*|adolescen\w*|teens?|teenagers?|youths?|juveniles?|school-?aged?|schoolchildren|pupils|newborns?|neonat\w*|bab(y|ies)|parent[- ]child|primary school|elementary school|middle school|high school)\b/i;
const youthAbstract = /\b(children|infants|toddlers|adolescents|preschoolers) (aged|ages|between the ages|from \d)/i;
const ageInYears = /\b(\d{1,2})(?:[- ]to[- ]\d{1,2})?[- ](month|year)[- ]olds?\b/gi;

/** Comparable form of a title: lower-case ASCII letters and digits separated by single spaces. */
export function normalizeTitle(title: string) {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function targetKeys({ doi, pmid, title }: NoticeTarget) {
  const keys: string[] = [];
  if (doi) keys.push(`doi:${doi.toLowerCase()}`);
  if (pmid) keys.push(`pmid:${pmid}`);
  const normalized = title ? normalizeTitle(title) : "";
  if (normalized.length >= 12) keys.push(`title:${normalized}`);
  return keys;
}

function noticeByTitle(title: string): { kind: NoticeKind; target?: string } | undefined {
  const correction = correctionTitle.exec(title);
  if (correction) return { kind: "correction", target: correction[5] };
  const retraction = retractionTitle.exec(title);
  if (retraction) return { kind: "retraction", target: retraction[6] };
}

/** The corrected paper's title inside a notice title: quoted text, or what follows an "Author et al. (2025)," prefix. */
export function cleanTarget(text: string | undefined) {
  if (!text) return undefined;
  const quoted = /^\s*["“](.+?)["”]/.exec(text) ?? /^\s*‘(.+?)’/.exec(text);
  const value = (quoted ? quoted[1] : text.replace(/\s*\[[^\]]*\]\s*$/, "")
    .replace(/^[^,"“]{1,80}\bet al\.?,?\s*(\(\d{4}\))?[,:.]?\s*/i, ""))
    .replace(/^["“‘\s]+|["”’.\s]+$/g, "").trim();
  return value || undefined;
}

/** Whether a record is a correction or retraction notice, and which works it is about. */
export function noticeDetails(facts: RecordFacts): { kind: NoticeKind; targets: NoticeTarget[] } | undefined {
  const byTitle = noticeByTitle(facts.title);
  const byType = facts.publicationTypes.map((type) => noticeTypes[type]).find(Boolean);
  const title = cleanTarget(byTitle?.target);
  const titleTarget = title ? [{ title }] : [];
  if (facts.updates.length) {
    const kind = facts.updates.some((update) => update.kind === "retraction") ? "retraction" : "correction";
    return { kind, targets: [...facts.updates.map(({ target }) => target), ...titleTarget] };
  }
  if (byType) return { kind: byType, targets: titleTarget };
  if (byTitle && facts.abstract.length < noticeAbstractLimit) return { kind: byTitle.kind, targets: titleTarget };
}

function isYouth(title: string, abstract: string) {
  if (youthTitle.test(title) || youthAbstract.test(abstract)) return true;
  for (const [, age, unit] of `${title} ${abstract}`.matchAll(ageInYears)) {
    if (unit.toLowerCase() === "month" || Number(age) < 18) return true;
  }
  return false;
}

export function audienceOf(title: string, abstract: string): PaperAudience {
  if (clinicalTitle.test(title) || clinicalAbstract.test(abstract)) return "clinical";
  if (isYouth(title, abstract)) return "youth";
  return "general";
}

export function classifyRecord(facts: RecordFacts, saved: SavedTargets = new Map()): ClassifyDecision {
  const title = facts.title.trim();
  if (facts.supplementTo || supplement.test(title)) return { action: "skip", reason: "supplement" };
  if (award.some((pattern) => pattern.test(title))) return { action: "skip", reason: "award_or_announcement" };
  if (frontMatter.test(title)) return { action: "skip", reason: "front_matter" };
  const notice = noticeDetails(facts);
  if (notice) {
    const storyIds = [...new Set(notice.targets.flatMap(targetKeys).map((key) => saved.get(key)).filter((id): id is string => !!id))];
    return storyIds.length
      ? { action: "notice", kind: notice.kind, noticeUrl: facts.url, noticeTitle: title.slice(0, 500), storyIds }
      : { action: "skip", reason: "correction_untracked" };
  }
  if (!facts.doi) return { action: "skip", reason: "missing_doi" };
  return { action: "keep", audience: audienceOf(title, facts.abstract), notices: facts.noticesOnSelf };
}
