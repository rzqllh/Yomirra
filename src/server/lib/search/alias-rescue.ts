import { getGeminiGateway, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildAliasRescuePrompt } from "@/server/lib/ai/prompts";
import { normalizeQuery, sanitizePrompt } from "@/server/lib/cache/normalizer";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import type { AliasSearchResult } from "@/shared/types/search";
import { logger } from "@/server/config/logger";
import { aliasQueryHash, getTitleAliasStore, type TitleAliasStore } from "./title-alias-store";
import { distinctTitles, searchAcrossTitles, type FanoutOptions } from "./title-fanout";

interface AliasOptions extends FanoutOptions {
  aliases?: TitleAliasStore;
  gateway?: GeminiGateway;
  now?: () => number;
}

export async function resolveAlias(query: string, clientId: string, options: AliasOptions): Promise<AliasSearchResult> {
  const cleaned = sanitizePrompt(query, 200);
  const normalizedQuery = normalizeQuery(cleaned);
  if (!normalizedQuery || !options.sourceIds.length) return { ok: false, fallback: true };
  const aliases = options.aliases ?? getTitleAliasStore();
  const store = options.store ?? getCanonicalStore();
  const queryHash = aliasQueryHash(normalizedQuery);
  const time = (options.now ?? Date.now)();
  const at = new Date(time).toISOString();
  const cached = await aliases.hit(queryHash, at).catch(() => {
    logger.warn("Alternate title lookup unavailable");
    return null;
  });
  let resolvedTitles = cached?.resolvedTitles;
  if (!resolvedTitles) {
    const local = (await store.listSeries()).find((row) =>
      [row.primaryTitle, ...row.altTitles].some((title) => normalizeQuery(title) === normalizedQuery),
    );
    if (local) {
      resolvedTitles = distinctTitles([local.primaryTitle, ...local.altTitles]);
    } else {
      const gateway = options.gateway ?? getGeminiGateway();
      const response = await gateway.generate({
        taskType: "alias_rescue", clientId, ...buildAliasRescuePrompt(cleaned),
      });
      if (!response.ok) return { ok: false, fallback: true };
      resolvedTitles = distinctTitles(response.data.resolvedTitles);
    }
  }
  if (!resolvedTitles.length) return { ok: false, fallback: true };
  const { items, partial } = await searchAcrossTitles(resolvedTitles, { ...options, store });
  if (!cached && !options.signal?.aborted) {
    const canonicalIds = [...new Set(items.flatMap(({ manga }) => manga.canonicalId ? [manga.canonicalId] : []))];
    await aliases.save({
      queryHash, normalizedQuery, resolvedTitles, canonicalIds, resolutionType: "alias",
      hitCount: 1, createdAt: at, lastHitAt: at,
      expiresAt: canonicalIds.length ? null : new Date(time + 90 * 86_400_000).toISOString(),
    }).catch(() => logger.warn("Alternate title cache write unavailable"));
  }
  return { ok: true, items, partial, resolvedTitles };
}
