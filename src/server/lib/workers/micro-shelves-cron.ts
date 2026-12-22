import { getGeminiGateway, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildMicroShelvesPrompt } from "@/server/lib/ai/prompts";
import { getAiTaskPolicy } from "@/server/lib/cache/ttl-policy";
import { distinctShelves, getEditorialStore, type EditorialStore, type ShelfEdition } from "@/server/lib/explore/editorial-store";
import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { enrichedCatalog, projectCanonicalHit } from "@/server/lib/search/canonical-catalog";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";

interface Options {
  catalog?: CanonicalStore;
  store?: EditorialStore;
  gateway?: GeminiGateway;
  now?: () => number;
  sources?: Set<string>;
}

export async function runMicroShelvesCron(options: Options = {}) {
  const now = new Date((options.now ?? Date.now)());
  const store = options.store ?? getEditorialStore();
  const catalog = options.catalog ?? getCanonicalStore();
  const sources = options.sources ?? await discoverySourceIds("all", [], { hideNsfw: true });
  const activeFrom = now.toISOString();
  const result = { attempts: 0, cached: 0, published: 0 };
  if (await store.active(activeFrom)) return { ...result, reason: "already_published" };

  const week = getAiTaskPolicy("micro_shelves").ttlSeconds * 1000;
  // End on the same UTC weekday even if next week's invocation runs a few seconds earlier.
  const day = activeFrom.slice(0, 10);
  const activeUntil = new Date(Date.parse(day) + week).toISOString();
  const candidates = [];
  if (sources.size) {
    for await (const row of enrichedCatalog(catalog)) {
      if (projectCanonicalHit(row, sources, { hideNsfw: true })) candidates.push(row);
      if (candidates.length === 64) break;
    }
  }
  if (candidates.length < 4) return { ...result, reason: "insufficient_catalog" };
  // Rotate which titles fit in the bounded prompt, keeping retries deterministic.
  const offset = Math.floor(now.getTime() / week) % candidates.length;
  candidates.push(...candidates.splice(0, offset));
  const gateway = options.gateway ?? getGeminiGateway();
  const drafts: ShelfEdition["shelves"][] = [];
  const returned = new Set<string>();

  for (const focus of ["themes", "moods", "progress"] as const) {
    // Leave room for the gateway's one permitted retry within five actual attempts.
    if (result.attempts >= 4) break;
    const built = buildMicroShelvesPrompt(candidates, focus, day);
    const allowed = new Map(Object.entries(built.cacheInput.ids));
    if (allowed.size < 4) return { ...result, reason: "insufficient_catalog" };
    let tooFewDistinct = false;
    const response = await gateway.generate({
      ...built, taskType: "micro_shelves", clientId: "cron:micro-shelves",
      beforeUpstreamAttempt: async () => {
        // A rejected cache entry must not classify a subsequent model error.
        tooFewDistinct = false;
        result.attempts++;
      },
      acceptOutput: ({ shelves }) => {
        if (new Set(shelves.map((s) => s.slug)).size !== shelves.length ||
          !shelves.every((s) => s.canonicalIds.every((id) => allowed.has(id)))) return false;
        tooFewDistinct = distinctShelves(shelves).length < 4;
        return !tooFewDistinct;
      },
    });
    if (!response.ok) {
      // A rejected draft never enters the cache. Try the other focuses
      // without discarding a complete edition or bypassing the final ID check.
      if (response.reason === "invalid_output" && tooFewDistinct) continue;
      if (response.reason === "timeout" && drafts.length) continue;
      return { ...result, reason: response.reason };
    }
    if (response.source === "cache") result.cached++;
    // Both cache hits and fresh drafts passed acceptOutput for this mapping.
    const draft = response.data.shelves.map((shelf) => ({
      ...shelf, canonicalIds: shelf.canonicalIds.map((ref) => allowed.get(ref)!),
    }));
    for (const shelf of draft) {
      for (const id of shelf.canonicalIds) returned.add(id);
    }
    drafts.push(draft);
  }

  if (!drafts.length) return { ...result, reason: "invalid_output" };
  // Re-read all returned IDs, including drafts that won't make the final rotation.
  const current = await catalog.listEnrichedPage("", returned.size, [...returned]);
  const valid = new Set(current.filter((row) => projectCanonicalHit(row, sources, { hideNsfw: true }))
    .map((row) => row.canonicalId));
  if ([...returned].some((id) => !valid.has(id))) return { ...result, reason: "catalog_changed" };

  const rotation: ShelfEdition["shelves"] = [];
  for (let i = 0; i < 6; i++) {
    for (const draft of drafts) {
      if (draft[i]) rotation.push(draft[i]);
    }
  }
  const chosen = distinctShelves(rotation);
  // Interleaving may introduce title and membership conflicts across drafts.
  const shelves = chosen.length >= 4 ? chosen.slice(0, 6) : distinctShelves(drafts[0]);
  await store.publish({ activeFrom, activeUntil, shelves });
  return { ...result, published: shelves.length, reason: null };
}
