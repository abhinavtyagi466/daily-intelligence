"use client";

import { startTransition, useActionState, useEffect, useId, useRef, type FormEvent } from "react";
import { LoaderCircle } from "lucide-react";
import type { ActionState } from "@/app/actions";
import { closeFocus, removeEvidence, saveFocus } from "@/app/focus-actions";
import { Button } from "./ui/button";

const blank: ActionState = { message: "" };

type Action = (payload: FormData) => void;

/** Submits without React's automatic form reset, so a refused save keeps what the operator typed. */
function submitWith(action: Action) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };
}

function Message({ state }: { state: ActionState }) {
  return <span className={state.ok ? "run-message positive" : "run-message"} aria-live="polite">{state.message}</span>;
}

export type EditableFocus = {
  id: string; question: string; search_terms: string; current_answer: string; next_test: string;
  evidence: { story_id: string; title: string }[];
};

/** Pins a new question, or edits the active one when `focus` is given. */
export function FocusForm({ focus }: { focus?: EditableFocus }) {
  const [state, action, pending] = useActionState(saveFocus, blank);
  const id = useId();
  const field = (name: string) => `${id}-${name}`;
  const form = useRef<HTMLFormElement>(null);
  const editing = Boolean(focus);
  // After a save, clear the one-off fields; the rest already show what was saved.
  useEffect(() => {
    if (!state.ok || !editing) return;
    for (const name of ["reason", "story_id"]) {
      const element = form.current?.elements.namedItem(name);
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) element.value = "";
    }
  }, [state, editing]);
  return (
    <form ref={form} className="focus-form" onSubmit={submitWith(action)}>
      {focus ? <input type="hidden" name="question_id" value={focus.id} /> : <input type="hidden" name="new_question" value="1" />}
      <label htmlFor={field("question")}>Question</label>
      <textarea id={field("question")} name="question" rows={2} maxLength={300} required defaultValue={focus?.question}
        placeholder="What are you trying to find out this week?" />
      <label htmlFor={field("terms")}>Search terms</label>
      <input id={field("terms")} name="search_terms" maxLength={200} required defaultValue={focus?.search_terms}
        placeholder={'For example: "world model" OR robotics'} aria-describedby={field("terms-hint")} />
      <p id={field("terms-hint")} className="focus-hint">Used to find saved stories on this question. Use OR between alternatives and quotes for phrases.</p>
      <label htmlFor={field("answer")}>Current answer</label>
      <textarea id={field("answer")} name="current_answer" rows={3} maxLength={2000} defaultValue={focus?.current_answer}
        placeholder="Your best answer so far. Leave blank if you have none yet." />
      {focus && <>
        <label htmlFor={field("reason")}>Reason for changing the answer</label>
        <textarea id={field("reason")} name="reason" rows={2} maxLength={500} aria-describedby={field("reason-hint")} />
        <p id={field("reason-hint")} className="focus-hint">Required only when you change the answer. It is saved in the history.</p>
        {focus.evidence.length > 0 && <>
          <label htmlFor={field("story")}>Story that changed your mind</label>
          <select id={field("story")} name="story_id" className="filter-select" defaultValue="">
            <option value="">None</option>
            {focus.evidence.map(({ story_id, title }) => <option key={story_id} value={story_id}>{title}</option>)}
          </select>
        </>}
      </>}
      <label htmlFor={field("test")}>Next test</label>
      <input id={field("test")} name="next_test" maxLength={500} defaultValue={focus?.next_test}
        placeholder="What would change your answer?" />
      <div className="focus-form-actions">
        <Button type="submit" disabled={pending}>
          {pending && <LoaderCircle size={15} className="spin" />}
          {focus ? "Save changes" : "Pin question"}
        </Button>
        <Message state={state} />
      </div>
    </form>
  );
}

export function CloseFocusButton({ questionId }: { questionId: string }) {
  const [state, action, pending] = useActionState(closeFocus, blank);
  return (
    <form className="focus-inline-form" onSubmit={(event) => {
      if (!window.confirm("Close this question? Its evidence and history stay saved.")) event.preventDefault();
      else submitWith(action)(event);
    }}>
      <input type="hidden" name="question_id" value={questionId} />
      <Button variant="outline" type="submit" disabled={pending}>Close question</Button>
      <Message state={state} />
    </form>
  );
}

export function RemoveEvidenceButton({ questionId, storyId, title }: { questionId: string; storyId: string; title: string }) {
  const [state, action, pending] = useActionState(removeEvidence, blank);
  return (
    <form className="focus-inline-form" onSubmit={submitWith(action)}>
      <input type="hidden" name="question_id" value={questionId} />
      <input type="hidden" name="story_id" value={storyId} />
      <Button variant="ghost" type="submit" disabled={pending} aria-label={`Remove link to ${title}`}>Remove</Button>
      {state.message && !state.ok && <Message state={state} />}
    </form>
  );
}
