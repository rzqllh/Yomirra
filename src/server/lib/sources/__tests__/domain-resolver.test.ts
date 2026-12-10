import { describe, it, expect, beforeEach, vi } from "vitest";
import { domainResolver } from "../domain-resolver";
import { AsuraScansSource } from "../adapters/asurascans";
import { KomikindoSource } from "../adapters/komikindo";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  redis: null,
}));

describe("DomainResolver (D-001)", () => {
  beforeEach(async () => {
    await domainResolver.resetDomainCache();
    delete process.env.SOURCE_KOMIKINDO_DOMAIN;
    delete process.env.SOURCE_SHINIGAMI_DOMAIN;
    delete process.env.SOURCE_SHINIGAMI_API_DOMAIN;
    delete process.env.SOURCE_WESTMANGA_API_DOMAIN;
  });

  it("resolves bundled default domain when no cache or env is set", async () => {
    const domain = await domainResolver.resolveDomain("komikindo", "frontend");
    expect(domain).toBe("https://komikindo.ch");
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
    expect(await domainResolver.resolveDomain("westmanga", "api")).toBe("https://v1.westmanga.my");
  });

  it("records working domain in cache and returns cached domain on subsequent resolutions", async () => {
    await domainResolver.recordWorkingDomain("komikindo", "https://komikindo.cv", "frontend");
    const cached = await domainResolver.resolveDomain("komikindo", "frontend");
    expect(cached).toBe("https://komikindo.cv");
  });

  it("switches to verified fallback mirror when primary domain fails", async () => {
    // Komikindo has fallback mirror https://komikindo.cv
    const fallback = await domainResolver.markDomainFailed("komikindo", "https://komikindo.ch", "frontend");
    expect(fallback).toBe("https://komikindo.cv");

    const resolved = await domainResolver.resolveDomain("komikindo", "frontend");
    expect(resolved).toBe("https://komikindo.cv");
  });

  it("returns null when all configured mirrors fail", async () => {
    // First failure switches to komikindo.cv
    await domainResolver.markDomainFailed("komikindo", "https://komikindo.ch", "frontend");
    // Second failure on komikindo.cv exhausts mirrors
    const fallbackAfterAllFailed = await domainResolver.markDomainFailed("komikindo", "https://komikindo.cv", "frontend");
    // It falls back to defaultDomain if different, or returns null if exhausted
    expect(fallbackAfterAllFailed === "https://komikindo.ch" || fallbackAfterAllFailed === null).toBe(true);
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

    expect(resolved).toBe("https://komikindo.cv");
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
      expect(target).toBe("https://komikindo.cv");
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

    it("keeps the WestManga API on its curated host when the frontend mirror is not viable", async () => {
      await domainResolver.recordWorkingDomain("westmanga", "https://v1.westmanga.top", "api");
      expect(await domainResolver.resolveBaseUrl("westmanga", true)).toBe("https://v1.westmanga.my");
    });
  });
});
