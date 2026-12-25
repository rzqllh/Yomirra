import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST as flush } from "@/app/api/admin/sources/flush/route";
import { POST as probe } from "@/app/api/admin/sources/probe/route";
import { flushSourceCache, getSourceHealthMatrix, probeSource } from "@/server/lib/sources/admin-source-service";

vi.mock("@/server/lib/auth/admin-auth", () => ({ requireAdminAuth: vi.fn(async () => ({ authorized: true, admin: { uid: "fixture", email: "fixture@example.test" } })) }));
vi.mock("@/server/lib/security/rate-limit", () => ({ checkRateLimitPolicy: vi.fn(async () => ({ success: true })), createRateLimitRejection: vi.fn() }));
vi.mock("@/server/lib/admin/audit-service", () => ({ recordAdminAudit: vi.fn(async () => null) }));
vi.mock("@/server/lib/sources/admin-source-service", () => ({
  flushSourceCache: vi.fn(async () => ({ deletedCount: 0, flushedCount: 0 })),
  getSourceHealthMatrix: vi.fn(async () => []),
  probeSource: vi.fn(async () => ({ success: true })),
}));
function request(body: string) {
  return new NextRequest("https://fixture.test/api/admin/sources", { method: "POST", body, headers: { "content-type": "application/json" } });
}
beforeEach(() => vi.clearAllMocks());
describe("admin source scope validation", () => {
  it.each(["not-json", "null", "{\"sourceId\":false}", "{\"sourceId\":\"\"}", "{\"typo\":true}"])("invalid body %s never flushes or probes all sources", async body => {
    expect((await flush(request(body))).status).toBe(400);
    expect((await probe(request(body))).status).toBe(400);
    expect(flushSourceCache).not.toHaveBeenCalled();
    expect(getSourceHealthMatrix).not.toHaveBeenCalled();
    expect(probeSource).not.toHaveBeenCalled();
  });
  it("retains explicitly requested single-source and all-source operations", async () => {
    expect((await flush(request('{"sourceId":"fixture"}'))).status).toBe(200);
    expect(flushSourceCache).toHaveBeenCalledWith("fixture");
    expect((await flush(request('{"flushAll":true}'))).status).toBe(200);
    expect(flushSourceCache).toHaveBeenCalledWith(undefined);
    expect((await probe(request('{"sourceId":"fixture"}'))).status).toBe(200);
    expect(probeSource).toHaveBeenCalledWith("fixture");
    expect((await probe(request("{}"))).status).toBe(200);
    expect(getSourceHealthMatrix).toHaveBeenCalledOnce();
  });
});
