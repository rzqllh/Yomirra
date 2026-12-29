export type FilterSupportMode = "native" | "local" | "none";

export interface SourceFilterSupport {
  genres: FilterSupportMode;
  excludeGenres: FilterSupportMode;
  formats: FilterSupportMode;
  statuses: FilterSupportMode;
  multiStatus: boolean;
  emptyQueryWithFilters: boolean;
}

export interface SourceCapabilities {
  popular: boolean;
  latest: boolean;
  search: boolean;
  detail: boolean;
  chapters: boolean;
  pages: boolean;
  // Optional additive capabilities for Source Engine V1
  filters?: boolean;
  multiLanguage?: boolean;
  auth?: boolean;
  related?: boolean;
  download?: boolean;
  // Wave 3 explicit capability metadata
  filterSupport?: SourceFilterSupport;
  ephemeralPageUrls?: boolean;
  directParentVerification?: boolean;
  disableEgressRelay?: boolean;
  removalRegistry?: boolean;
}

export interface ResolvedSourceCapabilities {
  popular: boolean;
  latest: boolean;
  search: boolean;
  detail: boolean;
  chapters: boolean;
  pages: boolean;
  filters: boolean;
  multiLanguage: boolean;
  auth: boolean;
  related: boolean;
  download: boolean;
  filterSupport: SourceFilterSupport;
  ephemeralPageUrls: boolean;
  directParentVerification: boolean;
  disableEgressRelay: boolean;
  removalRegistry: boolean;
}

export const DEFAULT_FILTER_SUPPORT: Readonly<SourceFilterSupport> = Object.freeze({
  genres: "none",
  excludeGenres: "none",
  formats: "none",
  statuses: "none",
  multiStatus: false,
  emptyQueryWithFilters: false,
});

export const DEFAULT_CAPABILITIES: Readonly<ResolvedSourceCapabilities> = Object.freeze({
  popular: false,
  latest: false,
  search: false,
  detail: false,
  chapters: false,
  pages: false,
  filters: false,
  multiLanguage: false,
  auth: false,
  related: false,
  download: false,
  filterSupport: DEFAULT_FILTER_SUPPORT,
  ephemeralPageUrls: false,
  directParentVerification: false,
  disableEgressRelay: false,
  removalRegistry: false,
});

// Fallback filter support profiles for legacy adapter instances that keep
// minimal capability objects for backwards compatibility.
const BUILTIN_FILTER_SUPPORT_PROFILES: Record<string, SourceFilterSupport> = {
  shinigami: {
    genres: "native",
    excludeGenres: "local",
    formats: "native",
    statuses: "native",
    multiStatus: false,
    emptyQueryWithFilters: true,
  },
  komikindo: {
    genres: "native",
    excludeGenres: "none",
    formats: "native",
    statuses: "native",
    multiStatus: false,
    emptyQueryWithFilters: true,
  },
  mangadex: {
    genres: "native",
    excludeGenres: "native",
    formats: "none",
    statuses: "native",
    multiStatus: true,
    emptyQueryWithFilters: true,
  },
  "komiku-ii": {
    genres: "local",
    excludeGenres: "local",
    formats: "native",
    statuses: "native",
    multiStatus: false,
    emptyQueryWithFilters: true,
  },
  asurascans: {
    genres: "native",
    excludeGenres: "local",
    formats: "native",
    statuses: "native",
    multiStatus: false,
    emptyQueryWithFilters: true,
  },
  doujindesu: {
    genres: "native",
    excludeGenres: "local",
    formats: "local",
    statuses: "local",
    multiStatus: false,
    emptyQueryWithFilters: true,
  },
};

const DEFAULT_ENABLED_FILTER_SUPPORT: Readonly<SourceFilterSupport> = Object.freeze({
  genres: "native",
  excludeGenres: "none",
  formats: "native",
  statuses: "native",
  multiStatus: false,
  emptyQueryWithFilters: true,
});

function resolveFilterSupport(
  source: { id?: string; capabilities?: Partial<SourceCapabilities> } | null | undefined,
  filtersEnabled: boolean
): SourceFilterSupport {
  const declared = source?.capabilities?.filterSupport;
  if (declared) {
    return {
      genres: declared.genres ?? "none",
      excludeGenres: declared.excludeGenres ?? "none",
      formats: declared.formats ?? "none",
      statuses: declared.statuses ?? "none",
      multiStatus: Boolean(declared.multiStatus),
      emptyQueryWithFilters: Boolean(declared.emptyQueryWithFilters),
    };
  }
  if (!filtersEnabled) {
    return { ...DEFAULT_FILTER_SUPPORT };
  }
  const sourceId = source?.id?.toLowerCase().trim();
  const profile = sourceId ? BUILTIN_FILTER_SUPPORT_PROFILES[sourceId] : undefined;
  return profile ? { ...profile } : { ...DEFAULT_ENABLED_FILTER_SUPPORT };
}

/**
 * Safely inspects whether a source declares a specific capability.
 * Returns false if source or capability is undefined/falsy.
 */
export function hasCapability(
  source: { capabilities?: Partial<SourceCapabilities> } | null | undefined,
  capability: keyof SourceCapabilities
): boolean {
  return Boolean(source?.capabilities?.[capability]);
}

/**
 * Resolves a source's full capability profile with safe defaults for legacy
 * adapters and minimal test stubs.
 */
export function getSourceCapabilities(
  source: { id?: string; capabilities?: Partial<SourceCapabilities> } | null | undefined
): ResolvedSourceCapabilities {
  const caps = source?.capabilities;
  const filters = Boolean(caps?.filters);
  return {
    popular: Boolean(caps?.popular),
    latest: Boolean(caps?.latest),
    search: Boolean(caps?.search),
    detail: Boolean(caps?.detail),
    chapters: Boolean(caps?.chapters),
    pages: Boolean(caps?.pages),
    filters,
    multiLanguage: Boolean(caps?.multiLanguage),
    auth: Boolean(caps?.auth),
    related: Boolean(caps?.related),
    download: Boolean(caps?.download),
    filterSupport: resolveFilterSupport(source, filters),
    ephemeralPageUrls: Boolean(caps?.ephemeralPageUrls),
    directParentVerification: Boolean(caps?.directParentVerification),
    disableEgressRelay: Boolean(caps?.disableEgressRelay),
    removalRegistry: Boolean(caps?.removalRegistry),
  };
}

export const getSourceCapabilityProfile = getSourceCapabilities;
