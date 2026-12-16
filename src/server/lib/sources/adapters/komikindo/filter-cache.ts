import * as cheerio from "cheerio";
import { KOMIKINDO_ORIGIN } from "@/shared/sources/source-origins";
import type { SourceFilter, FilterList } from "@/shared/sources/source-types";
import { withCache } from "@/server/lib/cache/redis-cache";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { readBoundedText } from "@/server/lib/security/read-bounded-json";
import { domainResolver } from "@/server/lib/sources/domain-resolver";
import { validateScopedBaseUrl } from "../base/scoped-base-url";

const KOMIKINDO_FILTER_CACHE_PREFIX = "komikindo:filters:v2";
const FILTER_CACHE_TTL = 86400; // 24 hours
const MAX_FILTER_HTML_BYTES = 2 * 1024 * 1024;

const cachedFiltersByHost = new Map<string, FilterList>();

export function resetKomikindoFilterCache(): void {
  cachedFiltersByHost.clear();
}

async function fetchFilters(targetBaseUrl: string): Promise<FilterList> {
  const validated = validateScopedBaseUrl(targetBaseUrl);
  const res = await safeFetch(`${validated.baseUrl}/daftar-manga/`, {
    relay: { enabled: true, sourceId: "komikindo" },
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
      Referer: `${validated.origin}/`,
    },
    maxRedirects: 0,
    maxSize: MAX_FILTER_HTML_BYTES,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`Failed to fetch Komikindo filters: ${res.status}`);
  }

  const html = await readBoundedText(res, MAX_FILTER_HTML_BYTES);
  const $ = cheerio.load(html);

  const genres: SourceFilter[] = [];
  $('input[name="genre[]"]').each((_, el) => {
    const id = (($(el).val() as string) || "").trim();
    const name = $(el).parent().text().trim();
    if (id && name && !genres.some((g) => g.id === id)) {
      genres.push({ id, name });
    }
  });

  const statuses: SourceFilter[] = [];
  $('input[name="status"]').each((_, el) => {
    const id = (($(el).val() as string) || "").trim();
    const name = $(el).parent().text().trim() || id;
    if (id && id.toLowerCase() !== "all" && !statuses.some((s) => s.id === id)) {
      statuses.push({ id, name });
    }
  });

  const formats: SourceFilter[] = [];
  $('input[name="type"]').each((_, el) => {
    const id = (($(el).val() as string) || "").trim();
    const name = $(el).parent().text().trim() || id;
    if (id && id.toLowerCase() !== "all" && !formats.some((f) => f.id === id)) {
      formats.push({ id, name });
    }
  });

  const sorts: SourceFilter[] = [];
  $('input[name="order"]').each((_, el) => {
    const id = (($(el).val() as string) || "").trim();
    const name = $(el).parent().text().trim() || id;
    if (id && id.toLowerCase() !== "all" && !sorts.some((s) => s.id === id)) {
      sorts.push({ id, name });
    }
  });

  // Default fallbacks if scraping fails for sorts
  if (sorts.length === 0) {
    sorts.push(
      { id: "popular", name: "Populer" },
      { id: "update", name: "Terbaru" },
      { id: "title", name: "A-Z" }
    );
  }

  // Sort alphabetically
  genres.sort((a, b) => a.name.localeCompare(b.name));
  formats.sort((a, b) => a.name.localeCompare(b.name));
  statuses.sort((a, b) => a.name.localeCompare(b.name));

  return { genres, formats, statuses, sorts };
}

export async function getKomikindoFilters(baseUrl?: string): Promise<FilterList> {
  const resolved =
    baseUrl?.trim() ||
    (await domainResolver.resolveBaseUrl("komikindo", true).catch(() => "")) ||
    KOMIKINDO_ORIGIN;
  const validated = validateScopedBaseUrl(resolved);
  const existing = cachedFiltersByHost.get(validated.hostname);
  if (existing) return existing;

  const cacheKey = `${KOMIKINDO_FILTER_CACHE_PREFIX}:${validated.hostname}`;
  const filters = await withCache(cacheKey, () => fetchFilters(validated.baseUrl), FILTER_CACHE_TTL);
  cachedFiltersByHost.set(validated.hostname, filters);

  return filters;
}
