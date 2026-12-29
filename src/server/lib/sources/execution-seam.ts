import { NextRequest, NextResponse } from "next/server";
import type { z } from "zod";
import {
  applyRateLimitHeaders,
  checkRateLimitPolicy,
  createRateLimitRejection,
  type RateLimitPolicyName,
  type RateLimitResult,
} from "@/server/lib/security/rate-limit";
import { applySourceCacheHeaders, type PublicCachePolicy } from "@/server/lib/http/cache-headers";
import { withCache } from "@/server/lib/cache/redis-cache";
import {
  assertSourceAccess,
  contentCacheKey,
  getVerifiedRequestReadOptions,
  sourceErrorResponse,
} from "@/server/lib/sources/content-access";
import { SourceError } from "@/server/lib/sources/error";
import { sourceManager } from "@/server/lib/sources/source-manager";
import {
  getSourceCapabilities,
  type ResolvedSourceCapabilities,
  type SourceCapabilities,
} from "@/shared/sources/source-capabilities";
import type {
  MangaSource,
  SourceErrorCode,
  SourceHealthStage,
  SourceReadOptions,
} from "@/shared/sources/source-types";

export type SourceExecutionErrorCode =
  | SourceErrorCode
  | "INVALID_REQUEST"
  | "CAPABILITY_UNSUPPORTED"
  | "RATE_LIMITED";

export class SourceExecutionError extends Error {
  readonly code: SourceExecutionErrorCode;
  readonly statusCode: number;
  readonly sourceId?: string;
  readonly stage?: SourceHealthStage;
  readonly retryAfterSeconds?: number;
  readonly details?: unknown;

  constructor(
    message: string,
    options: {
      code: SourceExecutionErrorCode;
      statusCode: number;
      sourceId?: string;
      stage?: SourceHealthStage;
      retryAfterSeconds?: number;
      details?: unknown;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = "SourceExecutionError";
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.sourceId = options.sourceId;
    this.stage = options.stage;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.details = options.details;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, SourceExecutionError.prototype);
  }
}

export function mapSourceExecutionError(
  error: unknown,
  sourceId: string,
  stage: SourceHealthStage
): { body: { error: Record<string, unknown> }; status: number; headers?: Record<string, string> } {
  if (error instanceof SourceExecutionError) {
    const errorPayload: Record<string, unknown> = {
      message: error.message,
      code: error.code,
    };
    if (error.sourceId ?? sourceId) {
      errorPayload.sourceId = error.sourceId ?? sourceId;
    }
    if (error.stage ?? stage) {
      errorPayload.stage = error.stage ?? stage;
    }
    if (error.details !== undefined) {
      errorPayload.details = error.details;
    }
    return {
      body: { error: errorPayload },
      status: error.statusCode,
      headers: error.retryAfterSeconds
        ? { "Retry-After": String(error.retryAfterSeconds) }
        : undefined,
    };
  }

  return sourceErrorResponse(
    error,
    sourceId,
    stage === "transport" || stage === "cdn"
      ? "detail"
      : stage === "popular" || stage === "health_sample"
        ? "search"
        : stage
  );
}

function createSourceRateLimitResponse(rateLimit: RateLimitResult): NextResponse {
  const unavailable = Boolean(rateLimit.unavailable);
  const retryAfter = rateLimit.headers["X-RateLimit-Reset"] || "60";
  return NextResponse.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: unavailable
          ? "Service temporarily unavailable"
          : "Terlalu banyak permintaan. Coba lagi nanti.",
      },
    },
    {
      status: unavailable ? 503 : 429,
      headers: {
        ...rateLimit.headers,
        "Retry-After": retryAfter,
        "Cache-Control": "private, no-store",
      },
    }
  );
}

export interface SourceRouteExecutionContext<
  TParams extends { sourceId: string },
  TQuery,
> {
  source: MangaSource;
  capabilities: ResolvedSourceCapabilities;
  params: TParams;
  query: TQuery;
  readOptions: SourceReadOptions;
  request: NextRequest;
}

export interface ExecuteSourceRouteOptions<
  TParams extends { sourceId: string },
  TQuery = Record<string, never>,
  TResult = unknown,
  TTransformed = TResult,
> {
  request: NextRequest;
  params: Promise<Record<string, string>>;
  paramsSchema: z.ZodType<TParams>;
  querySchema?: z.ZodType<TQuery>;
  extractQuery?: (searchParams: URLSearchParams) => unknown;
  stage: SourceHealthStage;
  requiredCapability?: keyof SourceCapabilities;
  cachePolicy: PublicCachePolicy;
  rateLimitPolicy?: RateLimitPolicyName;
  cache?: {
    operation: string;
    keyParams: (ctx: SourceRouteExecutionContext<TParams, TQuery>) => string;
    ttlSeconds: number | ((ctx: SourceRouteExecutionContext<TParams, TQuery>) => number);
    allowStaleOnError?: boolean | ((ctx: SourceRouteExecutionContext<TParams, TQuery>) => boolean);
    enabled?: (ctx: SourceRouteExecutionContext<TParams, TQuery>) => boolean;
  };
  ephemeral?: boolean | ((ctx: SourceRouteExecutionContext<TParams, TQuery>) => boolean);
  execute: (ctx: SourceRouteExecutionContext<TParams, TQuery>) => Promise<TResult>;
  transformResult?: (
    result: TResult,
    ctx: SourceRouteExecutionContext<TParams, TQuery>
  ) => TTransformed;
}

export async function executeSourceRoute<
  TParams extends { sourceId: string },
  TQuery = Record<string, never>,
  TResult = unknown,
  TTransformed = TResult,
>(
  options: ExecuteSourceRouteOptions<TParams, TQuery, TResult, TTransformed>
): Promise<NextResponse> {
  const rateLimit = await checkRateLimitPolicy(
    options.request,
    options.rateLimitPolicy ?? "publicSearch"
  );
  if (!rateLimit.success) {
    return createSourceRateLimitResponse(rateLimit);
  }

  const readOptions = await getVerifiedRequestReadOptions(options.request);
  const rawParams = await options.params;
  const paramValidation = options.paramsSchema.safeParse(rawParams);
  if (!paramValidation.success) {
    return applySourceCacheHeaders(
      NextResponse.json(
        { error: { message: "Invalid parameters", details: paramValidation.error.format() } },
        { status: 400 }
      ),
      options.request,
      readOptions,
      rateLimit,
      options.cachePolicy
    );
  }

  let validatedQuery = {} as TQuery;
  if (options.querySchema) {
    const rawQuery = options.extractQuery
      ? options.extractQuery(options.request.nextUrl.searchParams)
      : Object.fromEntries(options.request.nextUrl.searchParams.entries());
    const queryValidation = options.querySchema.safeParse(rawQuery);
    if (!queryValidation.success) {
      return applySourceCacheHeaders(
        NextResponse.json(
          {
            error: {
              message: "Invalid query parameters",
              details: queryValidation.error.format(),
            },
          },
          { status: 400 }
        ),
        options.request,
        readOptions,
        rateLimit,
        options.cachePolicy
      );
    }
    validatedQuery = queryValidation.data;
  }

  const { sourceId } = paramValidation.data;
  const manifestUrl = options.request.nextUrl.searchParams.get("manifestUrl");

  try {
    return await sourceManager.withScopedSource(
      sourceId,
      async (source) => {
        assertSourceAccess(source, readOptions);
        const capabilities = getSourceCapabilities(source);

        if (options.requiredCapability && !capabilities[options.requiredCapability]) {
          throw new SourceExecutionError(
            `Source '${source.id}' does not support '${String(options.requiredCapability)}'`,
            {
              code: "CAPABILITY_UNSUPPORTED",
              statusCode: 501,
              sourceId: source.id,
              stage: options.stage,
            }
          );
        }

        const ctx: SourceRouteExecutionContext<TParams, TQuery> = {
          source,
          capabilities,
          params: paramValidation.data,
          query: validatedQuery,
          readOptions,
          request: options.request,
        };

        let rawData: TResult;
        if (options.cache && (!options.cache.enabled || options.cache.enabled(ctx))) {
          const ttlSeconds =
            typeof options.cache.ttlSeconds === "function"
              ? options.cache.ttlSeconds(ctx)
              : options.cache.ttlSeconds;
          const allowStaleOnError =
            typeof options.cache.allowStaleOnError === "function"
              ? options.cache.allowStaleOnError(ctx)
              : options.cache.allowStaleOnError;
          const cacheKey = contentCacheKey(
            source,
            options.cache.operation,
            options.cache.keyParams(ctx),
            readOptions
          );
          rawData = await withCache(
            cacheKey,
            () => options.execute(ctx),
            ttlSeconds,
            allowStaleOnError === undefined ? undefined : { allowStaleOnError }
          );
        } else {
          rawData = await options.execute(ctx);
        }

        const data = options.transformResult ? options.transformResult(rawData, ctx) : rawData;
        const isEphemeral =
          typeof options.ephemeral === "function"
            ? options.ephemeral(ctx)
            : Boolean(options.ephemeral);

        return applySourceCacheHeaders(
          NextResponse.json({ data }),
          options.request,
          readOptions,
          rateLimit,
          options.cachePolicy,
          {
            hasDynamicManifest: source.isDynamic,
            ephemeral: isEphemeral,
          }
        );
      },
      { manifestUrl }
    );
  } catch (error: unknown) {
    const response = mapSourceExecutionError(error, sourceId, options.stage);
    return applySourceCacheHeaders(
      NextResponse.json(response.body, {
        status: response.status,
        headers: response.headers,
      }),
      options.request,
      readOptions,
      rateLimit,
      options.cachePolicy
    );
  }
}

export interface MultiSourceResolutionError {
  results: [];
  error: string;
  errorCode: SourceErrorCode;
}

export interface MultiSourceResolutionResult {
  loadedSources: Record<string, MangaSource>;
  sourceKeys: string[];
  sourceErrors: Record<string, MultiSourceResolutionError>;
}

export interface ExecuteMultiSourceRouteOptions<TContext, TResult> {
  request: NextRequest;
  rateLimitPolicy?: RateLimitPolicyName;
  cachePolicy: PublicCachePolicy;
  parseContext: (ctx: {
    request: NextRequest;
    readOptions: SourceReadOptions;
  }) => Promise<TContext> | TContext;
  execute: (
    ctx: TContext & {
      request: NextRequest;
      readOptions: SourceReadOptions;
      rateLimit: RateLimitResult;
      resolveSources: (
        sourceIds: string[],
        options?: { stage?: SourceHealthStage }
      ) => Promise<MultiSourceResolutionResult>;
    }
  ) => Promise<{
    data: TResult;
    privateNoStore?: boolean;
    hasDynamicManifest?: boolean;
  }>;
}

export async function executeMultiSourceRoute<TContext, TResult>(
  options: ExecuteMultiSourceRouteOptions<TContext, TResult>
): Promise<NextResponse> {
  const rateLimit = await checkRateLimitPolicy(
    options.request,
    options.rateLimitPolicy ?? "publicSearch"
  );
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const limitedJson = (body: unknown, init?: ResponseInit) => {
    const response = NextResponse.json(body, init);
    response.headers.set("Cache-Control", "private, no-store");
    return applyRateLimitHeaders(response, rateLimit);
  };

  const readOptions = await getVerifiedRequestReadOptions(options.request);

  const resolveSources = async (
    sourceIds: string[],
    resolveOptions?: { stage?: SourceHealthStage }
  ): Promise<MultiSourceResolutionResult> => {
    const stage = resolveOptions?.stage ?? "search";
    const loadedSources: Record<string, MangaSource> = Object.create(null);
    const sourceKeys: string[] = [];
    const sourceErrors: Record<string, MultiSourceResolutionError> = Object.create(null);

    await Promise.all(
      sourceIds.map(async (sourceId) => {
        try {
          const source = await sourceManager.getSource(sourceId);
          assertSourceAccess(source, readOptions);
          sourceKeys.push(contentCacheKey(source, "global", "", readOptions));
          loadedSources[sourceId] = source;
        } catch (error) {
          const classified = SourceError.classify(error, sourceId, stage);
          sourceErrors[sourceId] = {
            results: [],
            error: classified.message,
            errorCode: classified.code,
          };
        }
      })
    );

    return { loadedSources, sourceKeys, sourceErrors };
  };

  let parsedContext: TContext;
  try {
    parsedContext = await options.parseContext({
      request: options.request,
      readOptions,
    });
  } catch (error: unknown) {
    if (error instanceof SourceExecutionError) {
      return limitedJson(
        {
          error: {
            message: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details !== undefined ? { details: error.details } : {}),
          },
        },
        { status: error.statusCode }
      );
    }
    return limitedJson({ error: { message: "Invalid request" } }, { status: 400 });
  }

  try {
    const result = await options.execute({
      ...parsedContext,
      request: options.request,
      readOptions,
      rateLimit,
      resolveSources,
    });

    const response = NextResponse.json({ data: result.data });
    if (result.privateNoStore) {
      response.headers.set("Cache-Control", "private, no-store");
      return applyRateLimitHeaders(response, rateLimit);
    }

    return applySourceCacheHeaders(
      response,
      options.request,
      readOptions,
      rateLimit,
      options.cachePolicy,
      { hasDynamicManifest: result.hasDynamicManifest }
    );
  } catch (error: unknown) {
    if (error instanceof SourceExecutionError) {
      return limitedJson(
        {
          error: {
            message: error.message,
            code: error.code,
            ...(error.details !== undefined ? { details: error.details } : {}),
          },
        },
        { status: error.statusCode }
      );
    }
    return limitedJson({ error: { message: "Internal server error" } }, { status: 500 });
  }
}
