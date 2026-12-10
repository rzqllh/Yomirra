export const MAX_CONCURRENT_CARD_DETAIL_REQUESTS = 4;
export const CARD_DETAIL_NEGATIVE_TTL_MS = 5 * 60_000;
const MAX_NEGATIVE_ENTRIES = 256;

interface CardDetailEnrichmentOptions {
  signal?: AbortSignal;
  cacheKey?: string;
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

function enrichmentFailure(error: unknown): "missing" | "no-retry" | undefined {
  if (!error || typeof error !== "object") return;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = candidate.status ?? candidate.statusCode;
  if (status === 404 && candidate.code === "CONTENT_NOT_FOUND") return "missing";
  if (status === 404 || status === 403 || candidate.code === "CONTENT_RESTRICTED") return "no-retry";
}

export function shouldRetryCardDetailEnrichment(failureCount: number, error: unknown): boolean {
  if (enrichmentFailure(error)) return false;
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

  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const guardedRun = async (): Promise<T> => {
    if (cacheKey) {
      const cached = negativeCache.get(cacheKey);
      if (cached && Date.now() < cached.expiresAt) throw cached.error;
      if (cached) negativeCache.delete(cacheKey);
    }
    try {
      const value = await run();
      if (cacheKey) negativeCache.delete(cacheKey);
      return value;
    } catch (error) {
      if (cacheKey && cacheKey.length <= 256 && enrichmentFailure(error) === "missing") {
        if (negativeCache.size >= MAX_NEGATIVE_ENTRIES) {
          const oldestKey = negativeCache.keys().next().value;
          if (oldestKey !== undefined) negativeCache.delete(oldestKey);
        }
        negativeCache.set(cacheKey, { error, expiresAt: Date.now() + CARD_DETAIL_NEGATIVE_TTL_MS });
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
