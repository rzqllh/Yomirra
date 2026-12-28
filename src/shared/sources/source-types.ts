import type {
  FilterSupportMode,
  ResolvedSourceCapabilities,
  SourceCapabilities,
  SourceFilterSupport,
} from "./source-capabilities";

export type {
  FilterSupportMode,
  ResolvedSourceCapabilities,
  SourceCapabilities,
  SourceFilterSupport,
};

/** Scope of a successful probe, not a full reading or image decode test. */
export type SourceProbeCoverage = "transport" | "catalog" | "chapters" | "page-references" | "unknown";

export interface SourceMetadata {
  id: string;
  name: string;
  description?: string;
  language?: string;
  baseUrl?: string;
  icon?: string;
  version?: string;
  adapterVersion?: string; // V1: semantic version of the adapter implementation
  upstreamDomain?: string; // V1: primary upstream domain or API endpoint host
  supportedLanguages?: string[]; // V1: e.g. ["id", "en"]
  isEnabled: boolean;
  isInstalled: boolean;
  capabilities: SourceCapabilities;
  status?: "online" | "slow" | "degraded" | "unavailable" | "unknown" | "in-dev" | "in-fix";
  maintenance?: { reason: string; since: string };
  healthStats?: {
    uptime: string;
    latency: string;
    lastChecked: string;
    message?: string;
    coverage?: SourceProbeCoverage;
    evidence?: import("./health-evidence").SourceHealthEvidence;
  };
  isNsfw: boolean;
  manifestUrl?: string;
  healthCheckUrl?: string;
  reportUrl?: string;
  isDynamic: boolean;
}

export interface MangaPageResult {
  mangas: MangaItem[];
  hasNextPage: boolean;
  /** Some upstream rows could not be evaluated against the selected facets. */
  partial?: boolean;
}

/** External catalog identifiers, never a reading provider or chapter ID. */
export type ExternalWorkIds = Partial<Record<"anilist" | "my_anime_list" | "manga_updates", string>>;

export interface MangaItem {
  catalogWorkId?: string;
  verifiedCatalogIdentity?: {
    workId: string;
    refs: readonly { sourceId: string; mangaId: string }[];
  };
  id: string;
  title: string;
  coverUrl: string;
  status?: string;
  format?: string;
  genres?: string[];
  latestChapter?: string;
  latestChapterTime?: string;
  rank?: number;
  score?: number;
  description?: string;
  originalTitle?: string;
  author?: string;
  alternativeTitles?: string[];
  externalWorkIds?: ExternalWorkIds;
  language?: string;
  contentRating?: "safe" | "suggestive" | "erotica" | "pornographic" | "unknown";
  isNsfw?: boolean;
}

export interface CanonicalMirror {
  canonicalId: string;
  sourceId: string;
  sourceSlug: string;
  sourceTitle: string;
  sourceUrl: string;
  language: string;
  scanlatorGroup?: string;
  latestChapterNum?: number;
  matchConfidence: number;
  lastVerifiedAt: string;
}

export interface ReaderRadar {
  mcArchetype: string;
  tone: string[];
  pacing: "fast" | "medium" | "slow-burn";
  flags: string[];
}

export interface MangaDetail extends MangaItem {
  author?: string;
  artist?: string;
  description: string;
  genres: string[];
  status: "ONGOING" | "COMPLETED" | "CANCELLED" | "UNKNOWN";
  canonicalId?: string;
  mirrors?: CanonicalMirror[];
  vibeTags?: string[];
  readerRadar?: ReaderRadar;
}

export interface Chapter {
  id: string;
  mangaId: string;
  number: number | null; // Null when the source has no explicit chapter number.
  title: string;
  date: string;
  scanlator?: string;
  scanlationGroupIds?: string[];
  isLocked?: boolean; // V1: paywall/early-access boundary indicator
  url?: string; // V1: upstream URL if available
  language?: string;
  volume?: string;
  pageCount?: number;
  isNotice?: boolean;
  chapterNumber?: string;
}

/** Per-request preferences; never mutate a shared adapter instance with user state. */
export interface SourceReadOptions {
  hideNsfw?: boolean;
  /** Presentation preference only. */
  showNonExplicit?: boolean;
  /** Server-derived owner authorization; never accepted from request parameters. */
  allowRestrictedSources?: boolean;
  preferredLanguages?: string[];
  dataSaver?: boolean;
  mangaId?: string;
}

export interface ChapterPages {
  chapterId: string;
  pages: PageItem[];
  attribution?: ChapterAttribution;
}

export interface ChapterAttribution {
  sourceName: string;
  sourceUrl: string;
  scanlationGroups: { id: string; name: string; url: string }[];
}

export interface PageItem {
  index: number;
  url: string;
  referer?: string; // Some sources require a referer header to bypass hotlink protection
  width?: number; // V1: natural width from upstream if provided
  height?: number; // V1: natural height from upstream if provided
}

export interface SourceFilter {
  id: string;
  name: string;
}

export interface FilterList {
  genres: SourceFilter[];
  formats: SourceFilter[];
  statuses: SourceFilter[];
  sorts: SourceFilter[];
}

export interface MangaSource extends SourceMetadata {
  readonly cacheFingerprint?: string;
  getPopular(page: number, options?: SourceReadOptions): Promise<MangaPageResult>;
  /** Optional low-cost functional sample for monitoring; not a reader E2E substitute. */
  getHealthSample?(): Promise<MangaPageResult>;
  getLatest(page: number, options?: SourceReadOptions): Promise<MangaPageResult>;
  search(query: string, page: number, filters?: Record<string, string | string[]>, options?: SourceReadOptions): Promise<MangaPageResult>;
  getDetail(mangaId: string, options?: SourceReadOptions): Promise<MangaDetail>;
  getChapters(mangaId: string, options?: SourceReadOptions): Promise<Chapter[]>;
  getPages(chapterId: string, options?: SourceReadOptions): Promise<ChapterPages>;
  getFilters(): FilterList | Promise<FilterList>;
  // V1 Optional Capabilities
  getRelated?(mangaId: string): Promise<MangaItem[]>;
  resolveDomain?(): Promise<string>;
}

export type SourceErrorCode =
  | "SOURCE_DISABLED"
  | "NOT_CONFIGURED"
  | "CONTENT_RESTRICTED"
  | "CONTENT_NOT_FOUND"
  | "CHAPTER_UNAVAILABLE"
  | "MAPPING_UNAVAILABLE"
  | "SOURCE_DOWN"
  | "DOMAIN_CHANGED"
  | "ROUTE_CHANGED"
  | "PARSER_BROKEN"
  | "SCHEMA_CHANGED"
  | "RATE_LIMITED"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_BLOCKED"
  | "DECRYPT_FAILURE"
  | "IMAGE_CDN_FAILURE"
  | "UNKNOWN";

export type SourceHealthStage =
  | "transport"
  | "health_sample"
  | "popular"
  | "search"
  | "detail"
  | "chapters"
  | "pages"
  | "cdn";

export type SourceHealthStatus =
  | "HEALTHY"
  | "DEGRADED"
  | "BROKEN"
  | "RATE_LIMITED"
  | "DOMAIN_CHANGED"
  | "UNKNOWN";
