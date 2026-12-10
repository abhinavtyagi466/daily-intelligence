import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { addDays, formatReviewDay, learnedStage, nextReviewStep, reviewIntervals } from "../src/lib/learning";
import { createTestDatabase } from "./helpers/db";

type Database = Awaited<ReturnType<typeof createTestDatabase>>;
type Result = Record<string, unknown> & { status: string; review_id?: string; stage?: number; due_on?: string | null };
let t: Database;

/** Noon in Asia/Kolkata on a calendar day. */
const noon = (day: string) => `${day}T12:00:00+05:30`;

async function insight(slug: string) {
  const story = {
    canonical_url: `https://example.org/insight/${slug}`, title: `Insight ${slug}`, summary: "A test finding.",
    domains: ["cognition", "psychology"],
    source_records: [{ source_name: "Test publisher", source_origin: "https://example.org",
      source_url: `https://example.org/insight/${slug}`, source_title: "Test reference" }],
    ai_profile: {
      kind: "cognition",
      cognition: {
        finding: "People look away while retrieving difficult memories.", domain: "nonverbal",
        practical_takeaway: "Treat brief gaze aversion as thinking.", caveats: "Small sample.",
        study: { design: "experiment", sample_size: 120, peer_reviewed: true, evidence_strength: "moderate", replication: "unknown" },
      },
    },
  };
  const { rows: [{ result }] } = await t.asService(() => t.db.query<{ result: { story_id: string } }>(
    "select public.upsert_ai_story($1, 'test:mcp', $2) as result", [JSON.stringify(story), `learning-${slug}`]));
  return result.story_id;
}

const call = async (user: string, sql: string, args: unknown[]) =>
  (await t.asUser(user, () => t.db.query<{ r: Result }>(sql, args))).rows[0].r;
const save = (user: string, story: string, token: string, now: string, attempt = "Gaze aversion means effort.") =>
  call(user, "select public.save_learning_attempt($1, $2, $3, $4::timestamptz) as r", [story, token, attempt, now]);
const rate = (user: string, review: string, outcome: "recalled" | "again", now: string) =>
  call(user, "select public.rate_learning_attempt($1, $2, $3::timestamptz) as r", [review, outcome, now]);
const overview = (user: string, now: string) =>
  call(user, "select public.get_learning_overview($1::timestamptz) as r", [now]) as Promise<Result & {
    due_count: number; due: { story_id: string }[]; cards: number; learned: number; rated_30d: number; recalled_30d: number;
  }>;
const card = async (user: string, story: string) => (await t.asUser(user, () => t.db.query<{ stage: number; due_on: string | null }>(
  "select stage, due_on::text from public.learning_cards where story_id = $1", [story]))).rows[0];

/** Saves an answer and rates it on the given day. */
async function review(user: string, story: string, day: string, outcome: "recalled" | "again") {
  const saved = await save(user, story, randomUUID(), noon(day));
  assert.equal(saved.status, "saved");
  return rate(user, saved.review_id!, outcome, noon(day));
}

before(async () => { t = await createTestDatabase(); });
after(() => t.db.close());

test("the schedule helper steps through 1, 3, 7 and 21 days and resets on again", () => {
  assert.deepEqual(reviewIntervals, [1, 3, 7, 21]);
  assert.deepEqual(nextReviewStep(null, "recalled"), { stage: 0, days: 1 });
  assert.deepEqual(nextReviewStep(null, "again"), { stage: 0, days: 1 });
  assert.deepEqual(nextReviewStep(0, "recalled"), { stage: 1, days: 3 });
  assert.deepEqual(nextReviewStep(1, "recalled"), { stage: 2, days: 7 });
  assert.deepEqual(nextReviewStep(2, "recalled"), { stage: 3, days: 21 });
  assert.deepEqual(nextReviewStep(3, "recalled"), { stage: learnedStage, days: null });
  assert.deepEqual(nextReviewStep(2, "again"), { stage: 0, days: 1 });
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-02-20", 21), "2027-03-13");
  assert.equal(formatReviewDay("2026-12-11"), "11 Dec 2026");
});

test("the same token saves one attempt and an attempt is rated only once", async () => {
  const story = await insight("idempotent");
  const token = randomUUID();
  const first = await save(t.member, story, token, noon("2026-12-10"));
  assert.equal(first.status, "saved");
  assert.deepEqual(await save(t.member, story, token, noon("2026-12-10"), "A different retry"), { ...first, status: "replayed" });
  const other = await insight("other-token-story");
  await assert.rejects(save(t.member, other, token, noon("2026-12-10")), /another insight/);
  // A second tab with a new token gets the attempt that is already waiting for a rating.
  assert.deepEqual(await save(t.member, story, randomUUID(), noon("2026-12-10")), { ...first, status: "open" });

  const rated = await rate(t.member, first.review_id!, "recalled", noon("2026-12-10"));
  assert.deepEqual(rated, { status: "rated", story_id: story, outcome: "recalled", stage: 0, due_on: "2026-12-11", learned: false });
  const again = await rate(t.member, first.review_id!, "again", noon("2026-12-11"));
  assert.deepEqual(again, { ...rated, status: "already_rated" });
  assert.deepEqual(await card(t.member, story), { stage: 0, due_on: "2026-12-11" });
  // Replaying the original post after the rating still changes nothing.
  assert.equal((await save(t.member, story, token, noon("2026-12-11"))).status, "replayed");

  const { rows } = await t.asUser(t.member, () => t.db.query<{ attempts: number; text: string }>(
    "select count(*)::int as attempts, min(attempt) as text from public.learning_reviews where story_id = $1", [story]));
  assert.deepEqual(rows[0], { attempts: 1, text: "Gaze aversion means effort." });
});

test("recalling moves through 1, 3, 7 and 21 days, then the insight is learned", async () => {
  const story = await insight("progression");
  const days = ["2026-12-10"];
  for (const [index, interval] of reviewIntervals.entries()) {
    const day = days.at(-1)!;
    const result = await review(t.member, story, day, "recalled");
    const expected = nextReviewStep(index === 0 ? null : index - 1, "recalled");
    assert.equal(result.stage, expected.stage);
    assert.equal(result.due_on, addDays(day, interval));
    // Not due yet: the day before, no attempt can be saved.
    const early = await save(t.member, story, randomUUID(), noon(addDays(day, interval - 1)));
    assert.equal(early.status, "not_due");
    days.push(result.due_on!);
  }
  assert.deepEqual(days, ["2026-12-10", "2026-12-11", "2026-12-14", "2026-12-21", "2027-01-11"]);
  const learned = await review(t.member, story, "2027-01-11", "recalled");
  assert.deepEqual(learned, { status: "rated", story_id: story, outcome: "recalled", stage: 4, due_on: null, learned: true });
  assert.equal((await save(t.member, story, randomUUID(), noon("2027-06-01"))).status, "not_due");
  const summary = await overview(t.member, noon("2027-06-01"));
  assert.ok(summary.learned >= 1);
  assert.ok(!summary.due.some(({ story_id }) => story_id === story));
});

test("need to see it again resets to tomorrow", async () => {
  const story = await insight("reset");
  await review(t.member, story, "2026-12-10", "recalled");
  await review(t.member, story, "2026-12-11", "recalled");
  assert.deepEqual(await card(t.member, story), { stage: 1, due_on: "2026-12-14" });
  const reset = await review(t.member, story, "2026-12-15", "again");
  assert.equal(reset.stage, 0);
  assert.equal(reset.due_on, "2026-12-16");
  const { rows } = await t.asUser(t.member, () => t.db.query(
    "select outcome, stage_before, stage_after from public.learning_reviews where story_id = $1 order by attempted_at", [story]));
  assert.deepEqual(rows, [
    { outcome: "recalled", stage_before: null, stage_after: 0 },
    { outcome: "recalled", stage_before: 0, stage_after: 1 },
    { outcome: "again", stage_before: 1, stage_after: 0 },
  ]);
});

test("due dates flip at midnight in India", async () => {
  const story = await insight("midnight");
  await review(t.reader, story, "2026-12-10", "again");
  const beforeMidnight = "2026-12-10T18:29:59Z"; // 23:59:59 IST on 10 Dec
  const afterMidnight = "2026-12-10T18:30:00Z"; // 00:00 IST on 11 Dec
  const early = await overview(t.reader, beforeMidnight);
  assert.equal(early.today, "2026-12-10");
  assert.ok(!early.due.some(({ story_id }) => story_id === story));
  assert.equal((await save(t.reader, story, randomUUID(), beforeMidnight)).status, "not_due");
  const late = await overview(t.reader, afterMidnight);
  assert.equal(late.today, "2026-12-11");
  assert.deepEqual(late.due.find(({ story_id }) => story_id === story),
    { story_id: story, title: "Insight midnight", stage: 0, due_on: "2026-12-11" });
  assert.equal((await save(t.reader, story, randomUUID(), afterMidnight)).status, "saved");

  const { rows: [{ r: cards }] } = await t.asUser(t.reader, () => t.db.query<{ r: { story_id: string; due: boolean; open_review: unknown }[] }>(
    "select public.get_learning_cards($1::uuid[], $2::timestamptz) as r", [[story, randomUUID()], afterMidnight]));
  assert.equal(cards.length, 1);
  assert.equal(cards[0].due, true);
  assert.ok(cards[0].open_review);
});

test("each user's progress is private and the recall metric counts only their own ratings", async () => {
  const story = await insight("private");
  const mine = await save(t.member, story, randomUUID(), noon("2026-12-20"));
  assert.equal(mine.status, "saved");

  // The reader sees none of the member's rows and cannot act on them.
  const visible = await t.asUser(t.reader, () => t.db.query<{ n: number }>(
    "select (select count(*)::int from public.learning_reviews where user_id <> $1) + (select count(*)::int from public.learning_cards where user_id <> $1) as n",
    [t.reader]));
  assert.equal(visible.rows[0].n, 0);
  await assert.rejects(rate(t.reader, mine.review_id!, "recalled", noon("2026-12-20")), /Attempt not found/);
  const tampered = await t.asUser(t.reader, () => t.db.query(
    "update public.learning_reviews set outcome = 'again', stage_after = 0, rated_at = now() where id = $1", [mine.review_id]));
  assert.equal(tampered.affectedRows, 0);
  await assert.rejects(t.asUser(t.reader, () => t.db.query(
    "insert into public.learning_cards (user_id, story_id, stage, due_on, last_reviewed_at) values ($1, $2, 0, '2026-12-21', now())",
    [t.member, story])), /row-level security/);
  // The reader's own attempt on the same insight is separate.
  assert.equal((await save(t.reader, story, randomUUID(), noon("2026-12-20"))).status, "saved");

  // The attempt text is fixed once saved, and a rated attempt cannot be changed directly.
  await assert.rejects(t.asUser(t.member, () => t.db.query(
    "update public.learning_reviews set attempt = 'edited' where id = $1", [mine.review_id])), /permission denied/);
  await rate(t.member, mine.review_id!, "again", noon("2026-12-20"));
  const rerate = await t.asUser(t.member, () => t.db.query(
    "update public.learning_reviews set outcome = 'recalled' where id = $1", [mine.review_id]));
  assert.equal(rerate.affectedRows, 0);

  const member = await overview(t.member, noon("2026-12-20"));
  const reader = await overview(t.reader, noon("2026-12-20"));
  // Counted as the database owner, which sees every user's rows.
  const { rows: [counts] } = await t.db.query<{ member: number; reader: number }>(`
    select count(*) filter (where user_id = $1)::int as member, count(*) filter (where user_id = $2)::int as reader
    from public.learning_reviews where outcome is not null and rated_at >= '2026-11-21T00:00:00+05:30'`, [t.member, t.reader]);
  assert.equal(member.rated_30d, counts.member);
  assert.equal(reader.rated_30d, counts.reader);
  assert.ok(member.recalled_30d < member.rated_30d);
});

test("non-members and signed-out callers are refused", async () => {
  const story = await insight("refused");
  {
    const user = t.nonMember;
    await assert.rejects(save(user, story, randomUUID(), noon("2026-12-10")), /Dashboard membership is required/);
    await assert.rejects(overview(user, noon("2026-12-10")), /Dashboard membership is required/);
    await assert.rejects(call(user, "select public.get_learning_cards($1::uuid[]) as r", [[story]]), /Dashboard membership is required/);
    const rows = await t.asUser(user, () => t.db.query("select * from public.learning_reviews"));
    assert.equal(rows.rows.length, 0);
    await assert.rejects(t.asUser(user, () => t.db.query(
      "insert into public.learning_reviews (user_id, story_id, token, attempt, attempted_at) values ($1, $2, $3, 'x', now())",
      [user, story, randomUUID()])), /row-level security/);
  }
  await t.db.exec("set role anon");
  try {
    await assert.rejects(t.db.query("select public.get_learning_overview()"), /permission denied/);
  } finally {
    await t.db.exec("reset role");
  }
});

test("deleting an insight removes its review history", async () => {
  const story = await insight("deleted");
  await review(t.member, story, "2026-12-10", "recalled");
  await t.asService(async () => {
    const remove = (revision: string | null) => t.db.query<{ r: { status: string; revision?: string } }>(
      "select public.mcp_workspace_delete('story', $1, null, 'test:mcp', $2) as r", [story, revision]);
    const { rows: [{ r: preview }] } = await remove(null);
    assert.equal((await remove(preview.revision!)).rows[0].r.status, "deleted");
  });
  const { rows: [left] } = await t.db.query<{ n: number }>(
    "select (select count(*) from public.learning_cards where story_id = $1) + (select count(*) from public.learning_reviews where story_id = $1) as n",
    [story]);
  assert.equal(Number(left.n), 0);
});

test("a learned insight is not due, and other cards on the page keep their open attempt", async () => {
  const learned = await insight("learned-card");
  const open = await insight("open-card");
  let day = "2026-12-10";
  for (let step = 0; step <= reviewIntervals.length; step++) {
    day = (await review(t.member, learned, day, "recalled")).due_on ?? day;
  }
  assert.deepEqual(await card(t.member, learned), { stage: learnedStage, due_on: null });
  const attempt = await save(t.member, open, randomUUID(), noon(day));

  const { rows: [{ r: cards }] } = await t.asUser(t.member, () => t.db.query<{ r: Record<string, unknown>[] }>(
    "select public.get_learning_cards($1::uuid[], $2::timestamptz) as r", [[learned, open], noon(day)]));
  const byStory = Object.fromEntries(cards.map((item) => [item.story_id, item]));
  // "due" must be a boolean for every card: a null here made the page drop all learning state.
  assert.equal(byStory[learned].due, false);
  assert.equal(byStory[learned].stage, learnedStage);
  assert.equal(byStory[open].due, true);
  assert.deepEqual(byStory[open].open_review, { id: attempt.review_id, attempt: "Gaze aversion means effort." });
});
