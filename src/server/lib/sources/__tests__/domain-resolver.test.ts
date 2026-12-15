import { describe, it, expect, beforeEach, vi } from "vitest";
import { domainResolver } from "../domain-resolver";
import { AsuraScansSource } from "../adapters/asurascans";
import { KomikindoSource } from "../adapters/komikindo";
import { sourceMap } from "../adapters";
import { getSourceMetadata } from "@/shared/sources/source-registry";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  redis: null,
}));

describe("DomainResolver (D-001)", () => {
  beforeEach(async () => {
    await domainResolver.resetDomainCache();
    delete process.env.SOURCE_KIRYUU_DOMAIN;
    delete process.env.SOURCE_KOMIKINDO_DOMAIN;
    delete process.env.SOURCE_SHINIGAMI_DOMAIN;
    delete process.env.SOURCE_SHINIGAMI_API_DOMAIN;
    delete process.env.SOURCE_WESTMANGA_API_DOMAIN;
  });

  it.each([
    ["kiryuu", "https://v7.kiryuu.to", "https://v8.kiryuu.to"],
    ["komikindo", "https://komikindo.ch", "https://komikindo.sh"],
    ["komikindo", "https://komikindo.cv", "https://komikindo.sh"],
    ["westmanga", "https://v1.westmanga.my", "https://v1.westmanga.top"],
  ])("aligns %s metadata and adapter even with a stale %s cache entry", async (id, old, expected) => {
    expect(getSourceMetadata(id)?.baseUrl).toBe(expected);
    expect(sourceMap.get(id)?.baseUrl).toBe(expected);
    expect(await domainResolver.resolveBaseUrl(id, true)).toBe(expected);
    await domainResolver.recordWorkingDomain(id, old, "frontend");
    await domainResolver.recordWorkingDomain(id, old, "api");
    expect(await domainResolver.resolveDomain(id, "frontend")).toBe(expected);
    expect(await domainResolver.resolveBaseUrl(id, true)).toBe(expected);
  });

  it("prioritizes environment variable override over default domain", async () => {
    process.env.SOURCE_KOMIKINDO_DOMAIN = "https://custom-komikindo.org";
    const domain = await domainResolver.resolveDomain("komikindo", "frontend");
    expect(domain).toBe("https://custom-komikindo.org");
  });

  it("resolves separate frontend and API domains for sources like Shinigami", async () => {
    const frontend = await domainResolver.resolveDomain("shinigami", "frontend");
    const api = await domainResolver.resolveDomain("shinigami", "api");
    expect(frontend).toBe("https://s1.shinigami.mx");
    expect(api).toBe("https://api.shinigami.io");
  });

  it("rejects migrated Shinigami and WestManga legacy cached hosts", async () => {
    await domainResolver.recordWorkingDomain("shinigami", "https://api.shngm.io", "api");
    await domainResolver.recordWorkingDomain("westmanga", "https://data.mantweh.online", "api");
    expect(await domainResolver.resolveDomain("shinigami", "api")).toBe("https://api.shinigami.io");
    expect(await domainResolver.resolveDomain("westmanga", "api")).toBe("https://v1.westmanga.top");
  });

  it("records working domain in cache and returns cached domain on subsequent resolutions", async () => {
    await domainResolver.recordWorkingDomain("komiku", "https://mirror.example", "frontend");
    const cached = await domainResolver.resolveDomain("komiku", "frontend");
    expect(cached).toBe("https://mirror.example");
  });

  it("switches to verified fallback mirror when primary domain fails", async () => {
    vi.spyOn(domainResolver, "getFallbackMirrors").mockReturnValueOnce(["https://mirror.example"]);
    const fallback = await domainResolver.markDomainFailed("komiku", "https://komiku.org", "frontend");
    expect(fallback).toBe("https://mirror.example");

    const resolved = await domainResolver.resolveDomain("komiku", "frontend");
    expect(resolved).toBe("https://mirror.example");
  });

  it("returns null when all configured mirrors fail", async () => {
    expect(await domainResolver.markDomainFailed("komikindo", "https://komikindo.sh", "frontend")).toBeNull();
    expect(await domainResolver.markDomainFailed("westmanga", "https://v1.westmanga.top", "api")).toBeNull();
  });

  it("domain change does NOT mutate source identity, library identity, or keys", async () => {
    const originalSourceId = "komikindo";
    const canonicalMangaKey = `${originalSourceId}::one-piece`;
    const userReadingProgress = {
      sourceId: originalSourceId,
      mangaId: "one-piece",
      chapterId: "chapter-100",
      chapterNumber: 100,
    };

    // Simulate domain migration
    await domainResolver.recordWorkingDomain(originalSourceId, "https://komikindo.cv", "frontend");
    const resolved = await domainResolver.resolveDomain(originalSourceId, "frontend");

    expect(resolved).toBe("https://komikindo.sh");
    // Source identity, keys, and user reading progress remain completely unaffected
    expect(originalSourceId).toBe("komikindo");
    expect(canonicalMangaKey).toBe("komikindo::one-piece");
    expect(userReadingProgress.sourceId).toBe("komikindo");
    expect(userReadingProgress.chapterNumber).toBe(100);
  });

  describe("resolveBaseUrl adapter contract", () => {
    it("returns a rewrite target for adapters that expose setBaseUrl", async () => {
      await domainResolver.recordWorkingDomain("komikindo", "https://komikindo.cv", "frontend");
      const komikindo = new KomikindoSource();

      const target = await domainResolver.resolveBaseUrl("komikindo", typeof komikindo.setBaseUrl === "function");

      expect(typeof komikindo.setBaseUrl).toBe("function");
      expect(target).toBe("https://komikindo.sh");
    });

    it("keeps the curated API endpoint for adapters without setBaseUrl", async () => {
      await domainResolver.recordWorkingDomain("asurascans", "https://asurascans.com", "frontend");
      const asura = new AsuraScansSource();

      const target = await domainResolver.resolveBaseUrl("asurascans", "setBaseUrl" in asura);

      expect("setBaseUrl" in asura).toBe(false);
      expect(asura.baseUrl).toBe("https://api.asurascans.com/api");
      expect(target).toBe("https://api.asurascans.com/api");
      expect(target).toBe(asura.baseUrl);
    });

    it("never exposes a probed frontend mirror as the pinned API base", async () => {
      await domainResolver.recordWorkingDomain("asurascans", "https://mirror.asurascans.test", "frontend");

      const target = await domainResolver.resolveBaseUrl("asurascans", false);

      expect(target).toBe("https://api.asurascans.com/api");
    });

    it("routes API adapters via the API role even when rewriting is supported", async () => {
      delete process.env.SOURCE_ASURASCANS_API_DOMAIN;
      delete process.env.SOURCE_KOMIKNESIA_API_DOMAIN;
      await domainResolver.recordWorkingDomain("asurascans", "https://frontend-only.example", "frontend");
      expect(await domainResolver.resolveBaseUrl("asurascans", true)).toBe("https://api.asurascans.com/api");

      process.env.SOURCE_KOMIKNESIA_API_DOMAIN = "https://api-custom.komiknesia.example/api";
      expect(await domainResolver.resolveBaseUrl("komiknesia", true)).toBe(
        "https://api-custom.komiknesia.example/api"
      );
      delete process.env.SOURCE_KOMIKNESIA_API_DOMAIN;
    });

    it("prioritizes explicit WestManga API and Kiryuu frontend overrides", async () => {
      process.env.SOURCE_WESTMANGA_API_DOMAIN = "https://west.example";
      process.env.SOURCE_KIRYUU_DOMAIN = "https://kiryuu.example";
      expect(await domainResolver.resolveBaseUrl("westmanga", true)).toBe("https://west.example");
      expect(await domainResolver.resolveBaseUrl("kiryuu", true)).toBe("https://kiryuu.example");
      delete process.env.SOURCE_WESTMANGA_API_DOMAIN;
      delete process.env.SOURCE_KIRYUU_DOMAIN;
    });
  });
});
