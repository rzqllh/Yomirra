import { sourceManager } from "@/server/lib/sources/source-manager";
import { domainResolver, SOURCE_DOMAINS } from "../domain-resolver";
import { SourceError, type SourceHealthStage } from "../error";
import { sourceHealthStore } from "./health-store";
import type {
  HealthProbeOptions,
  SourceHealthSnapshot,
  SourceHealthStatus,
} from "./types";
import { getAllSourceMetadata, getSourceMetadata } from "@/shared/sources/source-registry";
import { getRuntimeSource, getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isContentVisible } from "@/shared/sources/content-policy";
import { logger } from "@/shared/logger";
import { decodeProbeImage } from "./probe-image";

// The first popular title may be restricted or exceed the chapter response limit.
// Exercise live search for a known work, then recheck its visibility and chapter access.
const readerSamples = new Map([
  ["kiryuu", { query: "The Guardian Wants to Be Loved Too", id: "the-guardian-wants-to-be-loved-too" }],
  ["westmanga", { query: "Haikyuu", id: "haikyuu" }],
]);

/**
 * Functional health probe runner.
 * Evaluates operational capability across layers (transport, search/listing, detail, chapters, pages)
 * rather than relying purely on homepage HTTP 200 reachability.
 */
export async function probeSourceHealth(
  sourceId: string,
  options: HealthProbeOptions = {}
): Promise<SourceHealthSnapshot> {
  const normalizedId = sourceId.toLowerCase().trim();
  const startTime = Date.now();
  let stage: SourceHealthStage = "transport";
  let resolvedHost = "";
  const checkDeadline = () => options.signal?.throwIfAborted();

  try {
    checkDeadline();
    const readOptions = options.decodeImage ? { hideNsfw: true } as const : undefined;
    if (readOptions) {
      const source = await getRuntimeSource(normalizedId) ?? getSourceMetadata(normalizedId);
      if (!source || source.isNsfw || !source.isEnabled || !source.isInstalled || source.maintenance) {
        throw new SourceError("Reader probe is unavailable for this source", {
          code: source?.isNsfw ? "CONTENT_RESTRICTED" : "SOURCE_DISABLED",
          sourceId: normalizedId,
          stage,
        });
      }
      checkDeadline();
    }
    const adapter = await sourceManager.getSource(normalizedId, null, { allowDisabled: true });
    checkDeadline();
    if (!adapter) {
      throw new SourceError(`Source adapter '${normalizedId}' not registered`, {
        code: "SOURCE_DOWN",
        sourceId: normalizedId,
        stage: "transport",
      });
    }

    const role = SOURCE_DOMAINS[normalizedId]?.api ? "api" : "frontend";
    resolvedHost = role === "api" ? await domainResolver.resolveDomain(normalizedId, role) : (adapter.baseUrl ?? "");
    checkDeadline();
    const sample = options.deep && readOptions ? readerSamples.get(normalizedId) : undefined;
    const useHealthSample = !sample && !options.deep && Boolean(adapter.getHealthSample);
    stage = sample ? "search" : useHealthSample ? "health_sample" : "popular";
    const listing = sample
      ? await adapter.search(sample.query, 1, undefined, readOptions)
      : useHealthSample
        ? await adapter.getHealthSample!()
        : readOptions ? await adapter.getPopular(1, readOptions) : await adapter.getPopular(1);
    checkDeadline();

    if (!Array.isArray(listing?.mangas) || (!sample && !listing.mangas.length)) {
      throw new SourceError(
        "Adapter returned an invalid listing",
        {
          code: "PARSER_BROKEN",
          sourceId: normalizedId,
          stage,
        }
      );
    }

    const validMangas = listing.mangas.filter(manga => typeof manga.id === "string" && manga.id.trim() && typeof manga.title === "string" && manga.title.trim());
    if (sample && !listing.mangas.some(manga => manga.id === sample.id)) {
      throw new SourceError("Reader sample unavailable", { code: "CONTENT_NOT_FOUND", sourceId: normalizedId, stage });
    }
    const sampleManga = readOptions
      ? validMangas.find(manga => (!sample || manga.id === sample.id) && isContentVisible(manga, true, normalizedId))
      : validMangas[0];
    if (!sampleManga) throw new SourceError("Listing contains no eligible title", {
      code: validMangas.length ? "CONTENT_RESTRICTED" : "SCHEMA_CHANGED",
      sourceId: normalizedId,
      stage,
    });
    let sampleChapterId: string | undefined;
    let pagesSkipped: NonNullable<SourceHealthSnapshot["metadata"]>["pagesSkipped"];
    let imageDecoded = false;

    if (options.deep) {
      // Stage: DETAIL
      stage = "detail";
      const detail = readOptions
        ? await adapter.getDetail(sampleManga.id, readOptions)
        : await adapter.getDetail(sampleManga.id);
      checkDeadline();
      if (!detail || detail.id !== sampleManga.id || typeof detail.title !== "string" || !detail.title.trim()) {
        throw new SourceError(`Detail verification failed for manga '${sampleManga.id}'`, {
          code: "SCHEMA_CHANGED",
          sourceId: normalizedId,
          stage: "detail",
        });
      }
      if (readOptions && !isContentVisible(detail, true, normalizedId)) {
        throw new SourceError("Reader probe selected restricted content", { code: "CONTENT_RESTRICTED", sourceId: normalizedId, stage });
      }

      // Stage: CHAPTERS
      stage = "chapters";
      const chapters = readOptions
        ? await adapter.getChapters(sampleManga.id, readOptions)
        : await adapter.getChapters(sampleManga.id);
      checkDeadline();
      if (!Array.isArray(chapters)) {
        throw new SourceError("Invalid chapter listing schema", { code: "SCHEMA_CHANGED", sourceId: normalizedId, stage });
      }

      // A new series or locked chapter is not an adapter outage. Do not
      // attempt to resolve pages behind an access boundary.
      const targetChapter = chapters.find(c => c && c.isLocked === false && c.mangaId === sampleManga.id && typeof c.id === "string" && c.id.trim());
      if (!targetChapter) {
        if (chapters.some(c => c && c.isLocked === false && (c.mangaId !== sampleManga.id || typeof c.id !== "string" || !c.id.trim()))) {
          throw new SourceError("Invalid unlocked chapter identity", { code: "SCHEMA_CHANGED", sourceId: normalizedId, stage });
        }
        pagesSkipped = !chapters.length ? "no-chapters" : chapters.every(c => c?.isLocked === true) ? "locked" : "access-unknown";
      } else {
        stage = "pages";
        sampleChapterId = targetChapter.id;
        const pagesResult = await adapter.getPages(targetChapter.id, { ...readOptions, mangaId: sampleManga.id });
        checkDeadline();
        if (!pagesResult || pagesResult.chapterId !== targetChapter.id || !Array.isArray(pagesResult.pages) || pagesResult.pages.length === 0) {
          throw new SourceError("Unlocked chapter returned no page references", { code: "PARSER_BROKEN", sourceId: normalizedId, stage });
        }
        const hasInvalidPageUrl = pagesResult.pages.some((pageItem) => {
          if (typeof pageItem?.url !== "string" || !pageItem.url.trim()) return true;
          try {
            const parsed = new URL(pageItem.url.trim());
            return parsed.protocol !== "https:" || Boolean(parsed.username || parsed.password);
          } catch {
            return true;
          }
        });
        if (hasInvalidPageUrl) {
          throw new SourceError("Unlocked chapter returned invalid page URL", {
            code: "SCHEMA_CHANGED",
            sourceId: normalizedId,
            stage,
          });
        }
        if (options.decodeImage) {
          const first = pagesResult.pages[0];
          await decodeProbeImage({ ...first, referer: first.referer || adapter.baseUrl }, normalizedId, options.signal);
          checkDeadline();
          imageDecoded = true;
        }
      }
    }

    checkDeadline();
    const latencyMs = Date.now() - startTime;
    const status: SourceHealthStatus = latencyMs > 4000 ? "DEGRADED" : "HEALTHY";

    // Record verified working domain
    if (resolvedHost && SOURCE_DOMAINS[normalizedId]) {
      await domainResolver.recordWorkingDomain(normalizedId, resolvedHost, role);
      checkDeadline();
    }

    const snapshot: SourceHealthSnapshot = {
      sourceId: normalizedId,
      status,
      stage,
      latencyMs,
      resolvedHost,
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: new Date().toISOString(),
      lastFailureAt: null,
      consecutiveFailures: 0,
      ...(options.decodeImage ? { lastReaderProbeAt: new Date().toISOString() } : {}),
      metadata: {
        totalParsed: listing.mangas.length,
        sampleMangaId: sampleManga.id,
        sampleChapterId,
        ...(pagesSkipped ? { pagesSkipped } : {}),
        probeType: options.deep ? "deep" : "lightweight",
        ...(imageDecoded ? { imageDecoded } : {}),
      },
    };

    return await sourceHealthStore.recordProbe(snapshot, options.onTransition);
  } catch (err: unknown) {
    checkDeadline(); // Do not persist an observation abandoned by its caller.
    const latencyMs = Date.now() - startTime;
    const classified = SourceError.classify(err, normalizedId, stage);
    const failedStage = classified.stage ?? stage;
    const httpStatus = classified.upstreamHttpStatus;

    // A single failed monitor request does not prove the reader is down.
    const previous = await sourceHealthStore.getSnapshot(normalizedId);
    checkDeadline();
    const neutral = [
      "RATE_LIMITED",
      "CONTENT_NOT_FOUND",
      "CHAPTER_UNAVAILABLE",
      "CONTENT_RESTRICTED",
      "MAPPING_UNAVAILABLE",
      "SOURCE_DISABLED",
      "NOT_CONFIGURED",
    ].includes(classified.code);
    const consecutiveFailures = neutral ? 0 : (previous?.consecutiveFailures ?? 0) + 1;
    let status: SourceHealthStatus = consecutiveFailures >= 3 ? "BROKEN" : "DEGRADED";
    if (classified.code === "RATE_LIMITED") {
      status = "RATE_LIMITED";
    } else if (neutral) {
      status = "UNKNOWN";
    } else if (classified.code === "DOMAIN_CHANGED" && consecutiveFailures >= 3) {
      status = "DOMAIN_CHANGED";
    }

    logger.warn(`Source health probe failed for ${normalizedId}`, {
      code: classified.code,
      stage: failedStage,
      statusCode: httpStatus,
      latencyMs,
      error: classified.message,
    });

    // Never rewrite routing from a failed monitoring request. A transient 502
    // or an API host error does not validate a new frontend mirror.
    const snapshot: SourceHealthSnapshot = {
      sourceId: normalizedId,
      status,
      stage: failedStage,
      latencyMs,
      resolvedHost,
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      lastFailureAt: new Date().toISOString(),
      consecutiveFailures,
      lastFailureCode: classified.code,
      lastFailureHttpStatus: httpStatus,
      errorMessage: classified.message,
      ...(options.decodeImage ? { lastReaderProbeAt: new Date().toISOString() } : {}),
      metadata: {
        probeType: options.deep ? "deep" : "lightweight",
      },
    };

    return await sourceHealthStore.recordProbe(snapshot, options.onTransition);
  }
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let currentIndex = 0;
  const pool = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (currentIndex < items.length) {
      const idx = currentIndex++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(pool);
  return results;
}

/**
 * Probes all active enabled sources with bounded concurrency and individual timeouts.
 */
export async function probeAllSourcesHealth(
  options: HealthProbeOptions = {}
): Promise<Record<string, SourceHealthSnapshot>> {
  const runtimeSources = await getRuntimeSources().catch(() => getAllSourceMetadata());
  const activeSources = runtimeSources.filter((s) => s.isEnabled && s.isInstalled && !s.maintenance && s.status !== "in-dev" && s.status !== "in-fix" && (!options.decodeImage || !s.isNsfw));
  const results: Record<string, SourceHealthSnapshot> = {};
  await mapConcurrent(activeSources, 3, async (meta) => {
    // Shinigami's adapter timeout is 15 seconds; do not cut its probe at 10s.
    const timeoutMs = options.timeoutMs ?? (meta.id === "shinigami" ? 18000 : 10000);
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      const controller = new AbortController();
      const probePromise = probeSourceHealth(meta.id, { ...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal });
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(
          () => {
            const error = new Error(`Health probe timeout after ${timeoutMs}ms`);
            controller.abort(error);
            reject(error);
          },
          timeoutMs
        );
      });
      const snapshot = await Promise.race([probePromise, timeoutPromise]);
      results[meta.id] = snapshot;
    } catch (error) {
      logger.error(`Unhandled error during health probe for ${meta.id}`, { error });
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    }
  });

  return results;
}
