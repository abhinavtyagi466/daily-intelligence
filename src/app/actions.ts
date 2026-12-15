"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ingestAllFeeds } from "@/lib/ingestion/run";
import { publicSupabaseConfig } from "@/lib/supabase/config";
import { createSessionClient, getDashboardAccess } from "@/lib/supabase/session";

export type ActionState = { message: string; ok?: boolean };

const credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(1024) });

export async function signIn(_state: ActionState, input: FormData): Promise<ActionState> {
  if (!publicSupabaseConfig()) return { message: "Supabase authentication is not configured." };
  const parsed = credentials.safeParse({ email: input.get("email"), password: input.get("password") });
  if (!parsed.success) return { message: "Enter a valid email and password." };
  const client = await createSessionClient();
  const { error } = await client.auth.signInWithPassword(parsed.data);
  if (error) return { message: "Sign-in failed. Check your credentials and try again." };
  revalidatePath("/", "layout");
  redirect("/");
}

export async function signOut() {
  if (publicSupabaseConfig()) {
    const client = await createSessionClient();
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) throw new Error("Unable to sign out");
  }
  revalidatePath("/", "layout");
  redirect("/login");
}

export async function runResearch(): Promise<ActionState> {
  const access = await getDashboardAccess();
  if (access?.role !== "operator") return { message: "Operator access is required." };
  try {
    const runs = await ingestAllFeeds(`dashboard:${access.userId}`);
    revalidatePath("/");
    const created = runs.reduce((sum, run) => sum + ("created" in run ? run.created : 0), 0);
    const problems = runs.filter(({ status }) => status !== "completed").map(({ source, status }) =>
      `${source} ${status === "busy" ? "is already running" : status === "unavailable" ? "could not start" : status === "failed" ? "failed" : "completed with errors"}`);
    const filtered = runs.reduce((sum, run) => sum + ("filtered" in run ? run.filtered : 0), 0);
    const more = runs.some((run) => "more" in run && run.more) ? " More matches are waiting; the next run continues from here." : "";
    const added = `${created ? `Added ${created.toLocaleString("en-IN")} new papers.` : "No new papers."}${
      filtered ? ` Left out ${filtered.toLocaleString("en-IN")} supplements, notices and other non-research items.` : ""}${more}`;
    if (problems.length === runs.length && !created) return { message: `${problems.join("; ")}. See System Health for details.` };
    return problems.length
      ? { message: `${added} ${problems.join("; ")}.` }
      : { ok: true, message: `Research run completed. ${added}` };
  } catch {
    revalidatePath("/");
    return { message: "The run could not be completed. Check System Health and try again." };
  }
}
