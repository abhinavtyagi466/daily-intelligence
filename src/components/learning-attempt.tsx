"use client";

import { useActionState, useId, useRef, type ReactNode } from "react";
import { Check, LoaderCircle, RotateCcw } from "lucide-react";
import { type LearningActionState, submitLearningAttempt, submitLearningRating } from "@/app/learning-actions";
import { Button } from "./ui/button";

const blank: LearningActionState = { message: "" };

/** Step one: the user writes their own conclusion before the takeaway is sent to the browser. */
export function LearningAttemptForm({ storyId, due }: { storyId: string; due: boolean }) {
  const [state, dispatch, pending] = useActionState(submitLearningAttempt, blank);
  // One token per attempt, made in the browser: a double click or replayed post saves it once.
  const token = useRef<string | null>(null);
  const id = useId();
  return (
    <form className="learning-form" action={(form) => {
      token.current ??= crypto.randomUUID();
      form.set("token", token.current);
      dispatch(form);
    }}>
      <input type="hidden" name="story_id" value={storyId} />
      <label htmlFor={id}>{due ? "Due for review. " : ""}What would you conclude, and how would you use it?</label>
      <textarea id={id} name="attempt" rows={3} maxLength={2000} required disabled={pending}
        placeholder="Write your answer, then compare it with the takeaway." />
      <div className="learning-actions">
        <Button type="submit" variant="outline" disabled={pending}>
          {pending && <LoaderCircle size={15} className="spin" />}
          {pending ? "Saving…" : "Save answer and show takeaway"}
        </Button>
        <span className={state.ok ? "run-message positive" : "run-message"} aria-live="polite">{state.message}</span>
      </div>
    </form>
  );
}

/** Step two: the takeaway sits beside the saved answer and the user rates their recall once. */
export function LearningRatingForm({ reviewId, attempt, hint, children }: {
  reviewId: string; attempt: string; hint: string; children: ReactNode;
}) {
  const [state, dispatch, pending] = useActionState(submitLearningRating, blank);
  return (
    <div className="learning-compare">
      <div className="learning-answer">
        <h5>Your answer</h5>
        <p>{attempt}</p>
      </div>
      <div className="learning-takeaway">
        <h5>Takeaway</h5>
        {children}
      </div>
      <form className="learning-actions" action={dispatch}>
        <input type="hidden" name="review_id" value={reviewId} />
        <Button type="submit" name="outcome" value="recalled" disabled={pending}>
          <Check size={15} aria-hidden="true" /> Recalled it
        </Button>
        <Button type="submit" name="outcome" value="again" variant="outline" disabled={pending}>
          <RotateCcw size={15} aria-hidden="true" /> Need to see it again
        </Button>
        <span className="muted learning-hint">{hint}</span>
        <span className={state.ok ? "run-message positive" : "run-message"} aria-live="polite">{state.message}</span>
      </form>
    </div>
  );
}
