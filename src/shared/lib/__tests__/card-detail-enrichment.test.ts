import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CARD_DETAIL_NEGATIVE_TTL_MS,
  MAX_CONCURRENT_CARD_DETAIL_REQUESTS,
  getCardDetailEnrichmentState,
  resetCardDetailEnrichmentCache,
  runCardDetailEnrichment,
  shouldRetryCardDetailEnrichment,
} from "../card-detail-enrichment";

describe("card detail enrichment budget", () => {
  it("keeps concurrent detail work within the shared budget", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let active = 0;
    let maxObserved = 0;

    const jobs = Array.from({ length: 12 }, (_, index) =>
      runCardDetailEnrichment(async () => {
        active += 1;
        maxObserved = Math.max(maxObserved, active);
        await gate;
        active -= 1;
        return index;
      })
    );

    await vi.waitFor(() => {
      expect(getCardDetailEnrichmentState()).toEqual({
        active: MAX_CONCURRENT_CARD_DETAIL_REQUESTS,
        queued: 12 - MAX_CONCURRENT_CARD_DETAIL_REQUESTS,
      });
    });

    release?.();
    await expect(Promise.all(jobs)).resolves.toHaveLength(12);
    expect(maxObserved).toBe(MAX_CONCURRENT_CARD_DETAIL_REQUESTS);
    expect(getCardDetailEnrichmentState()).toEqual({ active: 0, queued: 0 });
  });

  it("removes aborted queued work without consuming a slot", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const activeJobs = Array.from(
      { length: MAX_CONCURRENT_CARD_DETAIL_REQUESTS },
      () => runCardDetailEnrichment(async () => gate)
    );

    await vi.waitFor(() => {
      expect(getCardDetailEnrichmentState().active).toBe(
        MAX_CONCURRENT_CARD_DETAIL_REQUESTS
      );
    });

    const controller = new AbortController();
    const queued = runCardDetailEnrichment(
      async () => "should-not-run",
      controller.signal
    );

    expect(getCardDetailEnrichmentState().queued).toBe(1);
    controller.abort();

    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(getCardDetailEnrichmentState().queued).toBe(0);

    release?.();
    await Promise.all(activeJobs);
  });

  afterEach(() => {
    resetCardDetailEnrichmentCache();
    vi.useRealTimers();
  });

  it("caches confirmed missing enrichment while allowing transient failures to recover", async () => {
    vi.useFakeTimers();
    const notFoundErr = Object.assign(new Error("Missing"), { status: 404, code: "CONTENT_NOT_FOUND" });
    const run404 = vi.fn().mockRejectedValueOnce(notFoundErr).mockResolvedValue("recovered");

    await expect(
      runCardDetailEnrichment(run404, { cacheKey: "asurascans:missing-1" })
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      runCardDetailEnrichment(run404, { cacheKey: "asurascans:missing-1" })
    ).rejects.toMatchObject({ status: 404 });
    expect(run404).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CARD_DETAIL_NEGATIVE_TTL_MS + 1);
    await expect(
      runCardDetailEnrichment(run404, { cacheKey: "asurascans:missing-1" })
    ).resolves.toBe("recovered");
    expect(run404).toHaveBeenCalledTimes(2);

    const transientErr = Object.assign(new Error("Server error"), { status: 500 });
    const run500 = vi.fn().mockRejectedValueOnce(transientErr).mockResolvedValue("ok");
    await expect(
      runCardDetailEnrichment(run500, { cacheKey: "komiku:transient-1" })
    ).rejects.toMatchObject({ status: 500 });
    await expect(
      runCardDetailEnrichment(run500, { cacheKey: "komiku:transient-1" })
    ).resolves.toBe("ok");
    expect(run500).toHaveBeenCalledTimes(2);

    expect(shouldRetryCardDetailEnrichment(0, notFoundErr)).toBe(false);
    expect(shouldRetryCardDetailEnrichment(0, Object.assign(new Error("Forbidden"), { status: 403 }))).toBe(false);
    expect(shouldRetryCardDetailEnrichment(0, transientErr)).toBe(true);
    expect(shouldRetryCardDetailEnrichment(1, transientErr)).toBe(false);
  });

  it("skips queued enrichment after another request confirms the same title is missing", async () => {
    const missing = Object.assign(new Error("Missing"), { status: 404, code: "CONTENT_NOT_FOUND" });
    const request = vi.fn().mockRejectedValue(missing);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () =>
      runCardDetailEnrichment(request, { cacheKey: "asurascans:queued-missing" })
    ));

    expect(results).toEqual(Array.from({ length: 5 }, () => ({ status: "rejected", reason: missing })));
    expect(request).toHaveBeenCalledTimes(MAX_CONCURRENT_CARD_DETAIL_REQUESTS);
  });

  it("allows a fresh enrichment request after content access changes", async () => {
    const restricted = Object.assign(new Error("Restricted"), { status: 403, code: "CONTENT_RESTRICTED" });
    const request = vi.fn().mockRejectedValueOnce(restricted).mockResolvedValue("visible");
    const options = { cacheKey: "komikindo:restricted" };

    await expect(runCardDetailEnrichment(request, options)).rejects.toBe(restricted);
    await expect(runCardDetailEnrichment(request, options)).resolves.toBe("visible");
  });
});
