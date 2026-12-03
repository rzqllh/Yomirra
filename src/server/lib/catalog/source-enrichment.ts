import { readBoundedResponseJson } from "@/server/lib/security/read-bounded-json";
import type { ComicFormat } from "@/shared/lib/metadata-catalog";
import type { CatalogChapterSyncInput, CatalogTaxonomySyncInput, IncrementalSyncCandidate } from "./incremental-sync";

const origin = "https://api.mangadex.org";
const sourceId = "mangadex";
const idPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const formats: readonly ComicFormat[] = ["manga", "manhwa", "manhua"];
const statuses = new Set(["ongoing", "completed", "hiatus", "cancelled"]);
const languages = new Set(["en", "id"]);
const maxWorks = 24;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 300 ? value.trim() || undefined : undefined;
}

function timestamp(value: unknown): string | undefined {
  const candidate = string(value);
  if (!candidate) return undefined;
  const time = Date.parse(candidate);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && idPattern.test(value) ? value.toLowerCase() : undefined;
}

function strings(values: readonly unknown[], limit: number): string[] {
  return [...new Set(values.map(string).filter((value): value is string => value !== undefined))].slice(0, limit);
}

function rows(payload: unknown, limit: number): unknown[] {
  const result = object(payload);
  if (result.result !== "ok" || !Array.isArray(result.data) || result.data.length > limit) {
    throw new Error("SCHEMA_CHANGED");
  }
  return result.data;
}

function taxonomy(value: unknown): CatalogTaxonomySyncInput[] {
  if (!Array.isArray(value) || value.length > 64) return [];
  const terms = new Map<string, CatalogTaxonomySyncInput>();
  for (const entry of value) {
    const tag = object(entry);
    const tagId = identifier(tag.id);
    const attributes = object(tag.attributes);
    const group = attributes.group;
    const label = string(object(attributes.name).en);
    if (!tagId || !label) continue;
    const termId = `${sourceId}:${tagId}`;
    const category = group === "genre" || group === "theme" || group === "format" ? group : "raw";
    terms.set(termId, { termId, label, category, sourceProvenance: sourceId });
  }
  return [...terms.values()];
}

function readWork(value: unknown, latest: boolean): IncrementalSyncCandidate | undefined {
  const row = object(value);
  const mangaId = identifier(row.id);
  const attributes = object(row.attributes);
  if (row.type !== "manga" || !mangaId || attributes.contentRating !== "safe") return;
  const titles = object(attributes.title);
  const title = strings([titles.en, titles["ja-ro"], titles.ja, ...Object.values(titles)], 1)[0];
  const updatedAt = timestamp(attributes.updatedAt);
  if (!title || !updatedAt) return;
  const terms = taxonomy(attributes.tags);
  const explicitFormats = formats.filter((format) => terms.some((tag) => tag.category === "format" && tag.label.toLowerCase() === format));
  const altTitles = Array.isArray(attributes.altTitles) ? attributes.altTitles.slice(0, 100) : [];
  const status = string(attributes.status);
  const relationships = Array.isArray(row.relationships) ? row.relationships : [];
  const authors = strings(relationships.map(object).filter((entry) => entry.type === "author")
    .map((entry) => object(entry.attributes).name), 20);
  return {
    hasNewUpdate: latest,
    isHot: !latest,
    work: {
      workId: `${sourceId}:${mangaId}`, provider: sourceId, title,
      format: explicitFormats.length === 1 ? explicitFormats[0] : "unknown", updatedAt, authors,
      aliases: strings([...Object.values(titles), ...altTitles.flatMap((entry) => Object.values(object(entry)))], 100),
      ...(status && statuses.has(status) ? { status } : {}),
      contentRating: "safe",
      chapterCount: 0,
      // Source tags establish presence, while catalog-wide absence remains unknown.
      taxonomyKnown: false,
    },
    taxonomyTerms: terms,
    bindings: [],
    chapters: [],
  };
}

function readChapter(value: unknown, mangaId: string): CatalogChapterSyncInput | undefined {
  const row = object(value);
  const chapterId = identifier(row.id);
  const attributes = object(row.attributes);
  const language = string(attributes.translatedLanguage);
  const publishedAt = timestamp(attributes.readableAt ?? attributes.publishAt);
  const relationships = Array.isArray(row.relationships) ? row.relationships.map(object) : [];
  const parents = relationships.filter((entry) => entry.type === "manga");
  if (row.type !== "chapter" || !chapterId || parents.length !== 1 || identifier(parents[0].id) !== mangaId ||
      attributes.externalUrl !== null || typeof attributes.pages !== "number" || !Number.isSafeInteger(attributes.pages) || attributes.pages <= 0 ||
      !language || !languages.has(language) || !publishedAt || Date.parse(publishedAt) > Date.now()) return;

  const label = string(attributes.chapter);
  return {
    sourceId, sourceChapterId: chapterId, language, publishedAt,
    updatedAt: timestamp(attributes.updatedAt) ?? publishedAt,
    ...(label ? { chapterLabel: label } : {}),
    ...(label && /^\d+(?:\.\d+)?$/.test(label) && Number.isFinite(Number(label)) ? { chapterNumber: Number(label) } : {}),
  };
}

export async function fetchCatalogObservation(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8_000),
    headers: { Accept: "application/json", "User-Agent": "Yomirra-Catalog-Evidence/1.0 (https://github.com/rzqllh/Yomirra)" },
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`HTTP_${response.status}`);
  }
  return readBoundedResponseJson(response, 512 * 1024);
}

export async function collectActiveCatalogCandidates(
  request: (url: URL) => Promise<unknown>,
  { limit = maxWorks, offset = 0 }: { limit?: number; offset?: number } = {},
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxWorks ||
      !Number.isInteger(offset) || offset < 0 || offset > 96) throw new Error("INVALID_COHORT_BUDGET");
  const candidates = new Map<string, IncrementalSyncCandidate>();
  let requests = 0;
  let failure: string | undefined;
  const load = async (path: string, params: [string, string][], rowLimit: number) => {
    const url = new URL(path, origin);
    url.search = new URLSearchParams([...params, ["limit", String(rowLimit)]]).toString();
    if (requests > 0 && request === fetchCatalogObservation) await new Promise((resolve) => setTimeout(resolve, 300));
    requests += 1;
    return rows(await request(url), rowLimit);
  };

  try {
    for (const [order, allotment] of [["latestUploadedChapter", Math.ceil(limit / 2)], ["followedCount", limit]] as const) {
      for (const row of await load("/manga", [[`order[${order}]`, "desc"], ["offset", String(offset)],
        ["contentRating[]", "safe"], ["includes[]", "author"]], allotment)) {
        if (candidates.size === limit) break;
        const candidate = readWork(row, order === "latestUploadedChapter");
        if (candidate && !candidates.has(candidate.work.workId)) candidates.set(candidate.work.workId, candidate);
      }
    }
    for (const candidate of candidates.values()) {
      const mangaId = candidate.work.workId.slice(sourceId.length + 1);
      const verified = (await load(`/manga/${mangaId}/feed`, [["order[readableAt]", "desc"],
        ["contentRating[]", "safe"], ...[...languages].map((language): [string, string] => ["translatedLanguage[]", language])], 5))
        .map((row) => readChapter(row, mangaId))
        .find((chapter) => chapter !== undefined);
      if (!verified) continue;
      candidate.work.latestChapterAt = verified.publishedAt;
      candidate.work.latestChapterNum = verified.chapterNumber;
      candidate.bindings = [{ sourceId, sourceMangaId: mangaId, confidence: "CONFIRMED", isAvailable: true,
        lastSyncedAt: verified.updatedAt }];
      candidate.chapters = [verified];
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    failure = /^(?:HTTP_\d{3}|SCHEMA_CHANGED)$/.test(code) ? code : "UPSTREAM_UNAVAILABLE";
  }

  return { candidates: [...candidates.values()], requests, failure };
}

export function readPreviewCatalogObservation(value: unknown, limit = maxWorks) {
  const observation = object(value);
  const observedAt = timestamp(observation.observedAt);
  if (observation.provider !== sourceId || !observedAt || Date.parse(observedAt) > Date.now() ||
      typeof observation.preview !== "string" ||
      !/^https:\/\/yomirra-[a-z0-9]+-rzqllhs-projects\.vercel\.app$/.test(observation.preview) ||
      !Number.isInteger(limit) || limit < 1 || limit > maxWorks ||
      !Array.isArray(observation.records) || observation.records.length > maxWorks) {
    throw new Error("INVALID_PREVIEW_OBSERVATION");
  }

  const candidates = new Map<string, IncrementalSyncCandidate>();
  const usedReleases = new Set<string>();
  for (const entry of observation.records.slice(0, limit)) {
    const row = object(entry);
    const id = identifier(row.id);
    const title = string(row.title);
    if (!id || !title || row.contentRating !== "safe" || candidates.has(id) ||
        (row.strand !== "latest" && row.strand !== "popular")) continue;
    const release = Array.isArray(row.chapters)
      ? row.chapters.slice(0, 2).map(object).find((chapter) => {
        const date = timestamp(chapter.date);
        const releaseId = identifier(chapter.id);
        return releaseId && !usedReleases.has(releaseId) && identifier(chapter.mangaId) === id &&
          typeof chapter.language === "string" && languages.has(chapter.language) &&
          typeof chapter.pageCount === "number" && Number.isSafeInteger(chapter.pageCount) && chapter.pageCount > 0 &&
          date && date <= observedAt;
      })
      : undefined;
    const publishedAt = timestamp(release?.date);
    const chapterId = identifier(release?.id);
    const label = string(release?.chapterNumber);
    const chapterNumber = label && /^\d+(?:\.\d+)?$/.test(label) && Number.isFinite(Number(label)) ? Number(label) : undefined;
    const status = string(row.status)?.toLowerCase();
    const format = string(row.format)?.toLowerCase();
    const labels = Array.isArray(row.genres) ? strings(row.genres.slice(0, 64), 64) : [];
    const terms = new Map<string, CatalogTaxonomySyncInput>();
    for (const name of labels) {
      const termId = `${sourceId}:observed:${name.normalize("NFKC").toLowerCase()}`;
      terms.set(termId, { termId, label: name, category: "raw", sourceProvenance: sourceId });
    }
    const chapter = release && chapterId && publishedAt ? {
      sourceId, sourceChapterId: chapterId, language: string(release.language), publishedAt,
      chapterNumber, chapterLabel: label, updatedAt: publishedAt,
    } : null;
    if (chapter) usedReleases.add(chapter.sourceChapterId);
    candidates.set(id, {
      hasNewUpdate: row.strand === "latest", isHot: row.strand === "popular",
      work: {
        workId: `${sourceId}:${id}`, provider: sourceId, title, updatedAt: observedAt,
        format: formats.find((candidate) => format === candidate) ?? "unknown",
        status: status && statuses.has(status) ? status : undefined,
        aliases: Array.isArray(row.aliases) ? strings(row.aliases.slice(0, 100), 100) : [], authors: strings([row.author], 1),
        contentRating: "safe", taxonomyKnown: false, latestChapterAt: publishedAt, latestChapterNum: chapterNumber,
      },
      taxonomyTerms: [...terms.values()],
      bindings: chapter ? [{ sourceId, sourceMangaId: id, confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: observedAt }] : [],
      chapters: chapter ? [chapter] : [],
    });
  }
  return { candidates: [...candidates.values()], requests: 0, failure: undefined };
}
