import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/library/mappings/route";

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), generate: vi.fn() }));
vi.mock("@/server/lib/ai/gemini-gateway", () => ({ getGeminiGateway: () => ({ generate: mocks.generate }) }));
vi.mock("@/server/lib/sources/canonical-store", () => ({ getCanonicalStore: () => ({ lookupMirrors: mocks.lookup }) }));
vi.mock("@/server/lib/explore/reader-radar", () => ({ discoverySourceIds: async () => new Set(["a", "b"]) }));
vi.mock("@/server/lib/security/rate-limit", async (original) => ({
  ...await original<typeof import("@/server/lib/security/rate-limit")>(),
  checkRateLimit: async () => ({ success: true, headers: {} }),
}));
const ref = { sourceId: "a", mangaId: "one" };
const send = (body: unknown) => POST(new NextRequest("http://localhost/api/library/mappings", {
  method: "POST", body: JSON.stringify(body),
}));

it("checks source access on input and output and discloses only mapping fields without AI", async () => {
  mocks.lookup.mockResolvedValueOnce(["a", "b", "disabled"].map((sourceId) => ({
    canonicalId: "same", sourceId, sourceSlug: "one", sourceTitle: "internal",
  })));
  const response = await send([ref, { sourceId: "disabled", mangaId: "one" }]);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(mocks.lookup).toHaveBeenCalledWith([{ sourceId: "a", sourceSlug: "one" }]);
  expect((await response.json()).data).toEqual([
    { ...ref, canonicalId: "same" }, { sourceId: "b", mangaId: "one", canonicalId: "same" },
  ]);
  expect(mocks.generate).not.toHaveBeenCalled();
});

it("rejects private fields and oversized batches, and distinguishes storage failure from no matches", async () => {
  expect((await send([{ ...ref, savedTitleId: "local" }])).status).toBe(400);
  expect((await send(Array(101).fill(ref))).status).toBe(400);
  expect((await send([ref, { ...ref, sourceId: " " }])).status).toBe(400);
  mocks.lookup.mockRejectedValueOnce(new Error("offline"));
  expect((await send([ref])).status).toBe(503);
});
