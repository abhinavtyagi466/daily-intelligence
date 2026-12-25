import { History, Target } from "lucide-react";
import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CloseFocusButton, FocusForm, RemoveEvidenceButton } from "./focus-forms";
import { indianDate, localTime } from "./research-feed";
import { getResearchFocusIfReady, summarizeFocus, type FocusStance, type ResearchFocus } from "@/lib/focus";

type Role = "reader" | "operator";

const stanceTitles: Record<FocusStance, string> = { supports: "Supports your answer", conflicts: "Conflicts with your answer" };

function counts(focus: ResearchFocus) {
  const { supporting, conflicting } = summarizeFocus(focus);
  return (
    <span className="focus-counts">
      <span className="focus-count focus-supports">{supporting.toLocaleString("en-IN")} supporting</span>
      <span className="focus-count focus-conflicts">{conflicting.toLocaleString("en-IN")} conflicting</span>
    </span>
  );
}

/** The pinned research question on the Command Center. */
export async function FocusPanel({ client, role, data }: {
  client: SupabaseClient; role: Role; data?: ReturnType<typeof getResearchFocusIfReady>;
}) {
  let focus: ResearchFocus | null;
  try {
    focus = await (data ?? getResearchFocusIfReady(client));
  } catch {
    console.error("Could not load the research focus on the Command Center");
    return null;
  }
  if (!focus) {
    return (
      <p className="panel focus-empty">
        <Target size={17} aria-hidden="true" />
        {role === "operator"
          ? <span>No question is pinned this week. <Link href="/?view=focus">Pin one</Link> to rank reading around it.</span>
          : <span>No question is pinned this week. An operator can pin one on the <Link href="/?view=focus">Focus</Link> page.</span>}
      </p>
    );
  }
  return (
    <section className="panel focus-panel" aria-labelledby="focus-title">
      <div className="panel-heading">
        <h2 id="focus-title"><Target size={17} /> This week&apos;s question</h2>
        <Link href="/?view=focus">Open focus</Link>
      </div>
      <div className="focus-body">
        <p className="focus-question">{focus.question}</p>
        <dl className="focus-facts">
          <div><dt>Current answer</dt><dd>{focus.current_answer || "No answer yet."}</dd></div>
          <div><dt>Evidence</dt><dd>{counts(focus)}</dd></div>
          <div><dt>Next test</dt><dd>{focus.next_test || "Not set."}</dd></div>
        </dl>
      </div>
    </section>
  );
}

function EvidenceColumn({ focus, stance, role }: { focus: ResearchFocus; stance: FocusStance; role: Role }) {
  const items = focus.evidence.filter((item) => item.stance === stance);
  return (
    <section className={`panel focus-evidence focus-evidence-${stance}`} aria-labelledby={`focus-${stance}`}>
      <div className="panel-heading">
        <h2 id={`focus-${stance}`}>{stanceTitles[stance]}</h2>
        <span className="muted">{items.length.toLocaleString("en-IN")}</span>
      </div>
      {items.length ? (
        <ul className="list compact-list">
          {items.map((item) => (
            <li key={item.story_id}>
              <Link href={`/stories/${item.story_id}`} prefetch={false}>{item.title}</Link>
              <p>{item.note}</p>
              <span className="muted">
                {indianDate.format(new Date(`${item.date_ist}T00:00:00+05:30`))} · <a href={item.canonical_url} target="_blank" rel="noreferrer">Source</a>
              </span>
              {role === "operator" && <RemoveEvidenceButton questionId={focus.id} storyId={item.story_id} title={item.title} />}
            </li>
          ))}
        </ul>
      ) : <p className="panel-note">No stories linked yet. Ask Claude to look for evidence with link_focus_evidence.</p>}
    </section>
  );
}

/** The Focus page: the question, evidence on both sides, the answer history and, for operators, the editor. */
export async function FocusView({ client, role }: { client: SupabaseClient; role: Role }) {
  const focus = await getResearchFocusIfReady(client);
  if (!focus) {
    return (
      <div className="panel-stack">
        <section className="panel">
          <div className="empty">
            <Target size={24} />
            <h3>No question is pinned</h3>
            <p>Pin one question for the week. The morning run brings evidence for it and the evening run reports what changed.</p>
          </div>
        </section>
        {role === "operator" && (
          <section className="panel" aria-labelledby="focus-new">
            <div className="panel-heading"><h2 id="focus-new">Pin a question</h2></div>
            <FocusForm />
          </section>
        )}
      </div>
    );
  }

  const editable = {
    id: focus.id, question: focus.question, search_terms: focus.search_terms, current_answer: focus.current_answer,
    next_test: focus.next_test, evidence: focus.evidence.map(({ story_id, title }) => ({ story_id, title })),
  };
  return (
    <div className="panel-stack">
      <section className="panel focus-panel" aria-labelledby="focus-title">
        <div className="panel-heading">
          <h2 id="focus-title"><Target size={17} /> This week&apos;s question</h2>
          <span className="muted">Pinned {localTime(focus.created_at)}</span>
        </div>
        <div className="focus-body">
          <p className="focus-question">{focus.question}</p>
          <dl className="focus-facts">
            <div><dt>Current answer</dt><dd>{focus.current_answer || "No answer yet."}</dd></div>
            <div><dt>Evidence</dt><dd>{counts(focus)}</dd></div>
            <div><dt>Next test</dt><dd>{focus.next_test || "Not set."}</dd></div>
            <div>
              <dt>Search terms</dt>
              <dd><Link href={`/?${new URLSearchParams({ view: "stories", q: focus.search_terms.slice(0, 120) })}`}>{focus.search_terms}</Link></dd>
            </div>
          </dl>
        </div>
      </section>
      <div className="focus-columns">
        <EvidenceColumn focus={focus} stance="supports" role={role} />
        <EvidenceColumn focus={focus} stance="conflicts" role={role} />
      </div>
      <section className="panel" aria-labelledby="focus-history">
        <div className="panel-heading"><h2 id="focus-history"><History size={17} /> Answer history</h2></div>
        {focus.revisions.length ? (
          <ol className="list focus-history">
            {focus.revisions.map((revision) => (
              <li key={revision.id}>
                <span className="muted">{localTime(revision.changed_at)}</span>
                <p><span className="muted">From:</span> {revision.previous_answer || "No answer"}</p>
                <p><span className="muted">To:</span> {revision.new_answer || "No answer"}</p>
                <p><span className="muted">Why:</span> {revision.reason}</p>
                {revision.story_id && (
                  <p><span className="muted">Changed by:</span> <Link href={`/stories/${revision.story_id}`} prefetch={false}>{revision.story_title ?? "Saved story"}</Link></p>
                )}
              </li>
            ))}
          </ol>
        ) : <p className="panel-note">The answer has not changed since the question was pinned.</p>}
      </section>
      {role === "operator" && (
        <>
          <section className="panel" aria-labelledby="focus-edit">
            <div className="panel-heading">
              <h2 id="focus-edit">Edit the question</h2>
              <CloseFocusButton questionId={focus.id} />
            </div>
            <FocusForm focus={editable} />
          </section>
          <details className="panel focus-replace">
            <summary>Pin a different question</summary>
            <p className="panel-note">This closes the current question. Its evidence and history stay saved.</p>
            <FocusForm key={focus.id} />
          </details>
        </>
      )}
    </div>
  );
}
