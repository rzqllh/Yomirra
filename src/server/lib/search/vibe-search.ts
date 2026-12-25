import { getGeminiGateway, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildVibeSearchPrompt } from "@/server/lib/ai/prompts";
import type { AiTaskData } from "@/server/lib/ai/schemas";
import { normalizeQuery, sanitizePrompt } from "@/server/lib/cache/normalizer";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";
import { logger } from "@/shared/logger";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { SearchHit, SearchScope, VibeSearchResult } from "@/shared/types/search";
import { eligibleSearchSources, enrichedCatalog, projectCanonicalHit } from "./canonical-catalog";

import { canonicalConcept, clueTerms, conceptEvidence, explicitVibeConcepts } from "./search-evidence";

type VibeFilters = AiTaskData<"vibe_search">;

function scoreVibe(hit: SearchHit, filters: VibeFilters, explicit: ReturnType<typeof explicitVibeConcepts>) {
  const { manga } = hit;
  if (filters.format !== "any" && manga.format !== filters.format) return null;
  const radar = manga.readerRadar;
  const tags = new Set([
    ...(manga.genres ?? []), ...(manga.vibeTags ?? []),
    ...(radar ? [radar.mcArchetype, radar.pacing, ...radar.tone, ...radar.flags] : []),
  ].map(canonicalConcept));
  const text = normalizeQuery(manga.description ?? "");
  const matches = (tag: string) => conceptEvidence(tag, tags, text);
  if ([...filters.excludedTags, ...explicit.excluded].some(matches)) return null;
  const required = [...new Set((explicit.requested.length ? explicit.requested : [...filters.genres, ...filters.vibeTags, ...filters.keywords]).map(canonicalConcept))].filter(Boolean);
  const matched = required.filter(matches);
  const missing = required.filter(term => !matched.includes(term));
  if (required.length && matched.length < Math.ceil(required.length * 2 / 3)) return null;
  if (!required.length && filters.format === "any" && !filters.excludedTags.length && !explicit.excluded.length) return null;
  const enrichment = [...new Set([...filters.genres, ...filters.vibeTags, ...filters.keywords].map(canonicalConcept))].filter(matches).length;
  return { score: matched.length * 100 + enrichment, match: { matched, missing, partial: missing.length > 0 } };
}

export async function searchVibe(
  query: string, clientId: string, scope: SearchScope, options: SourceReadOptions,
  store: CanonicalStore = getCanonicalStore(), gateway: GeminiGateway = getGeminiGateway(),
): Promise<VibeSearchResult> {
  const sources = new Set((await eligibleSearchSources(scope, options)).map((source) => source.id));
  if (!sources.size) return { ok: true, fallback: false, items: [] };
  const cleaned = sanitizePrompt(query, 300);
  const explicit = explicitVibeConcepts(cleaned);
  const prompt = buildVibeSearchPrompt(cleaned);
  const response = await gateway.generate({ ...prompt, taskType: "vibe_search", clientId });
  if (response.ok) logger.info("Vibe filters resolved", { source: response.source, latencyMs: response.latencyMs });

  const filters: VibeFilters = response.ok ? response.data : { genres: explicit.requested, vibeTags: [], excludedTags: explicit.excluded, format: "any", keywords: explicit.requested.length || explicit.excluded.length ? [] : clueTerms(cleaned) };
  const best: { hit: SearchHit; score: number }[] = [];
  let scanned = false;
  for await (const row of enrichedCatalog(store)) {
    const hit = projectCanonicalHit(row, sources, options);
    if (hit) scanned = true;
    if (!hit) continue;
    const scored = scoreVibe(hit, filters, explicit);
    if (!scored) continue;
    const { score, match } = scored;
    hit.match = match;
    const index = best.findIndex((entry) => entry.score < score);
    if (index >= 0) best.splice(index, 0, { hit, score });
    else best.push({ hit, score });
    if (best.length > 24) best.pop();
  }
  if (!scanned) return { ok: false, fallback: true };
  return { ok: true, fallback: false, items: best.map(({ hit }) => hit), method: response.ok ? "assisted" : "catalog" };
}
