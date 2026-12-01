export type GenreFilterMode = "AND" | "OR";

export function getGenreFilterModes(filters?: Record<string, string | string[]>) {
  return {
    includeMode: filters?.genreIncludeMode === "OR" ? "OR" as const : "AND" as const,
    excludeMode: filters?.genreExcludeMode === "AND" ? "AND" as const : "OR" as const,
  };
}

/** Missing taxonomy cannot prove either inclusion or exclusion. */
export function matchesGenreFilter(
  knownGenres: readonly string[] | undefined,
  included: readonly string[],
  excluded: readonly string[],
  includeMode: GenreFilterMode = "AND",
  excludeMode: GenreFilterMode = "OR",
): boolean {
  if (included.length === 0 && excluded.length === 0) return true;
  if (!knownGenres) return false;
  const keys = new Set(knownGenres);
  const includesMatch = included.length === 0 ||
    (includeMode === "AND" ? included.every((tag) => keys.has(tag)) : included.some((tag) => keys.has(tag)));
  const excludesMatch = excluded.length > 0 &&
    (excludeMode === "AND" ? excluded.every((tag) => keys.has(tag)) : excluded.some((tag) => keys.has(tag)));
  return includesMatch && !excludesMatch;
}

/** Sorting alone can use the provider's default order; hard facets cannot be dropped. */
export function hasHardCatalogFacets(filters: Record<string, string | string[]>): boolean {
  return ["genre[]", "genres", "genre", "format[]", "format", "type", "status"].some(key => {
    const value = filters[key];
    return (Array.isArray(value) ? value : value ? [value] : []).some(item => item.trim().length > 0);
  });
}
