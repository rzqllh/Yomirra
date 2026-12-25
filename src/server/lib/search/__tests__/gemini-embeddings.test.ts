import { afterEach, beforeEach, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue(null),
  set: vi.fn().mockResolvedValue("OK"),
}));
vi.mock("@/server/config/env", () => ({ env: { GEMINI_API_KEY: "fixture-key" } }));
vi.mock("@/server/lib/cache/redis", () => ({ redis }));
const admission=vi.hoisted(()=>vi.fn().mockResolvedValue(true));
vi.mock("@/server/lib/cache/optional-service-budget",()=>({reserveOptionalService:admission}));
const vector=Array.from({length:768},(_,i)=>i===0?1:2);

import { embedSearchText, isSemanticEmbeddingConfigured } from "../gemini-embeddings";

beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubEnv("YOMIRRA_GEMINI_FREE_CONFIRMED","yes");
  vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED","yes");
  admission.mockResolvedValue(true);
  redis.get.mockResolvedValue(null);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("coalesces identical work, sheds excess keys, and admits work after completion", async () => {
  const pending = Promise.withResolvers<string>();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  redis.get.mockImplementation(() => pending.promise);
  const shared = embedSearchText(" same title ");
  const duplicate = embedSearchText("same title");
  const unique = Array.from({ length: 7 }, (_, i) => embedSearchText("title " + i));
  await expect(embedSearchText("overflow")).resolves.toBeNull();
  expect(redis.get).toHaveBeenCalledTimes(8);
  pending.resolve(JSON.stringify(vector));
  expect(await Promise.all([shared, duplicate, ...unique])).toEqual(Array(9).fill(vector));
  await expect(embedSearchText("overflow")).resolves.toEqual(vector);
  expect(redis.get).toHaveBeenCalledTimes(9);
  expect(fetchMock).not.toHaveBeenCalled();
});

it("never spends quota on misses, invalid vectors or Redis outages even with both legacy flags", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  redis.get.mockResolvedValueOnce(JSON.stringify(vector)).mockResolvedValueOnce(null)
    .mockResolvedValueOnce("[1]").mockResolvedValueOnce("{").mockRejectedValueOnce(new Error("offline"));
  expect(await embedSearchText("cached")).toEqual(vector);
  for (const key of ["uncached", "short", "invalid", "offline"]) expect(await embedSearchText(key)).toBeNull();
  expect(admission).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
  expect(redis.set).not.toHaveBeenCalled();
});

it("fails closed when free-tier or public Gemini flags are not explicitly confirmed", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);

  expect(isSemanticEmbeddingConfigured()).toBe(true);

  vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", "no");
  expect(isSemanticEmbeddingConfigured()).toBe(false);
  await expect(embedSearchText("blocked-by-public-gate")).resolves.toBeNull();

  vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", "yes");
  vi.stubEnv("YOMIRRA_GEMINI_FREE_CONFIRMED", "");
  expect(isSemanticEmbeddingConfigured()).toBe(false);
  await expect(embedSearchText("blocked-by-free-tier-gate")).resolves.toBeNull();

  expect(redis.get).not.toHaveBeenCalled();
  expect(admission).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});
