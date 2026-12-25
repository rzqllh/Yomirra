import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { getGeminiGateway, MockGeminiGateway, resetGeminiGatewayForTesting } from "@/server/lib/ai/gemini-gateway";
import { getEditorialStore } from "@/server/lib/explore/editorial-store";
import { buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { setCanonicalStoreForTesting, MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { GET } from "@/app/api/explore/shelves/route";

vi.mock("@/server/lib/cache/redis", () => ({ isRedisConfigured: false }));
vi.mock("@/server/lib/sources/runtime-sources", async () => {
  const { sourceRegistry } = await import("@/shared/sources/source-registry");
  return { getRuntimeSources: async () => sourceRegistry };
});
afterEach(() => {
  vi.restoreAllMocks();
  setCanonicalStoreForTesting(null);
  resetGeminiGatewayForTesting();
});
const sourceId = "shinigami";
const load = (source = "all", disabled: string[] = []) => GET(new NextRequest(
  "http://localhost/api/explore/shelves?source=" + source,
  { headers: { cookie: "yomirra-disabled-sources=" + encodeURIComponent(JSON.stringify(disabled)) } },
));

it("reads the current ordered public titles only and never enters the gateway", async () => {
  const gateway = getGeminiGateway();
  expect(gateway).toBeInstanceOf(MockGeminiGateway);
  const generate = vi.spyOn(gateway, "generate");
  const catalog = new MemoryCanonicalStore();
  setCanonicalStoreForTesting(catalog);
  const at = new Date().toISOString();
  for (const id of ["a", "b", "blocked"]) {
    const entry = { sourceId, sourceSlug: id, title: id };
    await catalog.upsertSeries({ ...buildCanonicalSeries(entry, at, id), enrichmentVersion: 1,
      vibeTags: id === "blocked" ? ["hentai"] : ["adventure"] });
    await catalog.upsertMapping(buildSourceMapping(entry, id, 1, at));
  }
  vi.spyOn(getEditorialStore(), "active").mockResolvedValue({
    activeFrom: at, activeUntil: new Date(Date.now() + 60000).toISOString(),
    shelves: [
      { slug: "first", title: "Kisah Romantis", canonicalIds: ["b", "deleted", "a", "b"] },
      { slug: "missing", title: "Last", canonicalIds: ["deleted"] },
      { slug: "unsafe", title: "Unsafe", canonicalIds: ["blocked"] },
      { slug: "same-books", title: "Other", canonicalIds: ["a", "b", "blocked"] },
      { slug: "same-heading", title: "KISAH   romantis", canonicalIds: ["b"] },
      { slug: "last", title: "Last", canonicalIds: ["a"] },
    ],
  });
  const response = await load();
  expect(response.headers.get("cache-control")).toContain("private");
  expect((await response.json()).data).toMatchObject([
    { slug: "first", items: [{ manga: { id: "b" } }, { manga: { id: "a" } }] },
    { slug: "last", items: [{ manga: { id: "a" } }] },
  ]);
  expect(await (await load("all", [sourceId])).json()).toEqual({ data: [] });
  expect(await (await load("unknown")).json()).toEqual({ data: [] });
  expect(generate).not.toHaveBeenCalled();
});

it("distinguishes an empty edition from a failed read", async () => {
  expect((await load("")).status).toBe(400);
  expect(await (await load()).json()).toEqual({ data: [] });
  vi.spyOn(getEditorialStore(), "active").mockRejectedValueOnce(new Error("private"));
  const response = await load();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("private");
});
