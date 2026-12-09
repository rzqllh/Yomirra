export const MAX_CONCURRENT_CARD_DETAIL_REQUESTS = 4;
export const CARD_DETAIL_NEGATIVE_TTL_MS = 5 * 60_000;
const MAX_NEGATIVE_ENTRIES = 256;

export interface CardDetailEnrichmentOptions {
  signal?: AbortSignal;
  cacheKey?: string;
  negativeTtlMs?: number;
}

interface EnrichmentJob<T> {
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  signal?: AbortSignal;
  started: boolean;
  onAbort?: () => void;
}

const queue: EnrichmentJob<unknown>[] = [];
const negativeCache = new Map<string, { expiresAt: number; error: unknown }>();
let activeCount = 0;

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Aborted", "AbortError");
  }
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function isPermanentEnrichmentFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  return (
    candidate.status === 404 ||
    candidate.status === 403 ||
    candidate.statusCode === 404 ||
    candidate.statusCode === 403 ||
    candidate.code === "CONTENT_NOT_FOUND" ||
    candidate.code === "CONTENT_RESTRICTED"
  );
}

export function shouldRetryCardDetailEnrichment(failureCount: number, error: unknown): boolean {
  if (isPermanentEnrichmentFailure(error)) return false;
  if (error instanceof Error && error.name === "AbortError") return false;
  return failureCount < 1;
}

export function resetCardDetailEnrichmentCache(): void {
  negativeCache.clear();
}

function removeQueuedJob(job: EnrichmentJob<unknown>): void {
  const index = queue.indexOf(job);
  if (index >= 0) queue.splice(index, 1);
}

function pumpQueue(): void {
  while (activeCount < MAX_CONCURRENT_CARD_DETAIL_REQUESTS && queue.length > 0) {
    const job = queue.shift();
    if (!job) return;

    if (job.signal?.aborted) {
      job.reject(createAbortError());
      continue;
    }

    job.started = true;
    if (job.onAbort && job.signal) {
      job.signal.removeEventListener("abort", job.onAbort);
    }

    activeCount += 1;
    Promise.resolve()
      .then(job.run)
      .then(job.resolve, job.reject)
      .finally(() => {
        activeCount -= 1;
        pumpQueue();
      });
  }
}

export function runCardDetailEnrichment<T>(
  run: () => Promise<T>,
  signalOrOptions?: AbortSignal | CardDetailEnrichmentOptions
): Promise<T> {
  const isSignal = signalOrOptions !== undefined && "aborted" in signalOrOptions;
  const signal = isSignal ? signalOrOptions : signalOrOptions?.signal;
  const cacheKey = !isSignal ? signalOrOptions?.cacheKey?.trim() : undefined;
  const negativeTtlMs = !isSignal ? signalOrOptions?.negativeTtlMs : undefined;

  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  if (cacheKey) {
    const cached = negativeCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return Promise.reject(cached.error);
    }
    if (cached) {
      negativeCache.delete(cacheKey);
    }
  }

  const guardedRun = async (): Promise<T> => {
    try {
      const value = await run();
      if (cacheKey) negativeCache.delete(cacheKey);
      return value;
    } catch (error) {
      if (cacheKey && cacheKey.length <= 256 && isPermanentEnrichmentFailure(error)) {
        const ttl =
          typeof negativeTtlMs === "number" && Number.isFinite(negativeTtlMs) && negativeTtlMs > 0
            ? negativeTtlMs
            : CARD_DETAIL_NEGATIVE_TTL_MS;
        if (negativeCache.size >= MAX_NEGATIVE_ENTRIES) {
          const oldestKey = negativeCache.keys().next().value;
          if (oldestKey !== undefined) negativeCache.delete(oldestKey);
        }
        negativeCache.set(cacheKey, { error, expiresAt: Date.now() + ttl });
      }
      throw error;
    }
  };

  return new Promise<T>((resolve, reject) => {
    const job: EnrichmentJob<T> = {
      run: guardedRun,
      resolve,
      reject,
      signal,
      started: false,
    };

    if (signal) {
      job.onAbort = () => {
        if (job.started) return;
        removeQueuedJob(job as EnrichmentJob<unknown>);
        reject(createAbortError());
      };
      signal.addEventListener("abort", job.onAbort, { once: true });
    }

    queue.push(job as EnrichmentJob<unknown>);
    pumpQueue();
  });
}

export function getCardDetailEnrichmentState(): {
  active: number;
  queued: number;
} {
  return {
    active: activeCount,
    queued: queue.length,
  };
}
