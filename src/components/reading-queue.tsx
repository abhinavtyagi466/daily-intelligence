import Link from "next/link";
import { questionPriority, type ReadingPriority } from "@/lib/reading-priorities";

function priorityClass(priority: number) {
  if (priority === questionPriority) return "queue-priority queue-focus";
  return priority === 0 ? "queue-priority queue-first" : "queue-priority";
}

export function ReadingQueue({ priorities, question }: { priorities: ReadingPriority[]; question: string | null }) {
  return (
    <section className="panel" aria-labelledby="reading-title">
      <div className="panel-heading"><h2 id="reading-title">Reading priorities</h2></div>
      <p className="queue-intro muted">
        {question ? "Stories on your question first, then suggestions from source links on recent stories."
          : "Suggestions from source links on recent stories."}
      </p>
      {priorities.length ? (
        <ul className="reading-list">{priorities.map(({ story_id, title, label, reason, priority }) => (
          <li key={story_id}>
            <span className={priorityClass(priority)}>{label}</span>
            <Link href={`/stories/${story_id}`} prefetch={false}>{title}</Link>
            <p>{reason}</p>
          </li>
        ))}</ul>
      ) : <p className="panel-note">Suggestions appear when you save sourced developments.</p>}
    </section>
  );
}
