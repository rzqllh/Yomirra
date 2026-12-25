import { getGeminiGateway, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildVibeSearchPrompt } from "@/server/lib/ai/prompts";
import type { AiTaskData } from "@/server/lib/ai/schemas";
import { normalizeQuery, sanitizePrompt } from "@/server/lib/cache/normalizer";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";
import { logger } from "@/server/config/logger";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { SearchHit, SearchScope, VibeSearchResult } from "@/shared/types/search";
import { eligibleSearchSources, enrichedCatalog, projectCanonicalHit } from "./canonical-catalog";

type VibeFilters = AiTaskData<"vibe_search">;

function scoreVibe(hit: SearchHit, filters: VibeFilters): number {
  const { manga } = hit;
  if (filters.format !== "any" && manga.format !== filters.format) return -1;
  const radar = manga.readerRadar;
  const tags = new Set([
    ...(manga.vibeTags ?? []),
    ...(radar ? [radar.mcArchetype, radar.pacing, ...radar.tone, ...radar.flags] : []),
  ].map(normalizeQuery));
  const matches = (tag: string) => tags.has(normalizeQuery(tag));
  if (filters.excludedTags.some(matches)) return -1;
  const text = normalizeQuery([manga.title, manga.description, ...tags].join(" "));
  const requested = new Set([...filters.vibeTags, ...filters.genres].map(normalizeQuery));
  const overlap = [...requested].filter(matches).length;
  const keywords = filters.keywords.map(normalizeQuery).filter((term) => term && text.includes(term));
  if (!requested.size && !filters.keywords.length) {
    return filters.format !== "any" || filters.excludedTags.length ? 1 : -1;
  }
  return overlap * 3 + keywords.length;
}

export async function searchVibe(
  query: string, clientId: string, scope: SearchScope, options: SourceReadOptions,
  store: CanonicalStore = getCanonicalStore(), gateway: GeminiGateway = getGeminiGateway(),
): Promise<VibeSearchResult> {
  const sources = new Set((await eligibleSearchSources(scope, options)).map((source) => source.id));
  if (!sources.size) return { ok: true, fallback: false, items: [] };
  const prompt = buildVibeSearchPrompt(sanitizePrompt(query, 300));
  const response = await gateway.generate({ ...prompt, taskType: "vibe_search", clientId });
  if (!response.ok) return { ok: false, fallback: true };
  logger.info("Vibe filters resolved", { source: response.source, latencyMs: response.latencyMs });

  const best: { hit: SearchHit; score: number }[] = [];
  for await (const row of enrichedCatalog(store)) {
    const hit = projectCanonicalHit(row, sources, options);
    if (!hit) continue;
    const score = scoreVibe(hit, response.data);
    if (score <= 0) continue;
    const index = best.findIndex((entry) => entry.score < score);
    if (index >= 0) best.splice(index, 0, { hit, score });
    else best.push({ hit, score });
    if (best.length > 24) best.pop();
  }
  return { ok: true, fallback: false, items: best.map(({ hit }) => hit) };
}
