import { createHash, timingSafeEqual } from "node:crypto";
import { feeds, ingestFeed, type Feed } from "@/lib/ingestion/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const digest = (value: string) => createHash("sha256").update(value).digest();
const answer = (body: Record<string, unknown>, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * One feed's daily run, called by the schedule in vercel.json. Each feed has its own URL, so each gets its
 * own time limit and cannot hold up another. Vercel sends `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(request: Request, { params }: { params: Promise<{ feed: string }> }) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return answer({ error: "Scheduled ingestion is not configured" }, 503);
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return answer({ error: "Unauthorized" }, 401);
  }
  const { feed } = await params;
  if (!Object.hasOwn(feeds, feed)) return answer({ error: "Unknown feed" }, 404);
  const run = await ingestFeed(feed as Feed, "cron:daily");
  // A failing status makes the run show as an error in the platform's logs.
  return answer({ run }, run.status === "failed" || run.status === "unavailable" ? 500 : 200);
}
