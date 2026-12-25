import {
  computeCatalogParityReport,
  runCatalogQuery,
  type CatalogParityReport,
  type CatalogQueryRequest,
  type CatalogQueryResult,
  type CatalogSnapshot,
  type LegacyComparisonItem,
} from "@/shared/catalog/catalog-query-engine";
import {
  normalizeUnifiedCatalogMode,
  type UnifiedCatalogMode,
} from "@/shared/catalog/discovery-adapter";

export type { UnifiedCatalogMode, CatalogParityReport, LegacyComparisonItem };

export interface CompareLegacyAndCatalogInput {
  request: CatalogQueryRequest;
  legacyItems: readonly LegacyComparisonItem[];
  legacyHasNextPage?: boolean;
  catalogResult: CatalogQueryResult;
}

/**
 * Reads `YOMIRRA_UNIFIED_CATALOG_MODE` strictly (`"off" | "shadow" | "active"`),
 * defaulting to `"off"` when unset or unrecognized.
 */
export function getUnifiedCatalogMode(override?: string | null): UnifiedCatalogMode {
  return normalizeUnifiedCatalogMode(override ?? normalizeUnifiedCatalogMode(process.env.YOMIRRA_UNIFIED_CATALOG_MODE));
}

export function isUnifiedCatalogShadowEnabled(override?: string | null): boolean {
  return getUnifiedCatalogMode(override) === "shadow";
}

export function isUnifiedCatalogActive(override?: string | null): boolean {
  return getUnifiedCatalogMode(override) === "active";
}

/**
 * Computes a deterministic parity report between legacy discovery responses and
 * Unified Catalog query results without mutating live responses or logging payloads.
 */
export function compareLegacyAndCatalogResults(
  input: CompareLegacyAndCatalogInput,
): CatalogParityReport {
  return computeCatalogParityReport(input);
}

/**
 * Safe shadow execution helper: runs only when mode is `"shadow"`, never mutates
 * `legacyItems`, and never throws or exposes sensitive payloads.
 */
export function evaluateShadowParityIfEnabled(input: {
  modeOverride?: string | null;
  request: CatalogQueryRequest;
  legacyItems: readonly LegacyComparisonItem[];
  legacyHasNextPage?: boolean;
  snapshot: CatalogSnapshot;
}): { mode: UnifiedCatalogMode; report: CatalogParityReport | null } {
  const mode = getUnifiedCatalogMode(input.modeOverride);
  if (mode !== "shadow") {
    return { mode, report: null };
  }
  try {
    const catalogResult = runCatalogQuery(input.snapshot, input.request);
    const report = compareLegacyAndCatalogResults({
      request: input.request,
      legacyItems: input.legacyItems,
      legacyHasNextPage: input.legacyHasNextPage,
      catalogResult,
    });
    return { mode, report };
  } catch {
    return { mode, report: null };
  }
}
