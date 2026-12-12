import { describe, it, expect, beforeEach, vi } from "vitest";
import { SourceHealthStore } from "../health-store";
import type { SourceHealthSnapshot } from "../types";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  redis: null,
}));

describe("SourceHealthStore", () => {
  let store: SourceHealthStore;

  beforeEach(() => {
    store = new SourceHealthStore();
  });

  it("stores snapshot and tracks consecutive failures", async () => {
    const snap1: SourceHealthSnapshot = {
      sourceId: "komikindo",
      status: "BROKEN",
      stage: "search",
      latencyMs: 150,
      resolvedHost: "https://komikindo.ch",
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: null,
      lastFailureAt: new Date().toISOString(),
      consecutiveFailures: 1,
      lastFailureCode: "ROUTE_CHANGED",
    };

    const t1 = await store.recordSnapshot(snap1);
    expect(t1).toBeDefined();
    expect(t1?.event).toBe("SOURCE_BROKEN");

    const retrieved1 = await store.getSnapshot("komikindo");
    expect(retrieved1?.consecutiveFailures).toBe(1);

    // Second failure increases consecutiveFailures to 2
    const snap2: SourceHealthSnapshot = { ...snap1 };
    await store.recordSnapshot(snap2);

    const retrieved2 = await store.getSnapshot("komikindo");
    expect(retrieved2?.consecutiveFailures).toBe(2);
  });

  it("resets consecutive failures to 0 on recovery and emits SOURCE_RECOVERED", async () => {
    const brokenSnap: SourceHealthSnapshot = {
      sourceId: "komikindo",
      status: "BROKEN",
      latencyMs: 200,
      resolvedHost: "https://komikindo.ch",
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: null,
      lastFailureAt: new Date().toISOString(),
      consecutiveFailures: 1,
      lastFailureCode: "PARSER_BROKEN",
    };
    await store.recordSnapshot(brokenSnap);

    const healthySnap: SourceHealthSnapshot = {
      sourceId: "komikindo",
      status: "HEALTHY",
      latencyMs: 120,
      resolvedHost: "https://komikindo.ch",
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: new Date().toISOString(),
      lastFailureAt: null,
      consecutiveFailures: 0,
    };

    const transition = await store.recordSnapshot(healthySnap);

    expect(transition).toBeDefined();
    expect(transition?.event).toBe("SOURCE_RECOVERED");
    expect(transition?.previousStatus).toBe("BROKEN");
    expect(transition?.currentStatus).toBe("HEALTHY");

    const recovered = await store.getSnapshot("komikindo");
    expect(recovered?.consecutiveFailures).toBe(0);
    expect(recovered?.lastSuccessAt).toBeDefined();
  });

  it("rejects observations older than the current stored result", async () => {
    const fresh: SourceHealthSnapshot = { sourceId:"shinigami",status:"HEALTHY",latencyMs:100,resolvedHost:"example.test",lastCheckedAt:"2026-11-24T02:00:00Z",lastSuccessAt:null,lastFailureAt:null,consecutiveFailures:0 };
    await store.recordSnapshot(fresh);
    expect(await store.recordSnapshot({...fresh,lastCheckedAt:"2026-11-24T01:00:00Z",status:"BROKEN",lastFailureCode:"SOURCE_DOWN"})).toBeNull();
    expect((await store.getSnapshot("shinigami"))?.status).toBe("HEALTHY");
  });

  it("keeps reader incidents through shallow success and reference-only probes, then emits one recovery on decode", async () => {
    const known: SourceHealthSnapshot = {
      sourceId: "komikindo", status: "BROKEN", stage: "pages", latencyMs: 500,
      resolvedHost: "example.test", lastCheckedAt: "2026-12-11T01:00:00.000Z",
      lastSuccessAt: null, lastFailureAt: null, consecutiveFailures: 3,
      lastFailureCode: "PARSER_BROKEN", metadata: { probeType: "deep" },
    };
    const collect = vi.fn();
    store.onTransition(collect);
    await store.recordSnapshot(known);
    const shallow = {
      ...known, status: "HEALTHY", stage: "search", lastFailureCode: undefined,
      lastCheckedAt: "2026-12-11T01:01:00.000Z", metadata: { probeType: "lightweight" },
    } as const;
    const effective = await store.recordProbe(shallow);
    expect(effective).toMatchObject({ status: "BROKEN", stage: "pages", lastFailureCode: "PARSER_BROKEN" });
    const references = {
      ...shallow, stage: "pages", lastCheckedAt: "2026-12-11T01:02:00.000Z",
      metadata: { probeType: "deep", sampleMangaId: "work", sampleChapterId: "chapter" },
    } as const;
    await store.recordProbe(references);
    expect(collect).toHaveBeenCalledTimes(1);
    const decoded = { ...references, lastCheckedAt: "2026-12-11T01:03:00.000Z", metadata: { ...references.metadata, imageDecoded: true } };
    await store.recordProbe(decoded);
    await store.recordProbe({ ...decoded, lastCheckedAt: "2026-12-11T01:04:00.000Z" });
    expect(collect.mock.calls.map(([event]) => event.event)).toEqual(["SOURCE_BROKEN", "SOURCE_RECOVERED"]);
    expect(await store.getSnapshot("komikindo")).toMatchObject({ status: "HEALTHY", consecutiveFailures: 0 });
  });

  it("fires registered onTransition listeners", async () => {
    const listener = vi.fn();
    store.onTransition(listener);

    const brokenSnap: SourceHealthSnapshot = {
      sourceId: "shinigami",
      status: "BROKEN",
      latencyMs: 200,
      resolvedHost: "https://api.shngm.io",
      lastCheckedAt: new Date().toISOString(),
      lastSuccessAt: null,
      lastFailureAt: new Date().toISOString(),
      consecutiveFailures: 1,
      lastFailureCode: "SOURCE_DOWN",
    };

    await store.recordSnapshot(brokenSnap);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "shinigami",
        event: "SOURCE_BROKEN",
        currentStatus: "BROKEN",
      })
    );
  });
});
