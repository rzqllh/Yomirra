import { ensureRedisReady, isRedisConfigured } from "@/server/lib/cache/redis";
import { enrichedCatalog, projectCanonicalHit } from "@/server/lib/search/canonical-catalog";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { radarFields, radarValues, type RadarPage } from "@/shared/lib/reader-radar";
import { isSourceContentVisible } from "@/shared/sources/content-policy";
import { selectDiscoverySources } from "@/shared/sources/discovery-source-policy";
import type { SourceReadOptions } from "@/shared/sources/source-types";

const PAGE_SIZE = 24;

export async function discoverySourceIds(sourceId: string, disabled: string[], options: SourceReadOptions) {
  // A cold lazy connection otherwise returns empty overrides and an empty fallback catalog.
  if (isRedisConfigured) await ensureRedisReady();
  const available = selectDiscoverySources(await getRuntimeSources(), disabled);
  return new Set(available.filter((source) =>
    (sourceId === "all" || source.id === sourceId) &&
    isSourceContentVisible(source, options.hideNsfw !== false) &&
    (!source.isNsfw || options.allowRestrictedSources === true),
  ).map((source) => source.id));
}

export async function loadRadarPage(
  sources: Set<string>, options: SourceReadOptions, chips: string[], page: number, signal: AbortSignal,
): Promise<RadarPage> {
  const facets = {
    mcArchetype: new Set<string>(), tone: new Set<string>(), pacing: new Set<string>(), flags: new Set<string>(),
  };
  const items: RadarPage["items"] = [];
  let total = 0;
  const offset = (page - 1) * PAGE_SIZE;
  if (sources.size) {
    signal.throwIfAborted();
    for await (const row of enrichedCatalog(getCanonicalStore())) {
      signal.throwIfAborted();
      const hit = projectCanonicalHit(row, sources, options);
      const radar = hit?.manga.readerRadar;
      if (!hit || !radar) continue;
      const tags = new Set<string>();
      for (const field of radarFields) {
        for (const value of radarValues(radar, field)) {
          facets[field].add(value);
          tags.add(field + ":" + value);
        }
      }
      if (!chips.every((chip) => tags.has(chip))) continue;
      if (total >= offset && items.length < PAGE_SIZE) items.push(hit);
      total++;
    }
  }
  return {
    facets: {
      mcArchetype: [...facets.mcArchetype].sort(), tone: [...facets.tone].sort(),
      pacing: [...facets.pacing].sort(), flags: [...facets.flags].sort(),
    },
    items, total, hasNextPage: total > offset + PAGE_SIZE,
  };
}
