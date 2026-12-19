import { getGenreFilterModes, matchesGenreFilter } from "@/shared/utils/genre-filter";
import { fillSourcePath } from "@/shared/sources/source-manifest";
import type {
  Chapter,
  ChapterPages,
  MangaDetail,
  MangaPageResult,
  MangaSource,
  FilterList,
} from "@/shared/sources/source-types";
import { HttpClient } from "../base/http-client";
import { shinigamiManifest } from "../../manifests/shinigami";
import {
  normalizeChapter,
  normalizeMangaDetail,
  normalizeMangaItem,
  normalizeShinigamiStatus,
} from "./normalizer";
import type {
  ShinigamiChapterListResponse,
  ShinigamiChapterPagesResponse,
  ShinigamiMangaDetailResponse,
  ShinigamiMangaListResponse,
} from "./types";

function hasNext(meta?: ShinigamiMangaListResponse["meta"]): boolean {
  if (typeof meta?.has_next === "boolean") return meta.has_next;
  return typeof meta?.page === "number" && typeof meta?.total_page === "number"
    ? meta.page < meta.total_page
    : false;
}

const CHAPTER_PAGE_SIZE = 100;
const manifest = shinigamiManifest;
const listPath = manifest.urlPatterns.popular;

type ShinigamiTaxonomyResponse = {
  data?: Array<{ slug: string; name: string }>;
  meta?: ShinigamiMangaListResponse["meta"];
};

export class ShinigamiSource implements MangaSource {
  public readonly id = "shinigami";
  public readonly name = "Shinigami";
  public readonly description = "Indonesian translation source for manga and manhwa.";
  public readonly language = "id";
  public readonly baseUrl = manifest.baseUrl;
  public readonly healthCheckUrl = manifest.healthCheckUrl;
  public readonly upstreamDomain = manifest.upstreamDomain;
  public readonly supportedLanguages = ["id"];
  public readonly version = "1.0.0";
  public readonly adapterVersion = "1.1.0";
  public readonly icon = "https://s1.shinigami.mx/apple-touch-icon.png";
  public readonly isEnabled = true;
  public readonly isInstalled = true;
  public readonly status = "online" as const;
  public readonly isNsfw = false;
  public readonly isDynamic = false;
  public readonly capabilities = {
    popular: true,
    latest: true,
    search: true,
    detail: true,
    chapters: true,
    pages: true,
    filters: true,
  };

  private getRandomUA() {
    const uas = [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.2; rv:121.0) Gecko/20100101 Firefox/121.0",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36 Edg/121.0.0.0"
    ];
    return uas[Math.floor(Math.random() * uas.length)];
  }

  private apiBaseUrl = manifest.apiBaseUrl;
  private client: HttpClient;

  constructor(apiBaseUrl?: string, client?: HttpClient) {
    if (apiBaseUrl) {
      this.apiBaseUrl = apiBaseUrl.replace(/\/+$/, "");
    }
    this.client = client ?? new HttpClient({
      baseUrl: this.apiBaseUrl,
      timeoutMs: 15000,
      allowedHosts: manifest.allowedHosts,
      defaultHeaders: {
        "User-Agent": this.getRandomUA(),
        ...manifest.headers,
      },
    });
  }

  setApiBaseUrl(url: string): void {
    this.apiBaseUrl = url.replace(/\/+$/, "");
    this.client = new HttpClient({
      baseUrl: this.apiBaseUrl,
      timeoutMs: 15000,
      allowedHosts: manifest.allowedHosts,
      defaultHeaders: {
        "User-Agent": this.getRandomUA(),
        ...manifest.headers,
      },
    });
  }


  /** One-title functional probe instead of a 24-title catalog request. */
  async getHealthSample(): Promise<MangaPageResult> {
    const res = await this.client.get<ShinigamiMangaListResponse>(listPath, {
      offset: 0,
      limit: 1,
      sort: "popularity",
    });
    const items = Array.isArray(res?.data) ? res.data : [];
    return {
      mangas: items.map(normalizeMangaItem),
      hasNextPage: hasNext(res?.meta),
    };
  }

  async getPopular(page: number): Promise<MangaPageResult> {
    const res = await this.client.get<ShinigamiMangaListResponse>(listPath, {
      offset: (Math.max(1, page) - 1) * 24,
      limit: 24,
      sort: "popularity",
    });

    const items = Array.isArray(res?.data) ? res.data : [];
    return {
      mangas: items.map(normalizeMangaItem),
      hasNextPage: hasNext(res?.meta),
    };
  }

  async getLatest(page: number): Promise<MangaPageResult> {
    const res = await this.client.get<ShinigamiMangaListResponse>(listPath, {
      offset: (Math.max(1, page) - 1) * 24,
      limit: 24,
      sort: "latest",
    });

    const latestItems = Array.isArray(res?.data) ? res.data : [];
    return {
      mangas: latestItems.map(normalizeMangaItem),
      hasNextPage: hasNext(res?.meta),
    };
  }

  async search(query: string, page: number, filters?: Record<string, string | string[]>): Promise<MangaPageResult> {
    let cleanQuery = query || "";
    const extractedGenres: string[] = [];

    if (cleanQuery) {
      // Extract tags:"Genre Name" or tags:GenreName or -tags:"Genre Name" or -tags:GenreName
      const tagRegex = /(-?)tags?:(?:"([^"]+)"|([^\s]+))/gi;
      let match;
      while ((match = tagRegex.exec(cleanQuery)) !== null) {
        const isNegative = match[1] === '-';
        const tagValue = (match[2] || match[3]).toLowerCase().replace(/\s+/g, '-');
        extractedGenres.push(isNegative ? `-${tagValue}` : tagValue);
      }
      cleanQuery = cleanQuery.replace(tagRegex, '').trim();
    }

    const params: Record<string, string | string[] | number> = {
      offset: (Math.max(1, page) - 1) * 24,
      limit: 24,
    };
    if (cleanQuery) params.q = cleanQuery;
    
    let excludedGenres: string[] = [];
    const { includeMode, excludeMode } = getGenreFilterModes(filters);

    const genreFilter: string[] = [...extractedGenres];
    const formatFilter = filters?.["format[]"] ?? filters?.format;
    const filterValues = (filter?: string | string[]) =>
      (Array.isArray(filter) ? filter : [filter ?? ""])
        .flatMap((value) => value.split(","))
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean);
    const formats = filterValues(formatFilter);
    if (formats.length > 0) params.format = [...new Set(formats)].join(",");

    const statuses = new Set<string>(
      filterValues(filters?.status).filter(
        (status) => status === "ongoing" || status === "completed" || status === "hiatus",
      ),
    );
    if (statuses.size === 1) params.status = [...statuses][0];

    if (filters) {
      Object.entries(filters).forEach(([k, v]) => {
        if (k === "genre[]") {
          const items = Array.isArray(v) ? v : [v];
          const normalized = items.map(g => g.toLowerCase().replace(/\s+/g, '-'));
          genreFilter.push(...normalized);
        } else if (k === "format[]" || k === "format" || k === "status" || k === "genreIncludeMode" || k === "genreExcludeMode") {
          return;
        } else if (k === "sort") {
          // Map global "popular" to Shinigami's "popularity"
          const sortVal = Array.isArray(v) ? v[0] : v;
          params[k] = sortVal === "popular" ? "popularity" : sortVal;
        } else {
          params[k] = Array.isArray(v) ? v.join(",") : v;
        }
      });
    }

    const included = genreFilter.filter((item) => !item.startsWith("-")).filter(Boolean);
    excludedGenres = genreFilter
      .filter((item) => item.startsWith("-"))
      .map((item) => item.slice(1).trim())
      .filter(Boolean);
    
    // Native AND is already supported. OR across multiple tags uses the
    // existing page boundary and verified listing taxonomy instead.
    if (included.length > 0 && (includeMode === "AND" || included.length === 1)) {
      params["genre"] = included.join(",");
      if (included.length > 1) {
        params["genre_condition"] = "and";
      }
    }

    const res = await this.client.get<ShinigamiMangaListResponse>(listPath, params);
    
    let filteredData = Array.isArray(res?.data) ? res.data : [];
    const partial = filteredData.some(manga =>
      ((included.length > 0 || excludedGenres.length > 0) && !Array.isArray(manga.taxonomy?.Genre)) ||
      (statuses.size > 1 && manga.status == null)
    );
    if (statuses.size > 1) {
      // Shinigami applies a single status upstream. Keep its original page boundary.
      filteredData = filteredData.filter((manga) => {
        const raw = String(manga.status ?? "").trim().toLowerCase();
        if (raw === "3" || raw === "hiatus") return statuses.has("hiatus");
        const status = raw === "1" || raw === "2" ? Number(raw) : raw;
        return statuses.has(normalizeShinigamiStatus(status).toLowerCase());
      });
    }
    if (included.length > 0 || excludedGenres.length > 0) {
      filteredData = filteredData.filter((manga) => {
        const mangaGenres = Array.isArray(manga.taxonomy?.Genre)
          ? manga.taxonomy.Genre.flatMap((g) => [g.slug, g.name])
              .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
              .map((value) => value.trim().toLowerCase().replace(/\s+/g, "-"))
          : undefined;
        return matchesGenreFilter(mangaGenres, included, excludedGenres, includeMode, excludeMode);
      });
    }

    return {
      mangas: filteredData.map(normalizeMangaItem),
      hasNextPage: hasNext(res?.meta),
      ...(partial ? { partial: true } : {}),
    };
  }

  async getDetail(mangaId: string): Promise<MangaDetail> {
    const res = await this.client.get<ShinigamiMangaDetailResponse>(
      fillSourcePath(manifest.urlPatterns.detail, { id: mangaId })
    );
    if (!res?.data) {
      throw new Error(`Shinigami detail returned empty response for ${mangaId}`);
    }
    return normalizeMangaDetail({ ...res.data, manga_id: res.data.manga_id || mangaId });
  }

  async getChapters(mangaId: string): Promise<Chapter[]> {
    const all: Chapter[] = [];
    const visited = new Set<string>();
    let cursor: string | undefined;
    // Bound enumeration to prevent a broken cursor from creating unbounded upstream traffic.
    for (let batch = 0; batch < 60; batch++) {
      const res = await this.client.get<ShinigamiChapterListResponse>(
        fillSourcePath(manifest.urlPatterns.chapters, { id: mangaId }),
        cursor ? { limit: CHAPTER_PAGE_SIZE, cursor } : { limit: CHAPTER_PAGE_SIZE }
      );
      const chapters = Array.isArray(res?.data) ? res.data : [];
      all.push(...chapters.map(c => normalizeChapter(c, mangaId)));
      if (!res?.meta?.has_next) return all;
      const next = res.meta.next_cursor?.trim();
      if (!next || visited.has(next)) {
        throw new Error("Shinigami chapter cursor is missing or repeated");
      }
      visited.add(next);
      cursor = next;
    }
    throw new Error("Shinigami chapter pagination exceeded safe request budget");
  }

  async getPages(chapterId: string): Promise<ChapterPages> {
    const res = await this.client.get<ShinigamiChapterPagesResponse>(
      fillSourcePath(manifest.urlPatterns.pages, { id: chapterId })
    );
    const data = res?.data;
    const filenames: string[] = Array.isArray(data?.chapter?.data) ? data.chapter.data : [];

    return {
      chapterId,
      pages: filenames.map((filename, index) => ({
        index,
        url: `${data.base_url}${data.chapter.path}${filename}`,
        referer: manifest.baseUrl,
      })),
    };
  }

  private async getTaxonomy(type: "genre" | "format") {
    const limit = 100;
    const options = new Map<string, string>();
    for (let offset = 0; offset < 1000; offset += limit) {
      const response = await this.client.get<ShinigamiTaxonomyResponse>("/v1/taxonomy/list", {
        type,
        limit,
        offset,
      });
      if (!Array.isArray(response?.data)) {
        throw new Error(`Shinigami returned invalid ${type} taxonomy`);
      }
      for (const term of response.data) {
        if (term?.slug && term.name) options.set(term.slug, term.name);
      }
      if (!hasNext(response.meta)) {
        return [...options].map(([id, name]) => ({ id, name }));
      }
    }
    throw new Error(`Shinigami ${type} taxonomy exceeded request budget`);
  }

  async getFilters(): Promise<FilterList> {
    const [genres, formats] = await Promise.all([
      this.getTaxonomy("genre"),
      this.getTaxonomy("format"),
    ]);
    return {
      genres,
      formats,
      statuses: [
        { id: "ongoing", name: "Ongoing" },
        { id: "completed", name: "Completed" },
        { id: "hiatus", name: "Hiatus" }
      ],
      sorts: [
        { id: "popular", name: "Populer" },
        { id: "latest", name: "Terbaru" },
        { id: "rating", name: "Rating Tertinggi" }
      ]
    };
  }
}
