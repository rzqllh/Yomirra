export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { queryCatalogIndex } from "@/server/lib/catalog/catalog-index";
import { getUnifiedCatalogMode } from "@/server/lib/catalog/shadow-comparator";
import { applySourceCacheHeaders } from "@/server/lib/http/cache-headers";
import { isSemanticDiscoveryEnabled } from "@/server/lib/search/semantic-model";
import {
  augmentCatalogResultWithSemanticRetrieval,
  type SemanticRetrievalDiagnostics,
} from "@/server/lib/search/semantic-retrieval";
import {
  applyRateLimitHeaders,
  checkRateLimitPolicy,
  createRateLimitRejection,
} from "@/server/lib/security/rate-limit";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import type { CatalogQueryRequest } from "@/shared/catalog/catalog-query-engine";
import { extractDiscoverySearchIntent } from "@/shared/lib/search/discovery-intent";
import { signCoverUrlIfNeeded } from "@/server/lib/sign-proxy-url";

const CATALOG_QUERY_CACHE_POLICY = {
  maxAge: 60,
  sMaxAge: 300,
  staleWhileRevalidate: 3600,
};

const tokenListSchema = z
  .array(z.string().trim().min(1).max(80))
  .max(32)
  .optional()
  .default([]);

const catalogQuerySchema = z.object({
  q: z.string().trim().max(200).optional().default(""),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(24),
  sort: z.enum(["relevance", "popular", "latest", "title"]).optional(),
  genreMode: z.enum(["and", "or"]).default("and"),
  genreExcludeMode: z.enum(["and", "or"]).default("or"),
  surface: z.enum(["jelajah", "cari", "beranda", "populer"]).optional(),
  onlyAvailable: z.enum(["true", "false", "1", "0"]).optional(),
  hideNsfw: z.enum(["true", "false", "1", "0"]).optional(),
  dataSaver: z.enum(["true", "false", "1", "0"]).optional(),
  sources: tokenListSchema,
  genres: tokenListSchema,
  excludedGenres: tokenListSchema,
  formats: tokenListSchema,
  statuses: tokenListSchema,
  languages: tokenListSchema,
});

function extractListParam(searchParams: URLSearchParams, keys: readonly string[]): string[] {
  const values: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    for (const raw of searchParams.getAll(key)) {
      for (const part of raw.split(",")) {
        const trimmed = part.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        values.push(trimmed);
      }
    }
  }
  return values;
}

export async function GET(request: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(request, "publicSearch", "catalog-query");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const readOptions = await getVerifiedRequestReadOptions(request);
  const searchParams = request.nextUrl.searchParams;

  const parsed = catalogQuerySchema.safeParse({
    q: searchParams.get("q") ?? undefined,
    page: searchParams.get("page") ?? undefined,
    pageSize: searchParams.get("pageSize") ?? undefined,
    sort: searchParams.get("sort") ?? undefined,
    genreMode: searchParams.get("genreMode") ?? undefined,
    genreExcludeMode: searchParams.get("genreExcludeMode") ?? undefined,
    surface: searchParams.get("surface") ?? undefined,
    onlyAvailable: searchParams.get("onlyAvailable") ?? undefined,
    hideNsfw: searchParams.get("hideNsfw") ?? undefined,
    dataSaver: searchParams.get("dataSaver") ?? undefined,
    sources: extractListParam(searchParams, ["sources", "source", "sources[]", "source[]"]),
    genres: extractListParam(searchParams, ["genres", "genre", "genres[]", "genre[]"]),
    excludedGenres: extractListParam(searchParams, [
      "excludedGenres",
      "excludeGenre",
      "excludedGenres[]",
      "excludeGenre[]",
      "exclude",
    ]),
    formats: extractListParam(searchParams, ["formats", "format", "formats[]", "format[]"]),
    statuses: extractListParam(searchParams, ["statuses", "status", "statuses[]", "status[]"]),
    languages: extractListParam(searchParams, ["languages", "language", "languages[]", "language[]"]),
  });

  if (!parsed.success) {
    return applySourceCacheHeaders(
      NextResponse.json(
        {
          error: {
            code: "INVALID_QUERY",
            message: "Invalid query parameters",
            details: parsed.error.flatten(),
          },
        },
        { status: 400 },
      ),
      request,
      readOptions,
      rateLimit,
      CATALOG_QUERY_CACHE_POLICY,
    );
  }

  const mode = getUnifiedCatalogMode();
  if (mode !== "active") {
    const response = NextResponse.json({
      mode,
      enabled: mode === "shadow",
      ...(mode === "shadow" ? { available: false } : {}),
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: null,
    });
    response.headers.set("Cache-Control", "private, no-store");
    return applyRateLimitHeaders(response, rateLimit);
  }

  const data = parsed.data;
  const hideNsfw = readOptions.hideNsfw !== false;
  const parsedIntent = extractDiscoverySearchIntent(data.q, {
    hideNsfw,
    allowLearnedRecommendation: mode === "active" &&
      data.genres.length === 0 && data.excludedGenres.length === 0 &&
      data.formats.length === 0 && data.statuses.length === 0,
  });
  const effectiveQ = parsedIntent.applied ? parsedIntent.textQuery : data.q;

  const effectiveGenres =
    data.genres.length > 0
      ? data.genres
      : parsedIntent.applied
        ? parsedIntent.extractedGenres
        : [];
  const effectiveExcludedGenres =
    data.excludedGenres.length > 0
      ? data.excludedGenres
      : parsedIntent.applied
        ? parsedIntent.excludedGenres
        : [];
  const effectiveFormats =
    data.formats.length > 0
      ? data.formats
      : parsedIntent.applied
        ? parsedIntent.extractedFormats
        : [];
  const effectiveStatuses =
    data.statuses.length > 0
      ? data.statuses
      : parsedIntent.applied
        ? parsedIntent.extractedStatuses
        : [];
  const effectiveSort =
    data.sort ?? (parsedIntent.applied ? parsedIntent.sortHint : undefined);

  const hasExplicitLanguages =
    searchParams.has("languages") ||
    searchParams.has("language") ||
    searchParams.has("languages[]") ||
    searchParams.has("language[]");

  const catalogRequest: CatalogQueryRequest = {
    ...(effectiveQ ? { q: effectiveQ } : {}),
    page: data.page,
    pageSize: data.pageSize,
    ...(effectiveSort ? { sort: effectiveSort } : {}),
    genreMode: data.genreMode,
    genreExcludeMode: data.genreExcludeMode,
    ...(data.surface ? { surface: data.surface } : {}),
    ...(data.onlyAvailable !== undefined
      ? { onlyAvailable: data.onlyAvailable === "true" || data.onlyAvailable === "1" }
      : {}),
    // Always enforce verified server-side adult boundary, never trust raw query override alone.
    hideNsfw,
    ...(data.sources.length > 0 ? { sources: data.sources } : {}),
    ...(effectiveGenres.length > 0 ? { genres: effectiveGenres } : {}),
    ...(effectiveExcludedGenres.length > 0
      ? { excludedGenres: effectiveExcludedGenres }
      : {}),
    ...(effectiveFormats.length > 0 ? { formats: effectiveFormats } : {}),
    ...(effectiveStatuses.length > 0 ? { statuses: effectiveStatuses } : {}),
    ...(hasExplicitLanguages && data.languages.length > 0
      ? { languages: data.languages }
      : readOptions.preferredLanguages?.length
        ? { preferredLanguages: readOptions.preferredLanguages }
        : {}),
  };

  const intentDiagnostics = {
    applied: parsedIntent.applied,
    parser: parsedIntent.learnedRecommendation ? "learned-genre-recommendation" : "deterministic-bilingual",
    residualQuery: effectiveQ,
    extractedGenres: parsedIntent.extractedGenres,
    excludedGenres: parsedIntent.excludedGenres,
    extractedFormats: parsedIntent.extractedFormats,
    extractedStatuses: parsedIntent.extractedStatuses,
    ...(parsedIntent.sortHint ? { sortHint: parsedIntent.sortHint } : {}),
    confidence: parsedIntent.intent.confidence,
    matchedSignals: parsedIntent.intent.matchedSignals,
  };

  const indexResult = await queryCatalogIndex(catalogRequest);
  if (!indexResult.available) {
    return applySourceCacheHeaders(
      NextResponse.json(
        {
          mode,
          enabled: true,
          available: false,
          reason: indexResult.reason,
          intent: intentDiagnostics,
          error: {
            code: "CATALOG_UNAVAILABLE",
            message: "Catalog index unavailable",
          },
        },
        { status: 503 },
      ),
      request,
      readOptions,
      rateLimit,
      CATALOG_QUERY_CACHE_POLICY,
    );
  }

  let finalResult = indexResult.result;
  let semanticDiagnostics: SemanticRetrievalDiagnostics | null = null;
  if (
    mode === "active" &&
    data.surface !== "cari" &&
    data.surface !== "jelajah" &&
    data.q &&
    data.page === 1 &&
    (!effectiveSort || effectiveSort === "relevance")
  ) {
    const semanticHardRequest: CatalogQueryRequest = {
      page: 1,
      pageSize: data.pageSize,
      genreMode: data.genreMode,
      genreExcludeMode: data.genreExcludeMode,
      ...(data.surface ? { surface: data.surface } : {}),
      ...(data.onlyAvailable !== undefined
        ? { onlyAvailable: data.onlyAvailable === "true" || data.onlyAvailable === "1" }
        : {}),
      hideNsfw,
      ...(data.sources.length > 0 ? { sources: data.sources } : {}),
      ...(data.genres.length > 0 ? { genres: data.genres } : {}),
      ...(effectiveExcludedGenres.length > 0
        ? { excludedGenres: effectiveExcludedGenres }
        : {}),
      ...(data.formats.length > 0 ? { formats: data.formats } : {}),
      ...(data.statuses.length > 0 ? { statuses: data.statuses } : {}),
      ...(hasExplicitLanguages && data.languages.length > 0
        ? { languages: data.languages }
        : readOptions.preferredLanguages?.length
          ? { preferredLanguages: readOptions.preferredLanguages }
          : {}),
    };
    const augmented = await augmentCatalogResultWithSemanticRetrieval({
      enabled: isSemanticDiscoveryEnabled(mode),
      rawQuery: data.q,
      catalogRequest,
      hardConstraintRequest: semanticHardRequest,
      catalogSnapshotId: indexResult.snapshotId,
      catalogSourceSha256: indexResult.sourceSha256,
      ...(!parsedIntent.learnedRecommendation
        ? {
            softIntentHints: {
              genres: data.genres.length === 0 ? parsedIntent.extractedGenres : [],
              formats: data.formats.length === 0 ? parsedIntent.extractedFormats : [],
              statuses: data.statuses.length === 0 ? parsedIntent.extractedStatuses : [],
            },
          }
        : {}),
      baseResult: indexResult.result,
      hydrateWorkIds: async (workIds) => {
        const hydrated = await queryCatalogIndex({
          ...semanticHardRequest,
          q: undefined,
          workIds,
          page: 1,
          pageSize: workIds.length,
        });
        if (!hydrated.available) {
          return { available: false, reason: hydrated.reason };
        }
        return { available: true, items: hydrated.result.items };
      },
    });
    finalResult = augmented.result;
    semanticDiagnostics = augmented.semantic;
  }

  const signedResult = {
    ...finalResult,
    items: finalResult.items.map((item) => ({
      ...item,
      bindings: item.bindings.map((binding) =>
        binding.coverUrl
          ? { ...binding, coverUrl: signCoverUrlIfNeeded(binding.coverUrl) }
          : binding
      ),
    })),
  };

  return applySourceCacheHeaders(
    NextResponse.json({
      mode,
      enabled: true,
      available: true,
      source: indexResult.source,
      intent: intentDiagnostics,
      ...(indexResult.coverage ? { coverage: indexResult.coverage } : {}),
      ...(semanticDiagnostics ? { semantic: semanticDiagnostics } : {}),
      ...signedResult,
    }),
    request,
    readOptions,
    rateLimit,
    CATALOG_QUERY_CACHE_POLICY,
  );
}
