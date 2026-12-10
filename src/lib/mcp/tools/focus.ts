import "server-only";

import { z } from "zod";
import {
  evidenceLinked, FocusError, FocusMigrationRequired, focusSaved, getResearchFocus, linkEvidenceInput, linkFocusEvidence,
  researchFocus, saveFocusInput, saveResearchFocus, summarizeFocus,
} from "../../focus";
import { workspaceDay } from "../../workspace-date";
import type { ToolKit, ToolModule } from "../tool-kit";

const focusResult = z.object({
  date_ist: z.iso.date(),
  focus: researchFocus.extend({ supporting: z.number().int(), conflicting: z.number().int() }).nullable(),
  message: z.string(),
});

const emptyMessage = "No research question is pinned. Ask the owner which question to pin this week, then call save_research_focus with new_question=true. Do not invent one.";

/** Turns an expected refusal (missing reason, unknown story, no pinned question) into a tool error the model can act on. */
async function refusals(kit: ToolKit, run: () => Promise<Record<string, unknown>>) {
  try {
    return kit.result(await run());
  } catch (error) {
    if (error instanceof FocusError) return kit.failure(error.message);
    if (error instanceof FocusMigrationRequired) return kit.failure("Apply the research focus migration to enable this tool.");
    throw error;
  }
}

/** Pinned research question and its supporting or conflicting evidence. */
export const focusTools: ToolModule = {
  writeTools: ["save_research_focus", "link_focus_evidence"],
  register(kit) {
    kit.server.registerTool("get_research_focus", {
      title: "Read the owner's pinned research question",
      description: "Call this first in every research run. Returns the one question the owner is working on this week, the search terms for it, "
        + "their current answer, the next test, saved stories linked as supporting or conflicting evidence (with notes and links), and the history of answer changes. "
        + "Then use search_intelligence with the search terms to look for evidence on BOTH sides, not only stories that agree. "
        + "Compare added_at and changed_at with date_ist (Asia/Kolkata) to report what is new today. If nothing changed, say so plainly.",
      inputSchema: z.strictObject({}),
      outputSchema: focusResult,
      annotations: kit.readAnnotations,
      _meta: kit.readSecurity,
    }, () => kit.authorized(kit.readScope, (client, actor) => refusals(kit, async () => {
      const focus = await getResearchFocus(client);
      await kit.auditRead(client, actor, "research_focus.read", "research_question", focus?.id);
      const date_ist = workspaceDay();
      if (!focus) return { date_ist, focus: null, message: emptyMessage };
      const { supporting, conflicting } = summarizeFocus(focus);
      return {
        date_ist, focus: { ...focus, supporting, conflicting },
        message: `${supporting} supporting and ${conflicting} conflicting stories are linked.`,
      };
    })));

    kit.server.registerTool("save_research_focus", {
      title: "Pin or update the owner's research question",
      description: "Updates the active question's wording, search terms, current answer or next test; omitted fields stay as they are. "
        + "The answer belongs to the owner: never change current_answer unless a saved story gives a concrete reason, and then pass that reason "
        + "and the story_id. Without a reason an answer change is refused, and every change is kept in the history. "
        + "If the evidence does not change the answer, leave it alone and say so. Pass question_id from get_research_focus when editing, so the edit is refused if the owner pinned a different question meanwhile. "
        + "Set new_question=true only when the owner asks to pin a different question; it closes the current one.",
      inputSchema: saveFocusInput,
      outputSchema: focusSaved,
      // new_question=true closes the pinned question and repeats differently, so claim neither safe nor idempotent.
      annotations: { ...kit.writeAnnotations, destructiveHint: true, idempotentHint: false },
      _meta: kit.writeSecurity,
    }, (input) => kit.authorized(kit.writeScope, (client, actor) => refusals(kit, () => saveResearchFocus(client, input, actor))));

    kit.server.registerTool("link_focus_evidence", {
      title: "Link a saved story as evidence for the pinned question",
      description: "Attach a saved story (by story_id from search_intelligence or get_story) to the pinned question as evidence that supports or conflicts with "
        + "the owner's current answer, with a one-line note on what it shows. Link conflicting evidence as readily as supporting evidence. "
        + "Linking the same story again updates its stance and note. This does not change the answer; use save_research_focus with a reason for that.",
      inputSchema: linkEvidenceInput,
      outputSchema: evidenceLinked,
      annotations: { ...kit.writeAnnotations, destructiveHint: false, idempotentHint: true },
      _meta: kit.writeSecurity,
    }, (input) => kit.authorized(kit.writeScope, (client, actor) => refusals(kit, () => linkFocusEvidence(client, input, actor))));
  },
};
