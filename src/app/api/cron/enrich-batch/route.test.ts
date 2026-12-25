import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/server/config/env";
import { runEnrichmentBatch } from "@/server/lib/workers/enrichment-batch";
import { POST } from "./route";

vi.mock("@/server/config/env", () => ({ env: {} }));
vi.mock("@/server/lib/workers/enrichment-batch", () => ({ runEnrichmentBatch: vi.fn() }));

const batch = vi.mocked(runEnrichmentBatch);
const request = (authorization?: string) => new Request("http://localhost/api/cron/enrich-batch", {
  method: "POST", headers: authorization ? { authorization } : {},
});
const empty = { selected: 0, enriched: 0, cached: 0, deferred: 0, failed: 0, stopped: null };

describe("enrichment cron", () => {
  beforeEach(() => {
    env.CRON_SECRET = randomUUID();
    batch.mockReset().mockResolvedValue(empty);
  });

  it("requires the configured CRON_SECRET as a bearer, including when not configured", async () => {
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request(`Bearer ${randomUUID()}`))).status).toBe(401);
    expect((await POST(request(env.CRON_SECRET))).status).toBe(401);
    env.CRON_SECRET = undefined;
    expect((await POST(request("Bearer undefined"))).status).toBe(401);
    expect(batch).not.toHaveBeenCalled();
  });

  it("returns private counts and rejects overlapping POSTs", async () => {
    const req = request(`Bearer ${env.CRON_SECRET}`);
    const first = POST(req);
    expect((await POST(req)).status).toBe(409);
    const response = await first;
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual(empty);
    expect(batch).toHaveBeenCalledOnce();
  });

  it("releases the lock on queue failure without exposing internals", async () => {
    batch.mockRejectedValueOnce(new Error("private upstream error"));
    const req = request(`Bearer ${env.CRON_SECRET}`);
    const response = await POST(req);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private upstream");
    expect((await POST(req)).status).toBe(200);
  });
});
