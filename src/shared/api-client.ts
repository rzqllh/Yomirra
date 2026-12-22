import type { MangaDetail, MangaPageResult, Chapter, ChapterPages, MangaItem, SourceMetadata, FilterList } from "@/shared/sources/source-types";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import type { ResolvedSearchTag, SearchCatalogCandidate } from "@/shared/lib/search-intelligence";
import type { AliasSearchResult, AliasTrigger, GlobalSearchResponse, PlotSearchResult, SearchScope, VibeSearchResult } from "@/shared/types/search";
import type { RadarPage } from "@/shared/lib/reader-radar";
import type { EditorialShelf } from "@/shared/types/editorial";
import type { FolderRequest, FolderResult } from "@/shared/lib/folder-suggestions";
import type { LibraryMapping } from "@/shared/lib/library/hygiene";
import type { SiteConfig } from "@/shared/types/site-config";
import type {
  CatalogEmptyReason,
  CatalogFacets,
  CatalogQueryItem,
  CatalogQueryRequest,
  CatalogQueryResult,
  CatalogSort,
} from "@/shared/catalog/catalog-query-engine";
import type { UnifiedCatalogMode } from "@/shared/catalog/discovery-adapter";
import type { CatalogCoverageSummary } from "@/shared/catalog/project-catalog-item";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourceQualityStore } from "@/shared/store/source-quality-store";

export interface PublicSiteConfigResponse {
  announcement: SiteConfig["announcement"];
  maintenanceMode: Pick<SiteConfig["maintenanceMode"], "enabled" | "message">;
  spotlight: SiteConfig["spotlight"];
  features: SiteConfig["features"];
  updatedAt: string;
  unifiedCatalogMode?: UnifiedCatalogMode;
}

export interface UnifiedCatalogApiResponse {
  mode: UnifiedCatalogMode;
  enabled: boolean;
  available?: boolean;
  reason?: string;
  source?: string;
  snapshotId?: string;
  items: CatalogQueryItem[];
  facets: CatalogFacets;
  page?: number;
  pageSize?: number;
  totalMatched: number;
  hasNextPage: boolean;
  degradedSources?: string[];
  emptyReason: CatalogEmptyReason | null;
  coverage?: CatalogCoverageSummary;
  appliedQuery?: CatalogQueryResult["appliedQuery"];
  intent?: {
    applied: boolean;
    parser: string;
    residualQuery: string;
    extractedGenres: string[];
    excludedGenres: string[];
    extractedFormats: string[];
    extractedStatuses: string[];
    sortHint?: CatalogSort;
    confidence: string;
    matchedSignals: string[];
  };
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly retryAfterSeconds?: number,
    readonly catalogReason?: string,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export type { GlobalSearchResponse };

export interface SearchResponse {
  sourceId: string;
  query: string;
  page: number;
  results: MangaItem[];
  hasNextPage?: boolean;
  partial?: boolean;
}

interface CatalogRequestOptions {
  /** Pass null for a registered provider. Omitting this uses the browser registry. */
  manifestUrl?: string | null;
}

export interface ApiClientReadPreferences {
  hideNsfw: boolean;
  showNonExplicit?: boolean;
  preferredLanguages: string[];
  dataSaver: boolean;
}

export type ApiClientPreferencesProvider = () => ApiClientReadPreferences;
export type ApiClientManifestUrlProvider = (sourceId: string) => string | undefined;

export interface SourceHealthSummary {
  status: NonNullable<SourceMetadata["status"]>;
  latency: string;
  uptime: string;
  message: string;
  checkedAt?: string;
  sampleCount?: number;
  p95Latency?: string;
  hasSufficientData?: boolean;
  coverage?: import("@/shared/sources/source-types").SourceProbeCoverage;
  evidence?: import("@/shared/sources/health-evidence").SourceHealthEvidence;
}

export interface ApiClientObserver {
  onSourceSuccess?(event: {
    sourceId: string;
    mangaId?: string;
    latencyMs: number;
    aborted: boolean;
  }): void | Promise<void>;
  onSourceError?(event: {
    sourceId: string;
    mangaId?: string;
    latencyMs: number;
    error: ApiRequestError;
  }): void | Promise<void>;
  onHealthLoaded?(data: Record<string, SourceHealthSummary>): void | Promise<void>;
  onChaptersLoaded?(event: {
    sourceId: string;
    mangaId: string;
    chapters: Chapter[];
    aborted: boolean;
  }): void | Promise<void>;
}

export interface ApiClientConfig {
  preferencesProvider?: ApiClientPreferencesProvider;
  manifestUrlProvider?: ApiClientManifestUrlProvider;
  observers?: ApiClientObserver[];
}

const DEFAULT_PREFERENCES: ApiClientReadPreferences = {
  hideNsfw: true,
  preferredLanguages: ["id"],
  dataSaver: false,
};

const UPSTREAM_OUTAGE_CODES = new Set([
  "SOURCE_DOWN",
  "DOMAIN_CHANGED",
  "ROUTE_CHANGED",
  "PARSER_BROKEN",
  "SCHEMA_CHANGED",
  "UPSTREAM_TIMEOUT",
  "UPSTREAM_BLOCKED",
  "IMAGE_CDN_FAILURE",
]);

const NON_HEALTH_EVIDENCE_CODES = new Set([
  "CONTENT_RESTRICTED",
  "MAPPING_UNAVAILABLE",
  "CHAPTER_UNAVAILABLE",
  "CONTENT_NOT_FOUND",
  "SOURCE_DISABLED",
]);

export class ApiClient {
  private preferencesProvider: ApiClientPreferencesProvider;
  private manifestUrlProvider: ApiClientManifestUrlProvider;
  private readonly observers = new Set<ApiClientObserver>();

  constructor(config: ApiClientConfig = {}) {
    this.preferencesProvider = config.preferencesProvider ?? (() => DEFAULT_PREFERENCES);
    this.manifestUrlProvider = config.manifestUrlProvider ?? (() => undefined);
    for (const observer of config.observers ?? []) {
      this.observers.add(observer);
    }
  }

  setPreferencesProvider(provider: ApiClientPreferencesProvider): void {
    this.preferencesProvider = provider;
  }

  setManifestUrlProvider(provider: ApiClientManifestUrlProvider): void {
    this.manifestUrlProvider = provider;
  }

  registerObserver(observer: ApiClientObserver): () => void {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  clearObservers(): void {
    this.observers.clear();
  }

  private getReadPreferences(): ApiClientReadPreferences {
    return this.preferencesProvider();
  }

  private async notifyObservers<K extends keyof ApiClientObserver>(
    hook: K,
    payload: Parameters<NonNullable<ApiClientObserver[K]>>[0]
  ): Promise<void> {
    if (this.observers.size === 0) return;
    const tasks: Array<Promise<unknown>> = [];
    for (const observer of this.observers) {
      const handler = observer[hook] as ((arg: unknown) => void | Promise<void>) | undefined;
      if (!handler) continue;
      try {
        const maybePromise = handler(payload);
        if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
          tasks.push(maybePromise);
        }
      } catch {
        // Observers must never break API request resolution
      }
    }
    if (tasks.length > 0) {
      await Promise.allSettled(tasks);
    }
  }

  private async fetcher<T>(url: string, options?: RequestInit): Promise<T> {
    const res = await fetch(url, options);
    if (!res.ok) {
      // A gateway can return a plain-text 429 instead of the API envelope.
      const data = await res.json().catch(() => null);
      const seconds = Number(res.headers?.get("Retry-After"));
      const code = data?.error?.code || (res.status === 429 ? "RATE_LIMITED" : "UNKNOWN");
      throw new ApiRequestError(
        data?.error?.message || `API Error: ${data?.error?.code || res.status}`,
        code,
        res.status,
        Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
      );
    }
    const data = await res.json();
    return data.data;
  }

  private async fetchDirectJson<T>(url: string, options?: RequestInit): Promise<T> {
    const res = await fetch(url, options);
    const data = await res.json();
    if (!res.ok) {
      if (data?.error) {
        throw new ApiRequestError(
          data.error.message || `API Error: ${data.error.code}`,
          data.error.code || "UNKNOWN",
          res.status,
          undefined,
          data.error.code === "CATALOG_UNAVAILABLE" && typeof data.reason === "string"
            ? data.reason : undefined,
        );
      }
      throw new Error(`API Error: ${res.status}`);
    }
    return data as T;
  }

  private async fetchSource<T>(
    sourceId: string,
    url: string,
    options?: RequestInit,
    mangaId?: string
  ): Promise<T> {
    const start = performance.now();
    try {
      const result = await this.fetcher<T>(url, options);
      const latencyMs = performance.now() - start;
      await this.notifyObservers("onSourceSuccess", {
        sourceId,
        mangaId,
        latencyMs,
        aborted: Boolean(options?.signal?.aborted),
      });
      return result;
    } catch (error: unknown) {
      // Local transport failures and client-side 4xx responses are not evidence of source health.
      // A weak signal must not mark an upstream source as degraded/offline in the UI.
      const errObj = error as { name?: string; code?: string } | null;
      if (
        errObj?.name === "AbortError" ||
        options?.signal?.aborted ||
        error instanceof TypeError ||
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) ||
        (typeof errObj?.code === "string" && NON_HEALTH_EVIDENCE_CODES.has(errObj.code))
      ) {
        throw error;
      }
      // Unknown application errors and Redis failures are not upstream evidence.
      if (error instanceof ApiRequestError && UPSTREAM_OUTAGE_CODES.has(error.code)) {
        await this.notifyObservers("onSourceError", {
          sourceId,
          mangaId,
          latencyMs: performance.now() - start,
          error,
        });
      }
      throw error;
    }
  }

  getSources() {
    return this.fetcher<SourceMetadata[]>("/api/sources");
  }

  getSiteConfig(options?: { signal?: AbortSignal }): Promise<PublicSiteConfigResponse> {
    return this.fetchDirectJson<PublicSiteConfigResponse>("/api/site/config", {
      signal: options?.signal,
    });
  }

  queryUnifiedCatalog(
    request: CatalogQueryRequest = {},
    options?: { signal?: AbortSignal }
  ): Promise<UnifiedCatalogApiResponse> {
    const params = new URLSearchParams();
    if (request.q?.trim()) params.set("q", request.q.trim());
    if (request.page !== undefined) params.set("page", String(request.page));
    if (request.pageSize !== undefined) params.set("pageSize", String(request.pageSize));
    if (request.sort) params.set("sort", request.sort);
    if (request.genreMode) params.set("genreMode", request.genreMode);
    if (request.genreExcludeMode) params.set("genreExcludeMode", request.genreExcludeMode);
    if (request.surface) params.set("surface", request.surface);
    if (request.onlyAvailable !== undefined) {
      params.set("onlyAvailable", String(request.onlyAvailable));
    }

    const hideNsfw = request.hideNsfw ?? this.getReadPreferences().hideNsfw !== false;
    params.set("hideNsfw", String(hideNsfw));
    if (this.getReadPreferences().showNonExplicit) params.set("showNonExplicit", "true");

    if (request.sources?.length) params.set("sources", request.sources.join(","));
    if (request.genres?.length) params.set("genres", request.genres.join(","));
    if (request.excludedGenres?.length) {
      params.set("excludedGenres", request.excludedGenres.join(","));
    }
    if (request.formats?.length) params.set("formats", request.formats.join(","));
    if (request.statuses?.length) params.set("statuses", request.statuses.join(","));
    if (request.languages?.length) params.set("languages", request.languages.join(","));

    const qs = params.toString();
    return this.fetchDirectJson<UnifiedCatalogApiResponse>(
      qs ? `/api/catalog/query?${qs}` : "/api/catalog/query",
      { signal: options?.signal }
    );
  }

  async getHealth(signal?: AbortSignal) {
    const data = await this.fetcher<Record<string, SourceHealthSummary>>("/api/sources/health", { signal });
    if (data && typeof data === "object") {
      await this.notifyObservers("onHealthLoaded", data);
    }
    return data;
  }

  private appendManifest(url: string, sourceId: string, manifestUrl?: string | null): string {
    url = this.appendReadPreferences(url);
    const resolvedManifestUrl =
      manifestUrl === undefined ? this.manifestUrlProvider(sourceId) : manifestUrl;
    if (resolvedManifestUrl) {
      const sep = url.includes("?") ? "&" : "?";
      return `${url}${sep}manifestUrl=${encodeURIComponent(resolvedManifestUrl)}`;
    }
    return url;
  }

  private appendReadPreferences(url: string): string {
    const [path, query] = url.split("?");
    const params = new URLSearchParams(query);
    const settings = this.getReadPreferences();
    if (!params.has("hideNsfw")) params.set("hideNsfw", String(settings.hideNsfw !== false));
    if (settings.showNonExplicit) params.set("showNonExplicit", "true");
    params.set("languages", settings.preferredLanguages.join(","));
    params.set("dataSaver", String(settings.dataSaver));
    return `${path}?${params}`;
  }

  getFilters(sourceId: string) {
    return this.fetchSource<FilterList>(
      sourceId,
      this.appendManifest(`/api/sources/${sourceId}/filters`, sourceId)
    );
  }

  getPopular(sourceId: string, page: number = 1, options?: CatalogRequestOptions) {
    return this.fetchSource<MangaPageResult>(
      sourceId,
      this.appendManifest(`/api/sources/${sourceId}/popular?page=${page}`, sourceId, options?.manifestUrl)
    );
  }

  getLatest(sourceId: string, page: number = 1, options?: CatalogRequestOptions) {
    return this.fetchSource<MangaPageResult>(
      sourceId,
      this.appendManifest(`/api/sources/${sourceId}/latest?page=${page}`, sourceId, options?.manifestUrl)
    );
  }

  search(
    sourceId: string,
    query: string,
    page: number = 1,
    filters?: Record<string, string | string[]>,
    isNsfwFiltered?: boolean,
    options?: { signal?: AbortSignal }
  ) {
    const hideNsfw = isNsfwFiltered ?? this.getReadPreferences().hideNsfw;
    let url = `/api/sources/${sourceId}/search?q=${encodeURIComponent(query)}&page=${page}&hideNsfw=${hideNsfw}`;

    const finalFilters = { ...filters };

    if (Object.keys(finalFilters).length > 0) {
      const sp = new URLSearchParams();
      Object.entries(finalFilters).forEach(([k, v]) => {
        if (Array.isArray(v)) {
          v.forEach((val) => sp.append(k, val));
        } else if (v !== undefined) {
          sp.set(k, v);
        }
      });
      url += `&${sp.toString()}`;
    }

    url = this.appendManifest(url, sourceId);

    return this.fetchSource<{mangas?: MangaItem[], results?: MangaItem[], hasNextPage?: boolean, partial?: boolean}>(sourceId, url, { signal: options?.signal }).then(data => ({
      sourceId,
      query,
      page,
      results: data.mangas || data.results || [],
      hasNextPage: data.hasNextPage,
      ...(data.partial ? { partial: true } : {}),
    })) as Promise<SearchResponse>;
  }

  searchGlobal(
    query: string,
    sourceIds: string[],
    page: number = 1,
    isNsfwFiltered?: boolean,
    filters?: Record<string, string | string[]>,
    options?: {
      signal?: AbortSignal;
      filtersBySource?: Record<string, Record<string, string | string[]>>;
    }
  ) {
    const hideNsfw = isNsfwFiltered ?? this.getReadPreferences().hideNsfw;
    let url = `/api/sources/search?q=${encodeURIComponent(query)}&sources=${sourceIds.join(",")}&page=${page}&hideNsfw=${hideNsfw}`;

    const finalFilters = { ...filters };

    if (Object.keys(finalFilters).length > 0) {
      const sp = new URLSearchParams();
      Object.entries(finalFilters).forEach(([k, v]) => {
        if (Array.isArray(v)) {
          v.forEach((val) => sp.append(k, val));
        } else if (v !== undefined) {
          sp.set(k, v);
        }
      });
      url += `&${sp.toString()}`;
    }
    if (options?.filtersBySource && Object.keys(options.filtersBySource).length > 0) {
      url += `&filtersBySource=${encodeURIComponent(JSON.stringify(options.filtersBySource))}`;
    }

    return this.fetcher<GlobalSearchResponse>(this.appendReadPreferences(url), {
      signal: options?.signal,
    });
  }

  libraryMappings(refs: { sourceId: string; mangaId: string }[], signal: AbortSignal) {
    return this.fetcher<LibraryMapping[]>("/api/library/mappings", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(refs), signal,
    });
  }

  suggestFolder(batch: FolderRequest, signal: AbortSignal) {
    return this.fetcher<FolderResult>("/api/ai/folder-suggest", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch), signal,
    });
  }

  getEditorialShelves(sourceId: string, signal: AbortSignal) {
    const params = new URLSearchParams({ source: sourceId });
    return this.fetcher<EditorialShelf[]>(this.appendReadPreferences("/api/explore/shelves?" + params), { signal });
  }

  getReaderRadar(sourceId: string, chips: string[], page: number, signal: AbortSignal) {
    const params = new URLSearchParams({ source: sourceId, page: String(page) });
    for (const chip of chips) params.append("chip", chip);
    return this.fetcher<RadarPage>(this.appendReadPreferences("/api/explore/radar?" + params), { signal });
  }

  searchVibe(query: string, scope: SearchScope, signal: AbortSignal) {
    return this.fetcher<VibeSearchResult>(this.appendReadPreferences("/api/search/vibe"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, ...scope }), signal,
    });
  }

  searchPlot(query: string, scope: SearchScope, signal: AbortSignal) {
    return this.fetcher<PlotSearchResult>(this.appendReadPreferences("/api/search/plot-detective"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, ...scope }), signal,
    });
  }

  resolveAlias(query: string, sourceIds: string[], trigger: AliasTrigger) {
    return this.fetcher<AliasSearchResult>(this.appendReadPreferences("/api/search/resolve-alias"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, sourceIds, trigger }),
    });
  }

  rankSearchIntelligence(
    query: string,
    tags: ResolvedSearchTag[],
    candidates: SearchCatalogCandidate[]
  ) {
    return this.fetcher<{
      semanticAvailable: boolean;
      scores: Record<string, number>;
      catalogMatches: SearchCatalogCandidate[];
      metadataWorks?: import("@/shared/lib/metadata-catalog").MetadataWork[];
      metadataDiscovery?: import("@/shared/lib/metadata-catalog").MetadataWork[];
    }>(this.appendReadPreferences("/api/search/intelligence"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, tags, candidates }),
    });
  }

  getRelatedTitles(
    target: {
      canonicalKey?: string;
      sourceId: string;
      mangaId: string;
      title: string;
      coverUrl?: string;
      originalTitle?: string;
      alternativeTitles?: string[];
      author?: string;
      description?: string;
      genres?: string[];
      format?: string;
      status?: string;
    },
    limit = 8
  ) {
    const canonicalKey =
      target.canonicalKey ||
      `${target.sourceId}::${target.mangaId}::${encodeURIComponent(target.title)}`;
    return this.fetcher<SearchCatalogCandidate[]>(this.appendReadPreferences("/api/search/related"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: { ...target, canonicalKey }, limit }),
    });
  }

  getDetail(sourceId: string, mangaId: string, options?: RequestInit) {
    return this.fetchSource<MangaDetail>(
      sourceId,
      this.appendManifest(`/api/sources/${sourceId}/manga/${encodeURIComponent(mangaId)}`, sourceId),
      options,
      mangaId
    );
  }

  async getChapters(sourceId: string, mangaId: string, options?: RequestInit) {
    const chapters = await this.fetchSource<Chapter[]>(
      sourceId,
      this.appendManifest(
        `/api/sources/${sourceId}/manga/${encodeURIComponent(mangaId)}/chapters`,
        sourceId
      ),
      options,
      mangaId
    );
    await this.notifyObservers("onChaptersLoaded", {
      sourceId,
      mangaId,
      chapters,
      aborted: Boolean(options?.signal?.aborted),
    });
    return chapters;
  }

  pagesQuery(sourceId: string, mangaId: string, chapterId: string) {
    const url = this.appendManifest(
      `/api/sources/${sourceId}/manga/${encodeURIComponent(mangaId)}/chapters/${encodeURIComponent(chapterId)}/pages`,
      sourceId
    );

    return {
      queryKey: ["pages", url] as const,
      queryFn: (context?: { signal: AbortSignal }) =>
        this.fetchSource<ChapterPages>(sourceId, url, context ? { signal: context.signal } : undefined, mangaId),
    };
  }

  async toggleHistory(sourceId: string, mangaId: string): Promise<{ added: boolean }> {
    return this.fetcher<{ added: boolean }>(`/api/history`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceId, mangaId }),
    });
  }

  private ratingBatch: {
    title: string;
    resolve: (val: { score?: number }) => void;
    reject: (err: unknown) => void;
  }[] = [];
  private ratingTimeout: NodeJS.Timeout | null = null;

  async getRatingScore(title: string): Promise<{ score?: number }> {
    return new Promise((resolve, reject) => {
      this.ratingBatch.push({ title, resolve, reject });

      if (!this.ratingTimeout) {
        this.ratingTimeout = setTimeout(async () => {
          const currentBatch = [...this.ratingBatch];
          this.ratingBatch = [];
          this.ratingTimeout = null;

          try {
            const titles = Array.from(new Set(currentBatch.map((b) => b.title))).filter(Boolean);
            if (titles.length === 0) {
              currentBatch.forEach((b) => b.resolve({ score: undefined }));
              return;
            }

            const res: Record<string, number | undefined> = Object.create(null);
            for (let i = 0; i < titles.length; i += 20) {
              const chunk = titles.slice(i, i + 20);
              const payload = await this.fetcher<
                { data?: Record<string, number | undefined> } | Record<string, number | undefined>
              >(`/api/metadata/rating-batch`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ titles: chunk }),
              });
              const scores =
                payload && typeof payload === "object" && "data" in payload && payload.data
                  ? payload.data
                  : (payload as Record<string, number | undefined>) || {};
              Object.assign(res, scores);
            }

            currentBatch.forEach((b) => {
              b.resolve({ score: res[b.title] });
            });
          } catch (e) {
            currentBatch.forEach((b) => b.reject(e));
          }
        }, 50); // Accumulate calls for 50ms
      }
    });
  }
}

export function createApiClient(config?: ApiClientConfig): ApiClient {
  return new ApiClient(config);
}

export function createDefaultStoreObserver(): ApiClientObserver {
  return {
    async onSourceSuccess({ sourceId, mangaId, latencyMs, aborted }) {
      const { useSourceHealthStore } = await import("@/shared/store/source-health-store");
      useSourceHealthStore.getState().recordSuccess(sourceId, latencyMs);
      if (!aborted) {
        useSourceQualityStore.getState().record(sourceId, mangaId, {
          kind: "api",
          ok: true,
          ms: latencyMs,
          at: Date.now(),
          key: `${Date.now()}:${Math.random()}`,
        });
      }
    },
    async onSourceError({ sourceId, mangaId, latencyMs, error }) {
      const { useSourceHealthStore } = await import("@/shared/store/source-health-store");
      useSourceHealthStore.getState().recordError(sourceId, error);
      useSourceQualityStore.getState().record(sourceId, mangaId, {
        kind: "api",
        ok: false,
        ms: latencyMs,
        at: Date.now(),
        key: `${Date.now()}:${Math.random()}`,
      });
    },
    onHealthLoaded(data) {
      useSourceQualityStore.getState().recordShared(data);
    },
    onChaptersLoaded({ sourceId, mangaId, chapters, aborted }) {
      if (!aborted) {
        useSourceQualityStore.getState().recordChapters(sourceId, mangaId, chapters);
      }
    },
  };
}

export function registerDefaultApiClientBindings(client: ApiClient): () => void {
  client.setPreferencesProvider(() => {
    const settings = useSettingsStore.getState();
    return {
      hideNsfw: settings.hideNsfw !== false,
      showNonExplicit: settings.showNonExplicit,
      preferredLanguages: settings.preferredLanguages,
      dataSaver: settings.dataSaver,
    };
  });
  client.setManifestUrlProvider((sourceId) => dynamicSourceRegistry.get(sourceId)?.manifestUrl);
  return client.registerObserver(createDefaultStoreObserver());
}

export const apiClient = createApiClient();
registerDefaultApiClientBindings(apiClient);
