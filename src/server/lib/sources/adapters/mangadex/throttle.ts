/**
 * Token bucket rate limiters for MangaDex API.
 * - Default catalog/metadata bucket: 4 req/s (headroom below MangaDex 5/s global limit).
 * - `/at-home/server` bucket: conservative 40 RPM (1 token per 1500ms, burst 2) to respect stricter at-home limits.
 * Requests queue when a bucket is empty and time out after 10s (or caller deadline).
 */

const REQUEST_TIMEOUT_MS = 10000;

interface QueueEntry {
  resolve: () => void;
  reject: (error: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
}

export interface AcquireTokenOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
  now?: () => number;
}

function createTokenBucket(maxTokens: number, refillStepMs: number) {
  let tokens = maxTokens;
  let lastRefill = Date.now();
  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  const queue: QueueEntry[] = [];

  function refillTokens() {
    const now = Date.now();
    const elapsed = now - lastRefill;
    const newTokens = Math.floor(elapsed / refillStepMs);
    if (newTokens > 0) {
      tokens = Math.min(maxTokens, tokens + newTokens);
      lastRefill += newTokens * refillStepMs;
    }
  }

  function removeEntry(entry: QueueEntry) {
    const index = queue.indexOf(entry);
    if (index !== -1) queue.splice(index, 1);
    clearTimeout(entry.timeout);
    if (entry.onAbort) entry.signal?.removeEventListener("abort", entry.onAbort);
  }

  function processQueue() {
    refillTokens();
    while (tokens > 0 && queue.length > 0) {
      tokens--;
      const next = queue.shift();
      if (next) {
        clearTimeout(next.timeout);
        if (next.onAbort) next.signal?.removeEventListener("abort", next.onAbort);
        next.resolve();
      }
    }
  }

  function scheduleDrain() {
    if (drainTimer || queue.length === 0) return;
    drainTimer = setTimeout(() => {
      drainTimer = undefined;
      processQueue();
      scheduleDrain();
    }, refillStepMs);
  }

  return async function acquire(options: AcquireTokenOptions = {}): Promise<void> {
    options.signal?.throwIfAborted();
    const now = options.now ?? (() => performance.now());
    const deadlineWait = options.deadlineMs === undefined
      ? REQUEST_TIMEOUT_MS
      : options.deadlineMs - now();
    if (deadlineWait <= 0) {
      return Promise.reject(new Error("MangaDex rate limit deadline exceeded"));
    }

    refillTokens();

    if (tokens > 0) {
      tokens--;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const waitMs = Math.min(REQUEST_TIMEOUT_MS, deadlineWait);
      const entry = {} as QueueEntry;
      entry.resolve = resolve;
      entry.reject = reject;
      entry.signal = options.signal;
      entry.timeout = setTimeout(() => {
        removeEntry(entry);
        reject(new Error(
          deadlineWait <= REQUEST_TIMEOUT_MS
            ? "MangaDex rate limit deadline exceeded"
            : "MangaDex rate limit queue timeout"
        ));
      }, waitMs);
      entry.onAbort = options.signal
        ? () => {
            removeEntry(entry);
            reject(options.signal?.reason ?? new DOMException("Aborted", "AbortError"));
          }
        : undefined;
      options.signal?.addEventListener("abort", entry.onAbort!, { once: true });
      queue.push(entry);
      scheduleDrain();
    });
  };
}

const DEFAULT_MAX_TOKENS = 4;
const DEFAULT_REFILL_STEP_MS = 1000 / DEFAULT_MAX_TOKENS; // 250ms = 4 req/s

const AT_HOME_RPM = 40;
const AT_HOME_MAX_TOKENS = 2;
const AT_HOME_REFILL_STEP_MS = Math.round(60_000 / AT_HOME_RPM); // 1500ms = 40 req/min

/** Acquire a token before making a MangaDex catalog/metadata API request. */
export const acquireToken = createTokenBucket(DEFAULT_MAX_TOKENS, DEFAULT_REFILL_STEP_MS);

/** Acquire a stricter token before calling MangaDex `/at-home/server/{chapterId}` (40 RPM). */
export const acquireAtHomeToken = createTokenBucket(AT_HOME_MAX_TOKENS, AT_HOME_REFILL_STEP_MS);
