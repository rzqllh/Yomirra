import { lookupCachedRating } from "./rating-batch.repository";

const CONCURRENCY = 4;
const LOOKUP_BUDGET_MS = 4_000;

export async function getRatingBatch(titles: readonly string[]) {
  const results: Record<string, number | undefined> = Object.create(null);
  const signal = AbortSignal.timeout(LOOKUP_BUDGET_MS);
  const budgetExhausted = new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const uniqueTitles = Array.from(new Set(titles)).filter(Boolean);

  for (let i = 0; i < uniqueTitles.length && !signal.aborted; i += CONCURRENCY) {
    const batch = Promise.all(uniqueTitles.slice(i, i + CONCURRENCY).map(async (title) => {
      const normalizedTitle = title
        .replace(/chapter\s*\d+/i, "")
        .replace(/\[.*?\]/g, "")
        .replace(/\(.*?\)/g, "")
        .trim();

      if (!normalizedTitle) {
        results[title] = undefined;
        return;
      }

      try {
        const cachedData = await lookupCachedRating(normalizedTitle, signal);

        if (!signal.aborted) results[title] = cachedData?.score;
      } catch {
        // Admission or lookup failure leaves this title out of the partial response.
      }
    }));
    await Promise.race([batch, budgetExhausted]);
  }

  return results;
}
