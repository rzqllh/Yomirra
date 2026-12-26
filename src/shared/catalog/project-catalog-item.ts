import { canonicalSourceKey } from "@/shared/lib/canonical-identity";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import type { MangaItem } from "@/shared/sources/source-types";
import type {
  BindingConfidence,
  CatalogQueryItem,
  CatalogSourceBinding,
} from "./catalog-query-engine";

export interface CatalogCoverageSummary {
  coveredSources: string[];
  hasCovers: boolean;
  hasFacets: boolean;
  hasRichMetadata: boolean;
  isPartialProjection: boolean;
  manifestNotes?: string;
  worksCount?: number;
}

export type AdaptedActiveItem = MangaItem & {
  workId: string;
  catalogWorkId?: string;
  sourceId: string;
  bindingConfidence: BindingConfidence | null;
  primaryBinding: CatalogSourceBinding | null;
  bindings: CatalogSourceBinding[];
  isAvailable: boolean;
  availability: "available" | "unavailable";
  synopsisVerified?: string;
  sourceBindings?: SourceBinding[];
};

/**
 * Determines whether a valid catalog response represents a partial base
 * projection or omits requested sources, warranting hybrid live enrichment.
 * Returns `false` when `coverage` is absent to preserve strict mock/unit contracts.
 */
export function isCatalogCoveragePartial(
  coverage: CatalogCoverageSummary | undefined,
  requestedSources?: readonly string[],
): boolean {
  if (!coverage) return false;
  if (coverage.isPartialProjection) return true;

  if (
    requestedSources &&
    requestedSources.length > 0 &&
    coverage.coveredSources.length > 0 &&
    !coverage.hasCovers &&
    !coverage.hasFacets
  ) {
    const covered = new Set(coverage.coveredSources.map((id) => id.trim().toLowerCase()));
    return requestedSources.some((id) => !covered.has(id.trim().toLowerCase()));
  }

  return false;
}

/**
 * Projects a grounded `CatalogQueryItem` into the legacy discovery card shape
 * without leaking unverified fields.
 */
export function projectCatalogItemToLegacyShape(
  item: CatalogQueryItem,
): AdaptedActiveItem & { sourceBindings: SourceBinding[] } {
  const sourceId = item.primaryBinding?.sourceId ?? item.bindings[0]?.sourceId ?? "catalog";
  const mangaId =
    item.primaryBinding?.sourceMangaId ?? item.bindings[0]?.sourceMangaId ?? item.workId;
  const sourceBindings: SourceBinding[] = item.bindings
    .filter((binding) => binding.isAvailable)
    .map((binding) => ({
      sourceId: binding.sourceId,
      mangaId: binding.sourceMangaId,
      title: item.title,
      coverUrl: binding.coverUrl,
      latestChapter: binding.latestChapterLabel,
      language: binding.language,
      format: item.format,
      score: item.popularScore,
      isNsfw: item.isNsfw,
      contentRating: item.contentRating,
    }));

  return {
    id: mangaId,
    workId: item.workId,
    catalogWorkId: item.workId,
    sourceId,
    title: item.title,
    coverUrl: item.primaryBinding?.coverUrl ?? "",
    ...(item.status ? { status: item.status } : {}),
    ...(item.format ? { format: item.format } : {}),
    ...(Array.isArray(item.genres) ? { genres: item.genres } : {}),
    ...(item.primaryBinding?.latestChapterLabel
      ? { latestChapter: item.primaryBinding.latestChapterLabel }
      : {}),
    // Work-wide recency sorts the catalog; it does not identify this primary chapter release.
    // The generic binding.updatedAt is not chapter-release evidence either.
    ...(item.popularScore !== undefined ? { score: item.popularScore } : {}),
    ...(item.authors[0] ? { author: item.authors[0] } : {}),
    ...(item.aliases.length > 0 ? { alternativeTitles: item.aliases } : {}),
    ...(item.externalWorkIds ? { externalWorkIds: item.externalWorkIds } : {}),
    ...(item.primaryBinding?.language ? { language: item.primaryBinding.language } : {}),
    contentRating: item.contentRating,
    isNsfw: item.isNsfw,
    ...(item.synopsisVerified ? { synopsisVerified: item.synopsisVerified } : {}),
    primaryBinding: item.primaryBinding,
    bindingConfidence: item.bindingConfidence,
    bindings: item.bindings,
    isAvailable: item.isAvailable,
    availability: item.availability,
    sourceBindings,
    ...(item.bindings.length > 0
      ? {
          verifiedCatalogIdentity: {
            workId: item.workId,
            refs: item.bindings.map((b) => ({
              sourceId: b.sourceId,
              mangaId: b.sourceMangaId,
            })),
          },
        }
      : {}),
  };
}

export function buildCatalogIdentityLookup(
  items: readonly CatalogQueryItem[],
): Map<string, CatalogQueryItem> {
  const lookup = new Map<string, CatalogQueryItem>();
  for (const item of items) {
    for (const binding of item.bindings) {
      lookup.set(canonicalSourceKey(binding.sourceId, binding.sourceMangaId), item);
    }
  }
  return lookup;
}

/**
 * Overlays verified canonical identity & multi-source bindings onto a live
 * discovery item without overwriting live covers, chapters, or descriptions.
 */
export type OverlaidCatalogManga<T extends MangaItem> = T & {
  workId?: string;
  catalogWorkId?: string;
  sourceBindings?: SourceBinding[];
  bindings?: CatalogSourceBinding[];
  primaryBinding?: CatalogSourceBinding | null;
  bindingConfidence?: BindingConfidence | null;
  verifiedCatalogIdentity?: MangaItem["verifiedCatalogIdentity"];
};

export function overlayCatalogIdentityOnManga<
  T extends MangaItem & {
    sourceId?: string;
    workId?: string;
    catalogWorkId?: string;
    sourceBindings?: SourceBinding[];
    bindings?: CatalogSourceBinding[];
    primaryBinding?: CatalogSourceBinding | null;
    bindingConfidence?: BindingConfidence | null;
  },
>(
  manga: T,
  sourceId: string,
  lookup: ReadonlyMap<string, CatalogQueryItem>,
): OverlaidCatalogManga<T> {
  const effectiveSourceId = manga.sourceId || sourceId;
  const match = lookup.get(canonicalSourceKey(effectiveSourceId, manga.id));
  if (!match) return manga;

  const verifiedRefs = match.bindings.map((b) => ({
    sourceId: b.sourceId,
    mangaId: b.sourceMangaId,
  }));
  const liveAvailableBindings: SourceBinding[] = match.bindings
    .filter((b) => b.isAvailable)
    .map((b) => ({
      sourceId: b.sourceId,
      mangaId: b.sourceMangaId,
      title: match.title,
      coverUrl: b.coverUrl ?? (b.sourceId === effectiveSourceId ? manga.coverUrl : undefined),
      latestChapter:
        b.latestChapterLabel ?? (b.sourceId === effectiveSourceId ? manga.latestChapter : undefined),
      language: b.language ?? manga.language,
      format: manga.format ?? match.format,
      score: manga.score ?? match.popularScore,
      isNsfw: manga.isNsfw ?? match.isNsfw,
      contentRating: manga.contentRating ?? match.contentRating,
    }));

  const mergedSourceBindings = (() => {
    if (!manga.sourceBindings?.length) return liveAvailableBindings;
    const byRef = new Map<string, SourceBinding>();
    for (const existing of manga.sourceBindings) {
      byRef.set(canonicalSourceKey(existing.sourceId, existing.mangaId), existing);
    }
    for (const b of liveAvailableBindings) {
      const key = canonicalSourceKey(b.sourceId, b.mangaId);
      if (!byRef.has(key)) byRef.set(key, b);
    }
    return [...byRef.values()];
  })();

  return {
    ...manga,
    workId: match.workId,
    catalogWorkId: match.workId,
    bindings: match.bindings,
    primaryBinding: match.primaryBinding,
    bindingConfidence: match.bindingConfidence,
    ...(mergedSourceBindings.length > 0 ? { sourceBindings: mergedSourceBindings } : {}),
    ...(verifiedRefs.length > 0
      ? {
          verifiedCatalogIdentity: {
            workId: match.workId,
            refs: verifiedRefs,
          },
        }
      : {}),
  };
}
