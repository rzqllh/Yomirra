import { getGenreFilterModes, matchesGenreFilter } from "@/shared/utils/genre-filter";
import { fillSourcePath } from "@/shared/sources/source-manifest";
import type {
  Chapter,
  ChapterPages,
  FilterList,
  MangaDetail,
  MangaPageResult,
  MangaSource,
} from "@/shared/sources/source-types";
import type { SourceCapabilities } from "@/shared/sources/source-capabilities";
import { HttpClient } from "../base/http-client";
import {
  buildKomikuIIMangaId,
  normalizeKomikuIIChapter,
  normalizeKomikuIIMangaDetail,
  normalizeKomikuIIMangaItem,
  normalizeKomikuIIPages,
  normalizeKomikuIIStatus,
  parseKomikuIIChapterId,
  parseKomikuIIMangaId,
} from "./normalizer";
import type {
  KomikuIIChapterItem,
  KomikuIIChapterPagesResponse,
  KomikuIIComicsListResponse,
  KomikuIIDetail,
  KomikuIIFiltersResponse,
  KomikuIIItem,
} from "./types";
import { komikuIIManifest } from "../../manifests/komiku-ii";

const manifest = komikuIIManifest;

export const MAX_SCAN_PAGES = 5;

export class KomikuIISource implements MangaSource {
  public readonly id = "komiku-ii";
  public readonly name = "Komiku II";
  public readonly description = "REST API komik Bahasa Indonesia";
  public readonly language = "id";
  public readonly baseUrl = manifest.baseUrl;
  public readonly healthCheckUrl = manifest.healthCheckUrl;
  public readonly icon = "https://s2.googleusercontent.com/s2/favicons?domain=01.komiku.asia&sz=64";
  public readonly version = "1.0.0";
  public readonly adapterVersion = "1.0.0";
  public readonly upstreamDomain = manifest.upstreamDomain;
  public readonly isEnabled = true;
  public readonly isInstalled = true;
  public readonly status = "online" as const;
  public readonly isNsfw = false;
  public readonly isDynamic = false;

  public readonly capabilities: SourceCapabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: true,
  };

  private client = new HttpClient({
    baseUrl: manifest.apiBaseUrl,
    defaultHeaders: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      ...manifest.headers,
    },
    timeoutMs: 10000,
    allowedHosts: manifest.allowedHosts,
  });

  async getPopular(page: number): Promise<MangaPageResult> {
    const pageNum = Math.max(1, page || 1);
    const res = await this.client.get<KomikuIIComicsListResponse>("/comics", {
      page: pageNum,
    });

    const items = Array.isArray(res?.items) ? res.items : [];
    const hasNextPage = typeof res?.totalPages === "number" ? pageNum < res.totalPages : items.length >= 12;

    return {
      mangas: items.map(normalizeKomikuIIMangaItem),
      hasNextPage,
    };
  }

  async getLatest(page: number): Promise<MangaPageResult> {
    const pageNum = Math.max(1, page || 1);
    const res = await this.client.get<KomikuIIComicsListResponse>("/comics", {
      page: pageNum,
    });

    const items = Array.isArray(res?.items) ? res.items : [];
    const hasNextPage = typeof res?.totalPages === "number" ? pageNum < res.totalPages : items.length >= 12;

    return {
      mangas: items.map(normalizeKomikuIIMangaItem),
      hasNextPage,
    };
  }

  async search(
    query: string,
    page: number,
    filters?: Record<string, string | string[]>
  ): Promise<MangaPageResult> {
    const trimmedQuery = query?.trim() || "";
    const pageNum = Math.max(1, page || 1);
    const values = (value?: string | string[]) =>
      (Array.isArray(value) ? value : value ? [value] : [])
        .map((item) => item.trim())
        .filter((item) => {
          const lower = item.toLowerCase();
          return item.length > 0 && lower !== "semua" && lower !== "all";
        });

    const requestedGenres = values(filters?.["genre[]"] ?? filters?.genres);
    const { includeMode, excludeMode } = getGenreFilterModes(filters);
    const includedGenres = requestedGenres.filter((genre) => !genre.startsWith("-"));
    const excludedGenres = requestedGenres
      .filter((genre) => genre.startsWith("-"))
      .map((genre) => genre.slice(1).trim())
      .filter(Boolean);
    const formatFilter = filters?.["format[]"] ?? filters?.type ?? filters?.format;
    const requestedFormats = values(formatFilter).flatMap((format) => format.split(","));
    const normalizedFormats = requestedFormats.map((format) => format.trim()).filter(Boolean);
    const requestedStatuses = values(filters?.status)
      .flatMap((status) => status.split(","))
      .map((status) => status.trim())
      .filter((status) => {
        const lower = status.toLowerCase();
        return status.length > 0 && lower !== "semua" && lower !== "all";
      });
    const normalize = (value?: string) => value?.trim().toLowerCase() ?? "";
    const normalizeGenre = (value?: string) => normalize(value).replace(/[\s_-]+/g, "");

    const isPartial = (items: KomikuIIItem[]) => items.some(item =>
      (requestedGenres.length > 0 && !Array.isArray(item.genres)) ||
      (normalizedFormats.length > 0 && !item.type) ||
      (requestedStatuses.length > 0 && !item.status)
    );

    const applyFilters = (items: KomikuIIItem[]) => {
      const normalizedIncluded = includedGenres.map(normalizeGenre).filter(Boolean);
      const normalizedExcluded = excludedGenres.map(normalizeGenre).filter(Boolean);
      const normalizedFormatSet = new Set(normalizedFormats.map(normalize));
      const normalizedStatusList = requestedStatuses.map(normalize);

      return items.filter((item) => {
        if (normalizedIncluded.length > 0 || normalizedExcluded.length > 0) {
          const itemGenres = Array.isArray(item.genres)
            ? item.genres.map(normalizeGenre).filter(Boolean)
            : undefined;
          if (
            !matchesGenreFilter(
              itemGenres,
              normalizedIncluded,
              normalizedExcluded,
              includeMode,
              excludeMode
            )
          ) {
            return false;
          }
        }

        if (normalizedFormatSet.size > 0) {
          const itemFormat = normalize(item.type);
          if (!itemFormat || !normalizedFormatSet.has(itemFormat)) return false;
        }

        if (normalizedStatusList.length > 0) {
          const itemRawStatus = normalize(item.status);
          if (!itemRawStatus) return false;
          const itemCanonStatus = normalizeKomikuIIStatus(item.status);
          const matchesStatus = normalizedStatusList.some(
            (s) =>
              s === itemRawStatus ||
              (itemCanonStatus !== "UNKNOWN" && normalizeKomikuIIStatus(s) === itemCanonStatus)
          );
          if (!matchesStatus) return false;
        }

        return true;
      });
    };

    if (trimmedQuery.length > 0) {
      if (pageNum > 1) {
        return { mangas: [], hasNextPage: false };
      }

      const res = await this.client.get<KomikuIIItem[]>(manifest.urlPatterns.search, {
        q: trimmedQuery,
      });

      const rawItems = Array.isArray(res) ? res : [];
      const items = applyFilters(rawItems);
      return {
        mangas: items.map(normalizeKomikuIIMangaItem),
        hasNextPage: false,
        ...(isPartial(rawItems) ? { partial: true } : {}),
      };
    }

    const hasActiveFilters =
      includedGenres.length > 0 ||
      excludedGenres.length > 0 ||
      normalizedFormats.length > 0 ||
      requestedStatuses.length > 0;

    const buildBrowseParams = (targetPage: number) => {
      const params: Record<string, string | number | boolean | string[]> = {
        page: targetPage,
      };
      if (normalizedFormats.length === 1) params.type = normalizedFormats[0];
      if (requestedStatuses.length === 1) params.status = requestedStatuses[0];
      return params;
    };

    if (!hasActiveFilters) {
      const res = await this.client.get<KomikuIIComicsListResponse>(
        "/comics",
        buildBrowseParams(pageNum)
      );
      const rawItems = Array.isArray(res?.items) ? res.items : [];
      const hasNextPage =
        rawItems.length > 0 &&
        (typeof res?.totalPages === "number" ? pageNum < res.totalPages : rawItems.length >= 12);

      return {
        mangas: rawItems.map(normalizeKomikuIIMangaItem),
        hasNextPage,
      };
    }

    const matchedItems: KomikuIIItem[] = [];
    let currentPage = pageNum;
    let maxScanPage = pageNum + MAX_SCAN_PAGES - 1;
    let hasNextPage = false;
    let partial = false;

    while (currentPage <= maxScanPage) {
      const res = await this.client.get<KomikuIIComicsListResponse>(
        "/comics",
        buildBrowseParams(currentPage)
      );
      const rawItems = Array.isArray(res?.items) ? res.items : [];
      if (typeof res?.totalPages === "number") {
        maxScanPage = Math.min(res.totalPages, pageNum + MAX_SCAN_PAGES - 1);
      }

      matchedItems.push(...applyFilters(rawItems));
      partial ||= isPartial(rawItems);

      const hasMoreUpstream =
        rawItems.length > 0 &&
        (typeof res?.totalPages === "number"
          ? currentPage < res.totalPages
          : rawItems.length >= 12);
      hasNextPage = hasMoreUpstream;

      if (matchedItems.length > 0 || !hasMoreUpstream) {
        break;
      }

      currentPage += 1;
    }

    return {
      mangas: matchedItems.map(normalizeKomikuIIMangaItem),
      hasNextPage,
      ...(partial ? { partial: true } : {}),
    };
  }

  async getDetail(mangaId: string): Promise<MangaDetail> {
    const { slug, comicId } = parseKomikuIIMangaId(mangaId);
    const targetSlug = slug;
    if (!targetSlug && comicId) {
      throw new Error(`INVALID_MANGA_ID: Komiku II requires a slug to resolve manga detail, got "${mangaId}"`);
    }

    const detail = await this.client.get<KomikuIIDetail>(
      fillSourcePath(manifest.urlPatterns.detail, { id: encodeURIComponent(targetSlug) })
    );

    if (!detail || !detail.title) {
      throw new Error(`Komiku II: Manga "${mangaId}" not found`);
    }

    return normalizeKomikuIIMangaDetail(detail);
  }

  async getChapters(mangaId: string): Promise<Chapter[]> {
    const parsed = parseKomikuIIMangaId(mangaId);
    let comicId = parsed.comicId;

    // Fallback: If only slug was provided in mangaId, resolve detail first to obtain numeric comicId
    if (!comicId) {
      const detail = await this.getDetail(mangaId);
      const reParsed = parseKomikuIIMangaId(detail.id);
      comicId = reParsed.comicId;
    }

    if (!comicId) {
      throw new Error(`INVALID_MANGA_ID: Unable to resolve numeric comicId for "${mangaId}"`);
    }

    const chapters = await this.client.get<KomikuIIChapterItem[]>(
      fillSourcePath(manifest.urlPatterns.chapters, { id: comicId })
    );

    if (!Array.isArray(chapters)) {
      return [];
    }

    const canonicalMangaId = parsed.slug ? buildKomikuIIMangaId(comicId, parsed.slug) : mangaId;

    return chapters.map((c) => normalizeKomikuIIChapter(c, comicId!, canonicalMangaId));
  }

  async getPages(chapterId: string): Promise<ChapterPages> {
    const { comicId, chapterId: cId } = parseKomikuIIChapterId(chapterId);

    const res = await this.client.get<KomikuIIChapterPagesResponse>(
      fillSourcePath(manifest.urlPatterns.pages, { id: comicId, chapter: cId })
    );

    if (!res || !Array.isArray(res.pages)) {
      throw new Error(`Komiku II: No pages found for chapter "${chapterId}"`);
    }

    return normalizeKomikuIIPages(res, chapterId, `${this.baseUrl}/`);
  }

  async getFilters(): Promise<FilterList> {
    try {
      const res = await this.client.get<KomikuIIFiltersResponse>("/comics/filters");

      const genres = Array.isArray(res?.genres)
        ? res.genres.map((g) => ({ id: g, name: g }))
        : [];
      const statuses = Array.isArray(res?.statuses)
        ? res.statuses.filter((s) => s !== "Semua").map((s) => ({ id: s, name: s }))
        : [];
      const formats = Array.isArray(res?.types)
        ? res.types.filter((t) => t !== "Semua").map((t) => ({ id: t, name: t }))
        : [];

      return {
        genres,
        statuses,
        formats,
        sorts: [],
      };
    } catch {
      // Resilient fallback with known categories
      return {
        genres: [
          { id: "Action", name: "Action" },
          { id: "Adventure", name: "Adventure" },
          { id: "Comedy", name: "Comedy" },
          { id: "Drama", name: "Drama" },
          { id: "Fantasy", name: "Fantasy" },
          { id: "Isekai", name: "Isekai" },
          { id: "Martial Arts", name: "Martial Arts" },
          { id: "Sci-Fi", name: "Sci-Fi" },
          { id: "Shounen", name: "Shounen" },
        ],
        statuses: [
          { id: "Ongoing", name: "Ongoing" },
          { id: "Completed", name: "Completed" },
        ],
        formats: [
          { id: "Manhwa", name: "Manhwa" },
          { id: "Manhua", name: "Manhua" },
          { id: "Manga", name: "Manga" },
        ],
        sorts: [],
      };
    }
  }
}
