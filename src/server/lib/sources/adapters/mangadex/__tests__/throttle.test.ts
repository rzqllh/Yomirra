import { afterEach, describe, expect, it, vi } from "vitest";

interface AcquireOptions {
  signal?: AbortSignal;
  deadlineMs?: number;
  now?: () => number;
}

async function freshAcquireToken() {
  vi.resetModules();
  const { acquireToken } = await import("../throttle");
  return acquireToken as (options?: AcquireOptions) => Promise<void>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("MangaDex throttle cancellation", () => {
  it("rejects a pre-aborted caller before consuming a token", async () => {
    const acquireToken = await freshAcquireToken();
    const caller = new AbortController();
    caller.abort(new DOMException("Cancelled", "AbortError"));

    await expect(acquireToken({ signal: caller.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("removes a queued request when the caller aborts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const acquireToken = await freshAcquireToken();
    await Promise.all(Array.from({ length: 4 }, () => acquireToken()));
    const caller = new AbortController();

    const queued = acquireToken({ signal: caller.signal });
    caller.abort(new DOMException("Cancelled", "AbortError"));

    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
  });

  it("expires a queued request at the absolute deadline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const acquireToken = await freshAcquireToken();
    await Promise.all(Array.from({ length: 4 }, () => acquireToken()));

    const queued = acquireToken({ deadlineMs: 100, now: () => Date.now() });
    const settled = queued.catch((error) => error);
    await vi.advanceTimersByTimeAsync(100);

    await expect(settled).resolves.toMatchObject({
      message: "MangaDex rate limit deadline exceeded",
    });
  });

  it("enforces conservative 40 RPM burst/refill for /at-home/server independently of default bucket", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.resetModules();
    const { acquireAtHomeToken, acquireToken } = await import("../throttle");

    // Exhaust at-home burst (2 tokens)
    await Promise.all([acquireAtHomeToken(), acquireAtHomeToken()]);
    let thirdResolved = false;
    const third = acquireAtHomeToken().then(() => { thirdResolved = true; });

    // Default catalog bucket still has tokens immediately
    await expect(acquireToken()).resolves.toBeUndefined();
    expect(thirdResolved).toBe(false);

    // Not yet refilled before 1500ms
    await vi.advanceTimersByTimeAsync(1499);
    expect(thirdResolved).toBe(false);

    // Refills 1 token at 1500ms (40 RPM)
    await vi.advanceTimersByTimeAsync(1);
    await third;
    expect(thirdResolved).toBe(true);
  });
});
