import { getGenreFilterModes, matchesGenreFilter } from "@/shared/utils/genre-filter";
import type {
  Chapter,
  ChapterPages,
  MangaDetail,
  MangaPageResult,
  MangaSource,
  FilterList,
  SourceReadOptions,
} from "@/shared/sources/source-types";
import type { SourceCapabilities } from "@/shared/sources/source-capabilities";
import type {
  MangaDexMangaListResponse,
  MangaDexMangaResponse,
  MangaDexChapterListResponse,
  MangaDexAtHomeResponse,
  MangaDexChapterResponse,
} from "./types";
import {
  normalizeMangaItem,
  normalizeMangaDetail,
  normalizeChapter,
} from "./normalizer";
import { getMangaDexFilters } from "./tag-cache";
import { acquireAtHomeToken, acquireToken, type AcquireTokenOptions } from "./throttle";
import { createMangaDexTransport } from "./transport";
import { assertMangaDexReadingAllowed, mangaDexReadingScope } from "./reading-policy";

import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { SourceError } from "@/server/lib/sources/error";
import { mangadexManifest } from "../../manifests/mangadex";

const API_BASE = mangadexManifest.apiBaseUrl;
export const MANGADEX_USER_AGENT = "Yomirra/2.3.1 (https://github.com/rzqllh/Yomirra)";
const PAGE_SIZE = 24;
const CHAPTERS_LIMIT = 500;

const MAX_RETRY_SLEEP_MS = 5000;
const FALLBACK_RETRY_DELAY_MS = 1000;

export function parseRetryAfter(headerVal: string | null): number {
  if (!headerVal) return FALLBACK_RETRY_DELAY_MS;

  const trimmed = headerVal.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Number(trimmed), Number.MAX_SAFE_INTEGER / 1000) * 1000;
  }

  const dateMs = Date.parse(trimmed);
  if (!isNaN(dateMs)) {
    const delayMs = dateMs - Date.now();
    return Math.max(0, delayMs);
  }

  return FALLBACK_RETRY_DELAY_MS;
}

type MangaDexTransport = ReturnType<typeof createMangaDexTransport>;

interface MdFetchDependencies {
  transport?: MangaDexTransport;
  acquire?: (options?: AcquireTokenOptions) => Promise<void>;
  acquireAtHome?: (options?: AcquireTokenOptions) => Promise<void>;
}

/** Throttled fetch wrapper for MangaDex API with bounded 429 retry and stricter `/at-home/server` bucket. */
export function createMdFetch(dependencies: MdFetchDependencies = {}) {
  const transport = dependencies.transport ?? createMangaDexTransport();
  const acquireDefault = dependencies.acquire ?? acquireToken;
  const acquireAtHome = dependencies.acquireAtHome ?? dependencies.acquire ?? acquireAtHomeToken;

  return async function mdFetch<T>(
    path: string,
    params?: Record<string, string | string[]>,
    init?: RequestInit
  ): Promise<T> {
    const isAtHome = path.startsWith("/at-home/server/");
    const acquire = isAtHome ? acquireAtHome : acquireDefault;
    const url = new URL(`${API_BASE}${path}`);
    if (params) {
      for (const [key, val] of Object.entries(params)) {
        if (Array.isArray(val)) {
          val.forEach(v => url.searchParams.append(key, v));
        } else {
          url.searchParams.set(key, val);
        }
      }
    }

    const options: RequestInit = {
      cache: "no-store",
      ...init,
      headers: {
        Accept: "application/json",
        "User-Agent": MANGADEX_USER_AGENT,
        ...(init?.headers || {}),
      },
    };
    const context = transport.createContext(15000, init?.signal ?? undefined);

    context.callerSignal?.throwIfAborted();
    await acquire({ signal: context.callerSignal, deadlineMs: context.deadlineMs });
    let result = await transport.request(url, options, context);

    if (result.response.status === 429) {
      const sleepMs = parseRetryAfter(result.response.headers.get("retry-after"));
      void result.response.body?.cancel().catch(() => {});
      context.callerSignal?.throwIfAborted();
      if (sleepMs <= MAX_RETRY_SLEEP_MS && transport.remaining(context) - sleepMs >= 2000) {
        await transport.sleep(sleepMs, context);
        context.callerSignal?.throwIfAborted();
        await acquire({ signal: context.callerSignal, deadlineMs: context.deadlineMs });
        result = await transport.request(url, options, context, result.route);
        if (result.response.status === 429) {
          void result.response.body?.cancel().catch(() => {});
        }
      }
    }

    if (result.response.status === 429) {
      const retryAfter = parseRetryAfter(result.response.headers.get("retry-after"));
      throw new SourceError("MangaDex API error 429: Too Many Requests", {
        code: "RATE_LIMITED",
        sourceId: "mangadex",
        statusCode: 429,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfter / 1000)),
      });
    }

    if (!result.response.ok) {
      const stage = isAtHome || path.startsWith("/chapter/") ? "pages" : path.includes("/feed") ? "chapters" : "detail";
      const err = Object.assign(
        new Error(`MangaDex API error ${result.response.status}: ${result.response.statusText}`),
        { status: result.response.status },
      );
      throw SourceError.classify(err, "mangadex", stage);
    }

    return result.response.json() as Promise<T>;
  };
}

export const mdFetch = createMdFetch();

export class MangaDexSource implements MangaSource {
  constructor(private readonly request: typeof mdFetch = mdFetch) {}

  id = "mangadex";
  name = "MangaDex";
  description = "Largest international manga source with multi-language support.";
  language = "multi";
  baseUrl = mangadexManifest.baseUrl;
  version = "1.0.0";
  icon = "https://mangadex.org/favicon.svg";
  isEnabled = true;
  isInstalled = true;
  status = "online" as const;
  // A mixed catalog; every request still enforces content-level policy.
  isNsfw = false;
  isDynamic = false;
  capabilities: SourceCapabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: true,
    multiLanguage: true,
    ephemeralPageUrls: true,
    directParentVerification: true,
    disableEgressRelay: true,
    removalRegistry: true,
    filterSupport: {
      genres: "native",
      excludeGenres: "native",
      formats: "none",
      statuses: "native",
      multiStatus: true,
      emptyQueryWithFilters: true,
    },
  };

  private baseParams(options: SourceReadOptions = {}): Record<string, string | string[]> {
    return {
      "includes[]": ["cover_art"],
      "contentRating[]": options.hideNsfw === false
        ? ["safe", "suggestive", "erotica", "pornographic"]
        : options.showNonExplicit === true ? ["safe", "suggestive"] : ["safe"],
      limit: String(PAGE_SIZE),
    };
  }

  async getPopular(page: number, options: SourceReadOptions = {}): Promise<MangaPageResult> {
    const offset = (page - 1) * PAGE_SIZE;
    const res = await this.request<MangaDexMangaListResponse>("/manga", {
      ...this.baseParams(options),
      "order[followedCount]": "desc",
      offset: String(offset),
    });

    return {
      mangas: res.data.map(normalizeMangaItem).filter((item) => isPreferenceContentVisible(item, options, this.id)),
      hasNextPage: offset + res.data.length < res.total,
    };
  }

  async getLatest(page: number, options: SourceReadOptions = {}): Promise<MangaPageResult> {
    const offset = (page - 1) * PAGE_SIZE;
    const res = await this.request<MangaDexMangaListResponse>("/manga", {
      ...this.baseParams(options),
      "order[latestUploadedChapter]": "desc",
      offset: String(offset),
    });

    return {
      mangas: res.data.map(normalizeMangaItem).filter((item) => isPreferenceContentVisible(item, options, this.id)),
      hasNextPage: offset + res.data.length < res.total,
    };
  }

  async search(query: string, page: number, filters?: Record<string, string | string[]>, options: SourceReadOptions = {}): Promise<MangaPageResult> {
    const offset = (page - 1) * PAGE_SIZE;
    const params: Record<string, string | string[]> = {
      ...this.baseParams(options),
      offset: String(offset),
    };

    if (query) {
      params.title = query;
    }

    const includedTags: string[] = [];
    const excludedTags: string[] = [];
    const requestedStatuses: string[] = [];
    const { includeMode, excludeMode } = getGenreFilterModes(filters);

    // Map our filter keys to MangaDex params
    if (filters) {
      // Support both "genres" (old) and "genre[]" (standard)
      const genresInput = filters["genre[]"] || filters.genres;
      if (genresInput) {
        const genreIds = Array.isArray(genresInput) ? genresInput : [genresInput];

        genreIds.forEach(id => {
          // Ignore our internal NSFW minus tags as MangaDex handles NSFW via contentRating
          if (id.startsWith("-") && ["-adult", "-mature", "-smut", "-nsfw", "-ecchi", "-pornographic"].includes(id)) {
            return;
          }
          if (id.startsWith("-")) {
            const tagId = id.substring(1).trim();
            if (tagId) excludedTags.push(tagId);
          } else {
            const tagId = id.trim();
            if (tagId) includedTags.push(tagId);
          }
        });

        if (includedTags.length > 0) {
          params["includedTags[]"] = includedTags;
          if (includeMode === "OR") params.includedTagsMode = "OR";
        }
        if (excludedTags.length > 0) {
          params["excludedTags[]"] = excludedTags;
          if (excludeMode === "AND") params.excludedTagsMode = "AND";
        }
      }

      const statusInput = filters["status"];
      if (statusInput) {
        const statuses = (Array.isArray(statusInput) ? statusInput : [statusInput])
          .flatMap((value) => value.split(","))
          .map((value) => value.trim())
          .filter(Boolean);
        if (statuses.length > 0) {
          requestedStatuses.push(...statuses);
          params["status[]"] = statuses;
        }
      }

      const sortInput = filters["sort"];
      if (sortInput) {
        const sortStr = Array.isArray(sortInput) ? sortInput[0] : sortInput;
        const nativeSorts = new Set(["followedCount", "latestUploadedChapter", "relevance", "rating", "createdAt", "title"]);
        let mdSort = nativeSorts.has(sortStr) ? sortStr : "relevance";
        if (sortStr === "popular" || sortStr === "popularity") mdSort = "followedCount";
        else if (sortStr === "latest") mdSort = "latestUploadedChapter";
        else if (sortStr === "update") mdSort = "latestUploadedChapter";
        else if (sortStr === "rating") mdSort = "rating";
        else if (sortStr === "title") mdSort = "title";
        
        params[`order[${mdSort}]`] = sortStr === "title" ? "asc" : "desc";
      }
    }

    // Guarantee a valid order parameter for MangaDex API if none was set by filters
    const hasOrderParam = Object.keys(params).some(k => k.startsWith("order["));
    if (!hasOrderParam) {
      if (query) {
        params["order[relevance]"] = "desc";
      } else {
        params["order[followedCount]"] = "desc";
      }
    }

    const res = await this.request<MangaDexMangaListResponse>("/manga", params);
    const rawItems = Array.isArray(res?.data) ? res.data : [];
    let items = rawItems;
    const normalize = (value?: string) => value?.trim().toLowerCase() ?? "";

    if (includedTags.length > 0 || excludedTags.length > 0) {
      const required = includedTags.map(normalize).filter(Boolean);
      const excluded = excludedTags.map(normalize).filter(Boolean);
      items = items.filter((manga) => {
        const tagKeys = Array.isArray(manga.attributes?.tags)
          ? manga.attributes.tags
              .flatMap((tag) => [
                normalize(tag.id),
                ...Object.values(tag.attributes?.name ?? {}).map(normalize),
              ])
              .filter(Boolean)
          : undefined;
        return matchesGenreFilter(tagKeys, required, excluded, includeMode, excludeMode);
      });
    }

    if (requestedStatuses.length > 0) {
      const allowedStatuses = new Set(requestedStatuses.map(normalize).filter(Boolean));
      items = items.filter((manga) => {
        const itemStatus = normalize(manga.attributes?.status);
        return Boolean(itemStatus && allowedStatuses.has(itemStatus));
      });
    }

    const formatInput = filters?.["format[]"] ?? filters?.format;
    const formats = Array.isArray(formatInput) ? formatInput : formatInput ? [formatInput] : [];
    const filtered = formats.length
      ? items.filter(manga => Array.isArray(manga.attributes?.tags) && manga.attributes.tags.some(tag => tag.attributes.group === "format" && formats.includes(tag.id)))
      : items;
    return {
      mangas: filtered.map(normalizeMangaItem).filter((item) => isPreferenceContentVisible(item, options, this.id)),
      hasNextPage: offset + rawItems.length < res.total,
    };
  }

  async getDetail(mangaId: string, options: SourceReadOptions = {}): Promise<MangaDetail> {
    const res = await this.request<MangaDexMangaResponse>(`/manga/${mangaId}`, {
      "includes[]": ["cover_art", "author", "artist"],
    });

    const detail = normalizeMangaDetail(res.data);
    if (!isPreferenceContentVisible(detail, options, this.id)) {
      throw new SourceError("Konten disembunyikan oleh pengaturan konten", {
        code: "CONTENT_RESTRICTED", sourceId: this.id, stage: "detail", statusCode: 403,
      });
    }
    return detail;
  }

  async getChapters(mangaId: string, options: SourceReadOptions = {}): Promise<Chapter[]> {
    // Validate content before exposing chapter metadata from a direct link.
    await this.getDetail(mangaId, options);
    const languages = options.preferredLanguages?.length ? options.preferredLanguages : ["id", "en"];
    const allChapters: Chapter[] = [];
    const seenIds = new Set<string>();
    let offset = 0;
    let upstreamCount = 0;

    while (true) {
      const res = await this.request<MangaDexChapterListResponse>(
        `/manga/${mangaId}/feed`,
        {
          "translatedLanguage[]": languages,
          "contentRating[]": this.baseParams(options)["contentRating[]"],
          "order[chapter]": "desc",
          limit: String(CHAPTERS_LIMIT),
          offset: String(offset),
          "includes[]": ["scanlation_group"],
        }
      );
      if (!Array.isArray(res.data) || !Number.isFinite(res.total)) {
        throw new SourceError("Format daftar chapter berubah", {
          code: "SCHEMA_CHANGED", sourceId: this.id, stage: "chapters",
        });
      }
      upstreamCount += res.data.length;
      let newIds = 0;
      for (const chapter of res.data) {
        if (seenIds.has(chapter.id)) continue;
        seenIds.add(chapter.id);
        newIds++;
        if (chapter.attributes.externalUrl || !Number.isSafeInteger(chapter.attributes.pages) || chapter.attributes.pages <= 0) continue;
        const parent = chapter.relationships.find(relationship => relationship.type === "manga")?.id;
        if (parent !== mangaId) {
          throw new SourceError("Chapter feed returned a mismatched parent", {
            code: "SCHEMA_CHANGED", sourceId: this.id, stage: "chapters",
          });
        }
        // The official public feed describes an internal, nonempty release.
        // Page availability is checked again by getPages before reading.
        allChapters.push({
          ...normalizeChapter(chapter, mangaId), isLocked: false,
          scanlationGroupIds: chapter.relationships.filter(rel => rel.type === "scanlation_group").map(rel => rel.id),
        });
      }
      offset += res.data.length;
      if (offset >= res.total) break;
      if (!res.data.length || !newIds) {
        throw new SourceError("Pagination chapter tidak maju; coba muat ulang", {
          code: "SCHEMA_CHANGED", sourceId: this.id, stage: "chapters",
        });
      }
    }

    if (upstreamCount > 0 && allChapters.length === 0) {
      throw new SourceError("Chapter tersedia di sumber eksternal atau belum memiliki halaman baca", {
        code: "CHAPTER_UNAVAILABLE", sourceId: this.id, stage: "chapters", statusCode: 404,
      });
    }

    // Volume is part of identity. Unnumbered specials must not all collapse to chapter 0.
    const chosen = new Map<string, Chapter>();
    const preference = (chapter: Chapter) => {
      const index = languages.indexOf(chapter.language ?? "");
      return index < 0 ? languages.length : index;
    };
    for (const chapter of allChapters) {
      const identity = chapter.chapterNumber === undefined || chapter.chapterNumber === ""
        ? `special:${chapter.id}` : `${chapter.volume ?? ""}:${chapter.chapterNumber}`;
      const existing = chosen.get(identity);
      if (!existing || preference(chapter) < preference(existing) ||
          (preference(chapter) === preference(existing) &&
           (chapter.date > existing.date || (chapter.date === existing.date && chapter.id < existing.id)))) {
        chosen.set(identity, chapter);
      }
    }
    return Array.from(chosen.values()).sort((a, b) => {
      const volumeA = Number(a.volume);
      const volumeB = Number(b.volume);
      if (a.volume && b.volume && Number.isFinite(volumeA) && Number.isFinite(volumeB) && volumeA !== volumeB) {
        return volumeB - volumeA;
      }
      return (b.number ?? 0) - (a.number ?? 0) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id);
    });
  }

  async getPages(chapterId: string, options: SourceReadOptions = {}): Promise<ChapterPages> {
    const chapter = await this.request<MangaDexChapterResponse>(`/chapter/${chapterId}`, { "includes[]": ["scanlation_group"] });
    const parentId = chapter.data.relationships.find((item) => item.type === "manga")?.id;
    if (!parentId || (options.mangaId && parentId !== options.mangaId)) {
      throw new SourceError("Chapter tidak cocok dengan komik yang dipilih", {
        code: "MAPPING_UNAVAILABLE", sourceId: this.id, stage: "pages", statusCode: 409,
      });
    }
    await this.getDetail(parentId, options);
    if (chapter.data.attributes.externalUrl || chapter.data.attributes.pages <= 0) {
      throw new SourceError("Chapter ini belum memiliki halaman yang dapat dibaca di aplikasi", {
        code: "CHAPTER_UNAVAILABLE", sourceId: this.id, stage: "pages", statusCode: 404,
      });
    }
    const groups = chapter.data.relationships.filter(item => item.type === "scanlation_group");
    const readingScope = mangaDexReadingScope(parentId, chapterId, groups.map(group => group.id));
    await assertMangaDexReadingAllowed(readingScope);
    const scanlationGroups = groups.map(group => {
      const name = group.attributes?.name;
      if (typeof name !== "string" || !name.trim() || name.length > 256) {
        throw new SourceError("Kredit penerjemah MangaDex belum tersedia", {
          code: "CHAPTER_UNAVAILABLE", sourceId: this.id, stage: "pages", statusCode: 503,
        });
      }
      return { id: group.id, name: name.trim(), url: `https://mangadex.org/group/${group.id}` };
    });
    const res = await this.request<MangaDexAtHomeResponse>(`/at-home/server/${chapterId}`, {});
    const saver = options.dataSaver === true && res.chapter?.dataSaver?.length > 0;
    const filenames = saver ? res.chapter.dataSaver : res.chapter?.data;
    if (!res.baseUrl || !res.chapter?.hash || !filenames?.length || filenames.some((file) => !file)) {
      throw new SourceError("Daftar gambar chapter belum tersedia", {
        code: "CHAPTER_UNAVAILABLE", sourceId: this.id, stage: "pages", statusCode: 404,
      });
    }
    return {
      chapterId,
      attribution: { sourceName: "MangaDex", sourceUrl: `https://mangadex.org/chapter/${chapterId}`, scanlationGroups },
      pages: filenames.map((filename, index) => ({
        index,
        url: `${res.baseUrl.replace(/\/$/, "")}/${saver ? "data-saver" : "data"}/${res.chapter.hash}/${filename}`,
        referer: "https://mangadex.org",
      })),
    };
  }

  async getFilters(): Promise<FilterList> {
    return getMangaDexFilters();
  }
}
