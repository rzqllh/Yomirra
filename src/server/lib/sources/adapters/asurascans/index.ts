import { getGenreFilterModes, matchesGenreFilter } from "@/shared/utils/genre-filter";
import { fillSourcePath } from "@/shared/sources/source-manifest";
import { SourceError } from "../../error";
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
import { validateScopedBaseUrl } from "../base/scoped-base-url";
import {
  normalizeAsuraChapter,
  normalizeAsuraMangaDetail,
  normalizeAsuraMangaItem,
  normalizeAsuraPages,
  parseAsuraChapterId,
} from "./normalizer";
import type {
  AsuraChapterItem,
  AsuraChapterReadResponse,
  AsuraChaptersResponse,
  AsuraGenresResponse,
  AsuraSeriesDetailResponse,
  AsuraSeriesItem,
  AsuraSeriesListResponse,
} from "./types";
import { asurascansManifest } from "../../manifests/asurascans";

const manifest = asurascansManifest;

function isSeriesSlug(value: string): boolean {
  return value.length <= 240 && /^[a-z0-9_-]+$/i.test(value);
}

function hasReadableChapters(item: AsuraSeriesItem): boolean {
  return !(
    item.chapter_count === 0 &&
    (!Array.isArray(item.latest_chapters) || item.latest_chapters.length === 0)
  );
}

function filterReadableSeries(items: AsuraSeriesItem[]): AsuraSeriesItem[] {
  const readable = items.filter(hasReadableChapters);
  return readable.length > 0 ? readable : items;
}

function extractAsuraChapters(res: AsuraChaptersResponse | null | undefined): AsuraChapterItem[] {
  if (!res) return [];
  if (Array.isArray(res.data)) return res.data;
  if (res.data && typeof res.data === "object" && Array.isArray(res.data.chapters)) {
    return res.data.chapters;
  }
  if (Array.isArray(res.chapters)) return res.chapters;
  return [];
}

export class AsuraScansSource implements MangaSource {
  public readonly id = "asurascans";
  public readonly name = "Asura Scans";
  public readonly description = "Official English manhwa & manhua scans with direct JSON API";
  public readonly language = "en";
  public readonly baseUrl: string = manifest.apiBaseUrl;
  public readonly upstreamDomain: string = manifest.upstreamDomain;
  public readonly supportedLanguages = ["en"];
  public readonly version = "1.0.0";
  public readonly adapterVersion = "1.0.0";
  public readonly isEnabled = true;
  public readonly isInstalled = true;
  public readonly isNsfw = false;
  public readonly isDynamic = false;
  public readonly status = "online" as const;

  public readonly capabilities: SourceCapabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: true,
    multiLanguage: false,
    auth: false,
    related: false,
    download: true,
  };

  private client: HttpClient;

  constructor(client?: HttpClient) {
    this.client =
      client ??
      new HttpClient({
        baseUrl: this.baseUrl,
        timeoutMs: 15000,
        allowedHosts: manifest.allowedHosts,
        defaultHeaders: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept: "application/json",
        },
      });
  }

  withBaseUrl(url: string): AsuraScansSource {
    const validated = validateScopedBaseUrl(url);
    if (validated.baseUrl === this.baseUrl) return this;
    const scoped = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as AsuraScansSource;
    (scoped as { baseUrl: string }).baseUrl = validated.baseUrl;
    (scoped as { upstreamDomain: string }).upstreamDomain = validated.hostname;
    scoped.client = new HttpClient({
      baseUrl: validated.baseUrl,
      timeoutMs: 15000,
      allowedHosts: [validated.hostname],
      defaultHeaders: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "application/json",
      },
    });
    return scoped;
  }

  async getPopular(page: number): Promise<MangaPageResult> {
    const pageNum = Math.max(1, page || 1);
    const res = await this.client.get<AsuraSeriesListResponse>("/series", {
      page: pageNum,
      order: "popular",
    });

    const items = filterReadableSeries(Array.isArray(res?.data) ? res.data : []);
    const hasNextPage = Boolean(res?.meta?.has_more);

    return {
      mangas: items.map(normalizeAsuraMangaItem),
      hasNextPage,
    };
  }

  async getLatest(page: number): Promise<MangaPageResult> {
    const pageNum = Math.max(1, page || 1);
    const res = await this.client.get<AsuraSeriesListResponse>("/series", {
      page: pageNum,
      order: "update",
    });

    const items = filterReadableSeries(Array.isArray(res?.data) ? res.data : []);
    const hasNextPage = Boolean(res?.meta?.has_more);

    return {
      mangas: items.map(normalizeAsuraMangaItem),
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
        .filter((item) => item && item.toLowerCase() !== "all");

    const requestedGenres = values(filters?.["genre[]"] ?? filters?.genres);
    const { includeMode, excludeMode } = getGenreFilterModes(filters);
    const includedGenres = requestedGenres.filter((genre) => !genre.startsWith("-"));
    const excludedGenres = requestedGenres
      .filter((genre) => genre.startsWith("-"))
      .map((genre) => genre.slice(1));
    const formatFilter = filters?.["format[]"] ?? filters?.type ?? filters?.format;
    const requestedFormats = values(formatFilter).flatMap((format) => format.split(","));
    const normalizedFormats = requestedFormats.map((format) => format.trim()).filter(Boolean);
    const requestedStatuses = values(filters?.status);

    const params: Record<string, string | number | boolean | string[]> = {
      page: pageNum,
    };

    if (trimmedQuery.length > 0) params.search = trimmedQuery;
    if (includedGenres.length > 0 && (includeMode === "AND" || includedGenres.length === 1)) params.genres = includedGenres.join(",");
    if (normalizedFormats.length === 1) params.type = normalizedFormats[0];
    if (requestedStatuses.length === 1) params.status = requestedStatuses[0];

    const sortValue = filters?.sort;
    if (typeof sortValue === "string" && sortValue !== "all") {
      params.order = sortValue;
    }

    const res = await this.client.get<AsuraSeriesListResponse>("/series", params);
    let items = Array.isArray(res?.data) ? res.data : [];
    const partial = items.some(item =>
      (requestedGenres.length > 0 && !Array.isArray(item.genres)) ||
      (normalizedFormats.length > 0 && !item.type) ||
      (requestedStatuses.length > 0 && !item.status)
    );

    const normalize = (value?: string) => value?.trim().toLowerCase() ?? "";
    if (includedGenres.length > 0 || excludedGenres.length > 0) {
      const required = includedGenres.map(normalize).filter(Boolean);
      const excluded = excludedGenres.map(normalize).filter(Boolean);
      items = items.filter((item) => {
        const itemGenres = item.genres
          ?.flatMap((genre) => [normalize(genre.slug), normalize(genre.name)])
          .filter(Boolean);
        return matchesGenreFilter(itemGenres, required, excluded, includeMode, excludeMode);
      });
    }
    if (normalizedFormats.length > 0) {
      const allowed = new Set(normalizedFormats.map(normalize).filter(Boolean));
      items = items.filter((item) => {
        const itemFormat = normalize(item.type);
        return Boolean(itemFormat && allowed.has(itemFormat));
      });
    }
    if (requestedStatuses.length > 0) {
      const allowed = new Set(requestedStatuses.map(normalize).filter(Boolean));
      items = items.filter((item) => {
        const itemStatus = normalize(item.status);
        return Boolean(itemStatus && allowed.has(itemStatus));
      });
    }

    return {
      mangas: items.map(normalizeAsuraMangaItem),
      hasNextPage: Boolean(res?.meta?.has_more),
      ...(partial ? { partial: true } : {}),
    };
  }

  async getDetail(mangaId: string): Promise<MangaDetail> {
    const slug = mangaId?.trim() ?? "";
    if (!isSeriesSlug(slug)) {
      throw new SourceError("INVALID_MANGA_ID: Asura Scans requires a series slug", {
        code: "CONTENT_NOT_FOUND", sourceId: this.id, statusCode: 404,
      });
    }

    const res = await this.client.get<AsuraSeriesDetailResponse>(
      fillSourcePath(manifest.urlPatterns.detail, { id: encodeURIComponent(slug) })
    );

    const wrappedData = res?.data;
    const nestedSeries =
      wrappedData && typeof wrappedData === "object" && "series" in wrappedData
        ? wrappedData.series
        : wrappedData && typeof wrappedData === "object" && "title" in wrappedData
          ? (wrappedData as AsuraSeriesItem)
          : undefined;
    const series = res?.series ?? nestedSeries;

    if (!series || typeof series.title !== "string" || !series.title.trim() || series.slug !== slug) {
      throw new SourceError("Asura Scans returned an invalid series detail response", {
        code: "SCHEMA_CHANGED",
        sourceId: this.id,
        stage: "detail",
        statusCode: 502,
      });
    }

    return normalizeAsuraMangaDetail(series);
  }

  async getChapters(mangaId: string): Promise<Chapter[]> {
    const slug = mangaId?.trim() ?? "";
    if (!isSeriesSlug(slug)) {
      throw new SourceError("INVALID_MANGA_ID: Asura Scans requires a series slug", {
        code: "CONTENT_NOT_FOUND", sourceId: this.id, statusCode: 404,
      });
    }

    const res = await this.client.get<AsuraChaptersResponse>(
      fillSourcePath(manifest.urlPatterns.chapters, { id: encodeURIComponent(slug) })
    );

    const chapters = extractAsuraChapters(res);
    return chapters.map((c) => normalizeAsuraChapter(c, slug));
  }

  async getPages(chapterId: string): Promise<ChapterPages> {
    const { seriesSlug, chapterParam } = parseAsuraChapterId(chapterId);

    if (!isSeriesSlug(seriesSlug) || !/^[a-z0-9_-][a-z0-9._-]{0,239}$/i.test(chapterParam)) {
      throw new SourceError("INVALID_CHAPTER_ID: Asura Scans requires a series slug and chapter", {
        code: "CONTENT_NOT_FOUND", sourceId: this.id, statusCode: 404,
      });
    }

    const res = await this.client.get<AsuraChapterReadResponse>(
      fillSourcePath(manifest.urlPatterns.pages, {
        id: encodeURIComponent(seriesSlug),
        chapter: encodeURIComponent(chapterParam),
      })
    );

    if (!res || !res.data) {
      throw new Error(`Asura Scans: No chapter data found for "${chapterId}"`);
    }

    // Normalizer enforces locked content boundary: locked chapter returns pages: []
    return normalizeAsuraPages(res, chapterId);
  }

  async getFilters(): Promise<FilterList> {
    let genres: { id: string; name: string }[] = [];
    try {
      const res = await this.client.get<AsuraGenresResponse>("/genres");
      if (Array.isArray(res?.data)) {
        genres = res.data.map((g) => ({
          id: g.slug,
          name: g.name,
        }));
      }
    } catch {
      // Fallback if genres endpoint temporarily fails
      genres = [];
    }

    return {
      genres,
      formats: [
        { id: "all", name: "All Types" },
        { id: "manhwa", name: "Manhwa" },
        { id: "manga", name: "Manga" },
        { id: "manhua", name: "Manhua" },
      ],
      statuses: [
        { id: "all", name: "All Status" },
        { id: "ongoing", name: "Ongoing" },
        { id: "completed", name: "Completed" },
        { id: "hiatus", name: "Hiatus" },
      ],
      sorts: [
        { id: "popular", name: "Popular" },
        { id: "update", name: "Latest Update" },
      ],
    };
  }
}
