import "server-only";

import { setTimeout as delay } from "node:timers/promises";

/** A feed problem whose message is safe to store and show: it never contains a URL, key or response body. */
export class FeedError extends Error {}

const attempts = 4;
const requestTimeout = 8_000;
const longestWait = 10_000;

/**
 * GET with retries for network errors, 429 and 5xx. Waits 1, 2 then 4 seconds plus jitter, or what
 * Retry-After asks for, and never starts a wait or request that would pass `deadline` (epoch ms).
 */
export async function fetchWithRetry(
  url: URL, label: string,
  { accept = "application/json", deadline = Infinity, baseDelay = 1_000 }: { accept?: string; deadline?: number; baseDelay?: number } = {},
) {
  let problem = "did not respond";
  for (let attempt = 0; attempt < attempts; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const response = await fetch(url, {
      cache: "no-store", redirect: "error", headers: { Accept: accept },
      signal: AbortSignal.timeout(Math.ceil(Math.min(requestTimeout, remaining))),
    }).catch(() => null);
    if (response?.ok) return response;
    if (response && response.status !== 429 && response.status < 500) throw new FeedError(`${label} returned HTTP ${response.status}`);
    problem = response ? `returned HTTP ${response.status}` : "did not respond";
    const asked = Number(response?.headers.get("Retry-After") ?? NaN) * 1_000;
    await response?.body?.cancel();
    const wait = Number.isFinite(asked) && asked > 0 ? asked : baseDelay * 2 ** attempt * (1 + Math.random() * 0.25);
    if (wait > longestWait) throw new FeedError(`${label} asked to retry later`);
    if (attempt === attempts - 1 || Date.now() + wait >= deadline) break;
    await delay(wait);
  }
  throw new FeedError(`${label} ${problem} after several attempts`);
}
