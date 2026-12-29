import type { Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { getSourceCacheKey } from "../src/server/lib/cache/source-cache-key";
import { sourceContentCacheScope } from "../src/shared/sources/content-policy";
import { sourceRegistry } from "../src/shared/sources/source-registry";
import { expect, type Page } from "./fixtures";
import { withIsolatedRedis } from "./isolated-redis";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAB4AQAAAABNlUhbAAAAGklEQVR42mP8zwADTAyjzFHmKHOUOcrEYAIAkioB78sU6ikAAAAASUVORK5CYII=", "base64");

// Compile the real local route before the browser's eight-second mirror lookup deadline.
export async function warmMirror(page: Page, mangaId: string) {
  const path = "/api/sources/kiryuu/manga/" + mangaId + "/chapters";
  const response = await page.request.get(path, { timeout: 60_000 });
  expect(response.ok()).toBe(true);
  expect((await response.json()).data[0].mangaId).toBe(mangaId);
  await response.dispose();
  return path;
}

function edition(sourceId: string, numbers: number[]) {
  const id = randomUUID();
  const chapters = numbers.map(number => ({
    id: randomUUID(), mangaId: id, title: "Chapter " + number, number, date: "2026-01-01", isLocked: false,
  }));
  return { sourceId, id, chapters, path: (index = 0) => "/manga/" + sourceId + "/" + id + "/read/" + chapters[index].id };
}

interface ReaderFixture {
  mode?: "paged" | "vertical";
  format?: string;
  chapters?: number[];
  chapterTitles?: string[];
  stubRelated?: boolean;
  mirrors?: number[];
  pages?: number;
  interruptImage?: { page: number; release: Promise<void> };
  pageCounts?: number[];
  malformedTitle?: boolean;
}

export async function withReader(page: Page, baseURL: string | undefined, options: ReaderFixture,
  run: (main: ReturnType<typeof edition>, mirror: ReturnType<typeof edition>) => Promise<void>) {
  await withIsolatedRedis(baseURL, async seed => {
    const health = await page.request.get("/api/health");
    expect((await health.json()).redis).toMatch(/^(ok|slow)$/);
    const main = edition("shinigami", options.chapters ?? [12.5]);
    main.chapters.forEach((chapter, index) => { chapter.title = options.chapterTitles?.[index] ?? chapter.title; });
    const mirror = edition("kiryuu", options.mirrors ?? [12.5]);
    const canonicalId = randomUUID();
    const prefix = "yomirra:canonical:v1:";
    const keys = [];
    const expiresAt = Date.now() + 240_000;
    for (const { sourceId, id, chapters } of [main, mirror]) {
      const source = sourceRegistry.find(item => item.id === sourceId)!;
      const key = (op: string, params: string) => getSourceCacheKey(source, op, `${sourceContentCacheScope()}:${params}`);
      const title = "Komik uji " + sourceId;
      const mapping = prefix + "mapping:" + sourceId + ":" + id;
      keys.push(mapping);
      await seed(mapping, { id, canonicalId, sourceId, sourceSlug: id, sourceTitle: title,
        sourceUrl: "https://example.test/" + id, language: "id", matchConfidence: 1, lastVerifiedAt: new Date().toISOString() });
      await seed(key("manga", id), { expiresAt, data: { id, title, coverUrl: "", format: options.format ?? "manga",
        contentRating: "safe", isNsfw: false, description: "Sinopsis", genres: [], status: "ONGOING" } });
      await seed(key("chapters", id), { expiresAt, data: options.malformedTitle
        ? chapters.map(chapter => ({ ...chapter, title: { invalid: true } })) : chapters });
      for (const [position, chapter] of chapters.entries()) {
        const count = sourceId === main.sourceId ? options.pageCounts?.[position] : undefined;
        const pages = Array.from({ length: count ?? options.pages ?? 4 }, (_, index) => ({
          index: index + 1, url: "https://example.test/" + chapter.id + "/" + index + ".png", width: 80, height: 120,
        }));
        await seed(key("pages", JSON.stringify([id, chapter.id])), { expiresAt, data: { chapterId: chapter.id, pages } });
      }
    }
    await seed(prefix + "mapping-index:" + canonicalId, keys);
    await page.context().addCookies([{ name: "yomirra-source-languages", value: "id,en", url: baseURL! },
      { name: "yomirra-data-saver", value: "false", url: baseURL! }]);
    await page.addInitScript(mode => {
      if (sessionStorage.getItem("reader-fixture")) return;
      sessionStorage.setItem("reader-fixture", "1");
      localStorage.setItem("yomirra-onboarding", JSON.stringify({ state: { hasCompletedOnboarding: true }, version: 0 }));
      localStorage.setItem("yomirra-settings", JSON.stringify({ state: { checkOnAppStart: false }, version: 7 }));
      localStorage.setItem("yomirra-source-preferences", JSON.stringify({ state: { disabledSources: [] }, version: 2 }));
      if (mode) localStorage.setItem("manga-reader-settings", JSON.stringify({
        state: { preferences: { readingMode: mode, keepScreenAwake: false, toolbarBehavior: "always-visible" } }, version: 0,
      }));
    }, options.mode);
    await page.route("**/api/sources/nsfw-ids", route => route.fulfill({ json: { data: [] } }));
    let pending = options.interruptImage;
    const serveImage = async (route: Route) => {
      const url = new URL(route.request().url());
      const original = url.searchParams.get("url") ?? url.href;
      if (pending && original.includes(`/${main.chapters[0].id}/${pending.page - 1}.png`)) {
        const { release } = pending;
        pending = undefined;
        await release;
        return route.abort("internetdisconnected");
      }
      await route.fulfill({ contentType: "image/png", body: image });
    };
    await page.route("**/api/proxy/image?**", serveImage);
    await page.route("https://example.test/**", serveImage);
    await page.route("**/api/sources/health**", route => route.fulfill({ json: { data: {} } }));
    const ai: string[] = [];
    if (options.stubRelated) {
      await page.route("**/api/metadata/rating-batch", route => route.fulfill({ json: { data: {} } }));
      await page.route("**/api/sources/shinigami/latest**", route =>
        route.fulfill({ json: { data: { mangas: [], hasNextPage: false } } }));
      await page.route("**/api/search/related**", route => route.fulfill({ json: { data: [] } }));
    }
    page.on("request", req => {
      if (options.stubRelated && new URL(req.url()).pathname === "/api/search/related") return;
      if (/\/api\/(ai|search)\/|generativelanguage/.test(req.url())) ai.push(new URL(req.url()).pathname);
    });
    if (!options.malformedTitle) {
      for (const work of [main, mirror]) {
        const response = await page.request.get(work.path(), { timeout: 75_000 });
        expect((await response.text()).includes("Komik uji " + work.sourceId)).toBe(true);
      }
    }
    await run(main, mirror);
    expect(ai).toEqual([]);
  });
}
