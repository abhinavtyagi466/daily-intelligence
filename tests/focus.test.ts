import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { linkEvidenceInput, researchFocus, saveFocusInput } from "../src/lib/focus";
import { getReadingPriorities, questionPriority } from "../src/lib/reading-priorities";
import type { Story } from "../src/lib/story-schema";
import { createTestDatabase } from "./helpers/db";

let env: Awaited<ReturnType<typeof createTestDatabase>>;
const storyIds: string[] = [];

type Row = Record<string, unknown>;

async function call<T = Row>(sql: string, params: unknown[] = []) {
  const { rows } = await env.db.query<{ result: T }>(`select ${sql} as result`, params);
  return rows[0].result;
}
const save = (input: { new?: boolean; question?: string; terms?: string; answer?: string; next?: string; reason?: string; story?: string }) =>
  call<Row>("public.save_research_focus($1, $2, $3, $4, $5, $6, $7, $8)", [
    input.new ?? false, input.question ?? null, input.terms ?? null, input.answer ?? null, input.next ?? null,
    input.reason ?? null, input.story ?? null, "test:focus",
  ]);
const link = (story: string, stance: string, note: string) =>
  call<Row>("public.link_focus_evidence($1, $2, $3, $4)", [story, stance, note, "test:focus"]);
const readFocus = () => call<Row | null>("public.get_research_focus()");

before(async () => {
  env = await createTestDatabase();
  await env.asService(async () => {
    for (const [index, title] of ["Robots learn from video", "World models stall on long tasks", "Unrelated funding news"].entries()) {
      const url = `https://example.org/focus-${index}`;
      const { story_id } = await call<{ story_id: string }>("public.upsert_intelligence_story($1::jsonb, $2, $3)", [JSON.stringify({
        canonical_url: url, title, summary: `${title} summary.`, domains: ["ai-ml"],
        source_records: [{ source_name: "Example", source_origin: "https://example.org", source_url: url, source_title: title }],
      }), "test:focus", `focus-${index}`]);
      storyIds.push(story_id);
    }
  });
});

after(() => env.db.close());

test("one active question; pinning a new one closes the old", async () => {
  await env.asService(async () => {
    assert.equal(await readFocus(), null);
    await assert.rejects(save({ answer: "Yes" }), /needs the question and its search terms/);
    const first = await save({ question: "Will world models beat video pretraining?", terms: "\"world model\" OR video", answer: "Not yet" });
    assert.equal(first.created, true);
    assert.equal(first.closed_question_id, null);

    await assert.rejects(env.db.query(
      "insert into public.research_questions (question, search_terms) values ('Second', 'terms')",
    ), /research_questions_one_active/);

    const second = await save({ new: true, question: "Do robot startups need custom chips?", terms: "robot chips" });
    assert.equal(second.created, true);
    assert.equal(second.closed_question_id, first.question_id);
    const { rows } = await env.db.query<{ id: string; status: string; closed: boolean }>(
      "select id, status, closed_at is not null as closed from public.research_questions order by created_at, id",
    );
    assert.deepEqual(rows.map(({ id, status, closed }) => [id, status, closed]), [
      [first.question_id, "closed", true], [second.question_id, "active", false],
    ]);
    assert.equal((await readFocus())?.id, second.question_id);
    const audits = await env.db.query<{ action: string }>(
      "select action from public.audit_logs where action like 'research_focus.%' order by created_at, action",
    );
    assert.deepEqual(audits.rows.map(({ action }) => action).sort(),
      ["research_focus.closed", "research_focus.created", "research_focus.created"]);
  });
});

test("changing the answer needs a reason and writes a revision", async () => {
  await env.asService(async () => {
    await save({ new: true, question: "Will world models beat video pretraining?", terms: "\"world model\" OR video", answer: "Not yet" });
    await assert.rejects(save({ answer: "Probably" }), /Give a reason when you change the answer/);
    await assert.rejects(save({ answer: "Probably", reason: "   " }), /Give a reason/);
    await assert.rejects(save({ answer: "Probably", reason: "New result", story: randomUUID() }), /saved story/);

    const unchanged = await save({ answer: "Not yet", next: "Find a long-horizon benchmark" });
    assert.deepEqual([unchanged.changed, unchanged.answer_changed], [true, false]);
    assert.deepEqual([(await save({ answer: "Not yet" })).changed], [false]);

    const changed = await save({ answer: "Probably, for short tasks", reason: "Video-trained robot beat the baseline", story: storyIds[0] });
    assert.deepEqual([changed.created, changed.changed, changed.answer_changed], [false, true, true]);
    const focus = researchFocus.parse(await readFocus());
    assert.equal(focus.current_answer, "Probably, for short tasks");
    assert.equal(focus.next_test, "Find a long-horizon benchmark");
    assert.equal(focus.search_terms, "\"world model\" OR video");
    assert.deepEqual(focus.revisions.map(({ previous_answer, new_answer, reason, story_id, story_title }) =>
      ({ previous_answer, new_answer, reason, story_id, story_title })), [{
      previous_answer: "Not yet", new_answer: "Probably, for short tasks", reason: "Video-trained robot beat the baseline",
      story_id: storyIds[0], story_title: "Robots learn from video",
    }]);

    await assert.rejects(env.db.query("update public.question_revisions set reason = 'edited'"), /permission denied/);
    await assert.rejects(env.db.query("delete from public.question_revisions"), /permission denied/);
  });
});

test("re-linking a story updates its stance and note", async () => {
  await env.asService(async () => {
    const first = await link(storyIds[1], "supports", "Long tasks still fail");
    assert.equal(first.changed, true);
    assert.equal((await link(storyIds[1], "supports", "Long tasks still fail")).changed, false);
    const relinked = await link(storyIds[1], "conflicts", "Long tasks still fail, so the answer overreaches");
    assert.deepEqual([relinked.stance, relinked.changed], ["conflicts", true]);
    await link(storyIds[0], "supports", "Beat the baseline on short tasks");
    await assert.rejects(link(storyIds[2], "neutral", "Unclear"), /supports or conflicts/);
    await assert.rejects(link(randomUUID(), "supports", "Missing"), /saved story/);

    const focus = researchFocus.parse(await readFocus());
    assert.deepEqual(focus.evidence.map(({ story_id, stance, note, title }) => [story_id, stance, note, title]).sort(), [
      [storyIds[0], "supports", "Beat the baseline on short tasks", "Robots learn from video"],
      [storyIds[1], "conflicts", "Long tasks still fail, so the answer overreaches", "World models stall on long tasks"],
    ].sort());

    const removed = await call<Row>("public.remove_focus_evidence($1, $2, $3)", [focus.id, storyIds[0], "test:focus"]);
    assert.equal(removed.removed, true);
    assert.equal((await call<Row>("public.remove_focus_evidence($1, $2, $3)", [focus.id, storyIds[0], "test:focus"])).removed, false);
    await link(storyIds[0], "supports", "Beat the baseline on short tasks");
  });
});

test("members read the focus; non-members cannot; only the service role writes", async () => {
  for (const user of [env.member, env.reader]) {
    const focus = await env.asUser(user, readFocus);
    assert.equal(researchFocus.parse(focus).evidence.length, 2, "members see the evidence");
  }
  await env.asUser(env.nonMember, async () => {
    assert.equal(await readFocus(), null);
    for (const table of ["research_questions", "question_evidence", "question_revisions"]) {
      assert.equal((await env.db.query(`select 1 from public.${table}`)).rows.length, 0, table);
    }
  });
  await env.asUser(env.member, async () => {
    await assert.rejects(save({ answer: "Changed by a user", reason: "Direct call" }), /permission denied/);
    await assert.rejects(link(storyIds[2], "supports", "Direct call"), /permission denied/);
    await assert.rejects(env.db.query("insert into public.research_questions (question, search_terms) values ('x', 'y')"), /permission denied/);
    await assert.rejects(env.db.query("update public.question_evidence set note = 'x'"), /permission denied/);
    await assert.rejects(env.db.query("select public.close_research_question(id, 'x') from public.research_questions"), /permission denied/);
  });
  await env.db.exec("set role anon");
  try {
    await assert.rejects(readFocus(), /permission denied/);
  } finally {
    await env.db.exec("reset role");
  }

  await env.asService(async () => {
    const { id } = researchFocus.parse(await readFocus());
    assert.equal((await call<Row>("public.close_research_question($1, $2)", [id, "test:focus"])).closed, true);
    assert.equal((await call<Row>("public.close_research_question($1, $2)", [id, "test:focus"])).closed, false);
    assert.equal(await readFocus(), null);
    await assert.rejects(link(storyIds[0], "supports", "No question"), /Pin a research question/);
  });
});

test("deleting a story drops its evidence link but keeps the revision", async () => {
  await env.asService(async () => {
    await save({ new: true, question: "Q", terms: "robots", answer: "A" });
    await link(storyIds[2], "conflicts", "Counterexample");
    await save({ answer: "B", reason: "Counterexample", story: storyIds[2] });
    await env.db.exec("reset role");
    for (const table of ["story_domains", "story_sources"]) {
      await env.db.query(`delete from public.${table} where story_id = $1`, [storyIds[2]]);
    }
    await env.db.query("delete from public.stories where id = $1", [storyIds[2]]);
    await env.db.exec("set role service_role");
    const focus = researchFocus.parse(await readFocus());
    assert.equal(focus.evidence.length, 0);
    assert.deepEqual(focus.revisions.map(({ story_id, new_answer }) => [story_id, new_answer]), [[null, "B"]]);
  });
});

const time = "2026-12-01T00:00:00+00:00";
function story(title: string, sources: string[] = []): Story {
  const id = randomUUID();
  return {
    id, canonical_url: `https://example.org/${id}`, title, summary: "", original_published_at: null,
    first_seen_at: time, last_updated_at: time, status: "source_reported",
    domain: { code: "ai-ml", name: "AI" }, story_domains: [], research_papers: null, ai_profile: null,
    story_sources: sources.map((source_url) => ({
      id: randomUUID(), source_url, source_title: title, published_at: null, retrieved_at: time,
      source_role: "submitted_reference" as const, verification_status: "source_reported" as const, source: { name: "Example" },
    })),
  };
}

test("reading priorities put question matches first only when a question is pinned", () => {
  const government = story("Policy notice", ["https://data.gov.in/notice"]);
  const plain = story("Plain claim");
  const crossed = story("Cross-sourced", ["https://a.example/1", "https://b.example/2"]);
  const recent = [plain, government, crossed];

  const without = getReadingPriorities(recent);
  assert.deepEqual(without.map(({ title, label }) => [title, label]), [
    ["Policy notice", "Read first"], ["Cross-sourced", "Cross-check"], ["Plain claim", "Find corroboration"],
  ]);
  assert.deepEqual(getReadingPriorities(recent, null), without);
  assert.deepEqual(getReadingPriorities(recent, { search_terms: "robots", matches: [], linked: [] }), without);

  const old = story("Older robot study");
  const linked = story("Already weighed");
  const matches = [linked, old, story("Robot two"), story("Robot three"), story("Robot four"), plain];
  const ranked = getReadingPriorities(recent, { search_terms: "robots", matches, linked: [linked.id] });
  assert.equal(ranked.length, 5);
  assert.deepEqual(ranked.slice(0, 3).map(({ title, label, priority }) => [title, label, priority]), [
    ["Older robot study", "For your question", questionPriority],
    ["Robot two", "For your question", questionPriority],
    ["Robot three", "For your question", questionPriority],
  ]);
  assert.match(ranked[0].reason, /Matches "robots"/);
  assert.deepEqual(ranked.slice(3).map(({ title }) => title), ["Policy notice", "Cross-sourced"]);
  assert.ok(!ranked.some(({ story_id }) => story_id === linked.id), "linked evidence is not suggested again");

  const overlap = getReadingPriorities(recent, { search_terms: "claim", matches: [plain], linked: [] });
  assert.deepEqual(overlap.map(({ title, label }) => [title, label]), [
    ["Plain claim", "For your question"], ["Policy notice", "Read first"], ["Cross-sourced", "Cross-check"],
  ]);
});

test("focus input schemas", () => {
  assert.deepEqual(saveFocusInput.parse({ current_answer: "  Yes  " }), { new_question: false, current_answer: "Yes" });
  assert.equal(saveFocusInput.safeParse({ new_question: true, question: "Q" }).success, false);
  assert.equal(saveFocusInput.safeParse({ new_question: true, question: "Q", search_terms: "q" }).success, true);
  assert.equal(saveFocusInput.safeParse({ story_id: randomUUID() }).success, false, "a story needs a reason");
  assert.equal(saveFocusInput.safeParse({ story_id: randomUUID(), reason: "It showed X", current_answer: "B" }).success, true);
  assert.equal(saveFocusInput.safeParse({ question: "" }).success, false);
  assert.equal(saveFocusInput.safeParse({ question: "x".repeat(301) }).success, false);
  assert.equal(saveFocusInput.safeParse({ reason: " " }).success, false);
  assert.equal(saveFocusInput.safeParse({ extra: true }).success, false);

  const id = randomUUID();
  assert.deepEqual(linkEvidenceInput.parse({ story_id: id, stance: "conflicts", note: " Shows the opposite " }),
    { story_id: id, stance: "conflicts", note: "Shows the opposite" });
  assert.equal(linkEvidenceInput.safeParse({ story_id: id, stance: "neutral", note: "x" }).success, false);
  assert.equal(linkEvidenceInput.safeParse({ story_id: id, stance: "supports", note: "" }).success, false);
  assert.equal(linkEvidenceInput.safeParse({ story_id: "not-a-uuid", stance: "supports", note: "x" }).success, false);
});

test("an edit names its question, so a stale form cannot revive or overwrite another one", async () => {
  const edit = (questionId: string, input: { answer?: string; next?: string; reason?: string }) =>
    call<Row>("public.save_research_focus($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
      false, null, null, input.answer ?? null, input.next ?? null, input.reason ?? null, null, "test:focus", questionId,
    ]);
  await env.asService(async () => {
    const first = await save({ new: true, question: "Does gaze predict recall?", terms: "gaze", answer: "Line one\nline two" });
    const firstId = String(first.question_id);

    // A browser sends the same answer with CRLF line breaks: that is not an answer change.
    const sameAnswer = await edit(firstId, { answer: "Line one\r\nline two", next: "Run a pilot" });
    assert.deepEqual([sameAnswer.changed, sameAnswer.answer_changed], [true, false]);

    // Another client pins a different question; the stale form is refused and nothing changes.
    const second = await save({ new: true, question: "Does prosody carry emotion?", terms: "prosody" });
    await assert.rejects(edit(firstId, { next: "Overwrite" }), /pinned question has changed/);
    const active = researchFocus.parse(await readFocus());
    assert.deepEqual([active.id, active.question, active.next_test], [second.question_id, "Does prosody carry emotion?", ""]);

    // With nothing pinned, the stale form must not create a question either.
    await call("public.close_research_question($1, $2)", [second.question_id, "test:focus"]);
    await assert.rejects(edit(String(second.question_id), { next: "Revive" }), /pinned question has changed/);
    assert.equal(await readFocus(), null);
  });
});
