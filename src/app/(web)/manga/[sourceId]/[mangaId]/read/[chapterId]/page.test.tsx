import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createHash } from "node:crypto";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type { ReaderView } from "@/components/reader/reader-view";
import ReaderPage from "./page";
import { loadSourceChapters, loadSourceDetail, loadSourcePages } from "@/server/lib/sources/content-access";
import { SourceError } from "@/server/lib/sources/error";
import { queryCatalogIndex } from "@/server/lib/catalog/catalog-index";
import { withChapterFallbackConsent } from "@/shared/lib/chapter-fallback-consent";
import { endNavigationIntent, beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { getReaderHref } from "@/shared/lib/routes";
import type { CatalogSourceBinding } from "@/shared/catalog/catalog-query-engine";
import type { ChapterPages, MangaDetail } from "@/shared/sources/source-types";

const client = vi.hoisted(() => ({ chapters: vi.fn(), pages: vi.fn(), router: { replace: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => client.router }));
vi.mock("@/shared/api-client", () => ({ apiClient: { getChapters: client.chapters, pagesQuery: () => ({ queryFn: client.pages }) } }));
vi.mock("@/shared/store/settings-store", () => ({ useSettingsStore: { getState: () => ({}) } }));
vi.mock("@/shared/store/source-preferences-store", () => ({ useSourcePreferencesStore: { getState: () => ({ disabledSources: [] }) } }));
vi.mock("@/server/lib/catalog/catalog-index", () => ({ queryCatalogIndex: vi.fn() }));

vi.mock("@/server/lib/sources/content-access", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/lib/sources/content-access")>(),
  getServerReadOptions: async () => ({}),
  loadSourceDetail: vi.fn(),
  loadSourceChapters: vi.fn(),
  loadSourcePages: vi.fn(),
}));
vi.mock("@/server/lib/sources/source-manager", () => ({
  sourceManager: { getSource: async (id: string) => ({ id, baseUrl: "https://example.com", capabilities: { directParentVerification: id === "mangadex" } }) },
}));
vi.mock("@/server/lib/sources/server-manifest", () => ({
  getManifestUrlFromCookie: async () => undefined,
}));
vi.mock("@/server/lib/sign-proxy-url", () => ({
  signChapterImages: (chapter: ChapterPages) => ({
    ...chapter, pages: chapter.pages.map((page) => ({ ...page, url: `signed:${page.url}` })),
  }),
}));
vi.mock("@/components/reader/reader-view", () => ({ ReaderView: () => null }));
vi.mock("@/components/reader/reader-shell", () => ({ ReaderShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/komik/dead-source-recovery", () => ({
  DeadSourceRecovery: ({ health }: { health?: { status?: string; errorCode?: string } }) => (
    <div data-testid="dead-source-recovery" data-status={health?.status} data-code={health?.errorCode} />
  ),
}));

type ReaderProps = ComponentProps<typeof ReaderView>;
const chapter = { id: "chapter", mangaId: "title", number: 1, title: "One", date: "" };
const rawPage = { index: 0, url: "https://example.com/comic.jpg" };
const primary = { sourceId: "shinigami", mangaId: "title", chapterId: "chapter" };
const alternate = { sourceId: "komiku", mangaId: "alternate-title", chapterId: "alternate-chapter" };
const detail = { id: primary.mangaId, title: "Manga", contentRating: "safe" } as MangaDetail;
const renderReader = (searchParams: Awaited<Parameters<typeof ReaderPage>[0]["searchParams"]> = {}, params = primary) => ReaderPage({
  params: Promise.resolve(params),
  searchParams: Promise.resolve(searchParams),
}) as Promise<ReactElement<ReaderProps>>;

describe("Reader page prefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    vi.mocked(loadSourceDetail).mockResolvedValue(detail);
  });

  afterEach(() => vi.useRealTimers());

  it("keeps the komiku-ii SSR reader path aligned with chapter pages", async () => {
    const komikuParams = { sourceId: "komiku-ii", mangaId: "work-1", chapterId: "ch-1" };
    vi.mocked(loadSourceDetail).mockResolvedValue({
      id: "work-1",
      title: "Komiku II fixture",
      contentRating: "unknown",
    } as MangaDetail);
    vi.mocked(loadSourceChapters).mockResolvedValue([{ ...chapter, id: "ch-1", mangaId: "work-1" }]);
    vi.mocked(loadSourcePages).mockResolvedValue({ chapterId: "ch-1", pages: [rawPage] });

    const result = await renderReader({}, komikuParams);

    expect(result.props.initialPages).toEqual([{ ...rawPage, url: `signed:${rawPage.url}` }]);
    expect(result.props.mangaId).toBe("work-1");
  });

  it("decodes komiku-ii numericId::slug params on SSR reader", async () => {
    const encodedParams = {
      sourceId: "komiku-ii",
      mangaId: "515214%3A%3Aore-no-vaccine-dake-ga-zombie-shita-sekai-wo-sukueru",
      chapterId: "515214%3A%3A565688",
    };
    const decodedMangaId = "515214::ore-no-vaccine-dake-ga-zombie-shita-sekai-wo-sukueru";
    const decodedChapterId = "515214::565688";
    vi.mocked(loadSourceDetail).mockResolvedValue({
      id: decodedMangaId,
      title: "Ore no Vaccine",
      isNsfw: true,
      contentRating: "erotica",
    } as MangaDetail);
    vi.mocked(loadSourceChapters).mockResolvedValue([{ ...chapter, id: decodedChapterId, mangaId: decodedMangaId }]);
    vi.mocked(loadSourcePages).mockResolvedValue({ chapterId: decodedChapterId, pages: [rawPage] });

    const result = await renderReader({}, encodedParams);

    expect(result.props.mangaId).toBe(decodedMangaId);
    expect(result.props.chapterId).toBe(decodedChapterId);
    expect(result.props.initialPages).toEqual([{ ...rawPage, url: `signed:${rawPage.url}` }]);
  });
  it("waits for verified chapter metadata and signs a copy", async () => {
    const pages = [rawPage];
    vi.mocked(loadSourceChapters).mockImplementation(() =>
      new Promise((resolve) => setTimeout(() => resolve([chapter]), 400))
    );
    vi.mocked(loadSourcePages).mockImplementation(() =>
      new Promise((resolve) => setTimeout(() => resolve({ chapterId: "chapter", pages }), 100))
    );
    const result = renderReader();
    await vi.advanceTimersByTimeAsync(399);
    expect(loadSourcePages).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(101);

    expect((await result).props.initialPages).toEqual([{ ...rawPage, url: `signed:${rawPage.url}` }]);
    expect(pages[0]).toBe(rawPage);
  });

  it("returns a neutral unavailable state for denied detail without pages or title", async () => {
    vi.mocked(loadSourceDetail).mockRejectedValue(new SourceError("Private fixture", {
      code: "CONTENT_RESTRICTED", sourceId: primary.sourceId, statusCode: 403,
    }));
    vi.mocked(loadSourceChapters).mockResolvedValue([chapter]);
    render(await renderReader());
    expect(screen.getByText("Bacaan tidak tersedia")).toBeTruthy();
    expect(screen.queryByText(/Private fixture|disembunyikan|pengaturan konten/i)).toBeNull();
    expect(loadSourcePages).not.toHaveBeenCalled();
    expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it("renders the locked state without requesting pages", async () => {
    vi.mocked(loadSourceChapters).mockResolvedValue([{ ...chapter, isLocked: true }]);
    expect((await renderReader()).props.initialPages).toBeNull();
    expect(loadSourcePages).not.toHaveBeenCalled();
  });

  it("renders with the existing client fallback when pages exceed the deadline", async () => {
    vi.mocked(loadSourceChapters).mockResolvedValue([chapter]);
    vi.mocked(loadSourcePages).mockImplementation(() =>
      new Promise((resolve) => setTimeout(() => resolve({ chapterId: "chapter", pages: [rawPage] }), 1000))
    );
    const result = renderReader();
    await vi.advanceTimersByTimeAsync(250);
    expect((await result).props.initialPages).toBeNull();
  });

  it("routes NOT_CONFIGURED reader failures to DeadSourceRecovery without querying catalog", async () => {
    vi.mocked(loadSourceChapters).mockRejectedValue(
      new SourceError("Kebijakan akses MangaDex belum tersedia", {
        code: "NOT_CONFIGURED",
        sourceId: "mangadex",
        stage: "pages",
        statusCode: 503,
      }),
    );

    render(await renderReader({}, { ...primary, sourceId: "mangadex" }));

    const recoveryEl = screen.getByTestId("dead-source-recovery");
    expect(recoveryEl.getAttribute("data-status")).toBe("DEGRADED");
    expect(recoveryEl.getAttribute("data-code")).toBe("NOT_CONFIGURED");
    expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it("renders both Kembali ke Detail and Cari di sumber lain in fallback EmptyState for UNKNOWN errors", async () => {
    vi.mocked(loadSourceDetail).mockRejectedValue(
      new SourceError("Unexpected failure", {
        code: "UNKNOWN",
        sourceId: primary.sourceId,
        stage: "detail",
        statusCode: 500,
      }),
    );

    render(await renderReader());

    expect(screen.getByRole("link", { name: "Kembali ke Detail" }).getAttribute("href")).toBe(
      `/manga/${primary.sourceId}/${primary.mangaId}`,
    );
    expect(screen.getByRole("link", { name: /Cari di sumber lain/i }).getAttribute("href")).toBe(
      "/search?q=title",
    );
  });
});

describe("Reader page recovery during primary metadata outage", () => {
  const workId = "verified-work";
  const returnTo = `/catalog/work/${workId}`;
  const readerHref = getReaderHref(primary.sourceId, primary.mangaId, primary.chapterId, returnTo);
  const searchParams = { returnTo, fallbackLaunch: "a0000000-0000-4000-8000-000000000000" };
  const outage = new SourceError("Provider down", { code: "SOURCE_DOWN", sourceId: primary.sourceId, statusCode: 503 });
  const binding = (ref: typeof primary): CatalogSourceBinding => ({
    bindingId: ref.sourceId, workId, sourceId: ref.sourceId, sourceMangaId: ref.mangaId,
    language: "id", confidence: "CONFIRMED", isAvailable: ref !== primary,
  });
  const primaryBinding = binding(primary);
  const alternateBinding = binding(alternate);
  const catalog = (bindings: CatalogSourceBinding[], contentRating = "safe") => vi.mocked(queryCatalogIndex).mockResolvedValue({
    available: true, result: { items: [{ workId, contentRating, isNsfw: false, bindings }] },
  } as Awaited<ReturnType<typeof queryCatalogIndex>>);
  const review = (current = primary) => {
    const evidence = JSON.stringify({ version: 1, groups: [{
      workId, id: "reviewed-group", language: "id", evidence: `sha256:${"a".repeat(64)}`, bindings: [current, alternate],
    }] });
    vi.stubEnv("YOMIRRA_REVIEWED_CHAPTER_EVIDENCE", evidence);
    vi.stubEnv("YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256", createHash("sha256").update(evidence).digest("hex"));
  };
  const optIn = () => {
    window.history.replaceState({}, "", withChapterFallbackConsent(readerHref, workId, primary));
    return { returnTo, fallbackLaunch: new URLSearchParams(window.location.search).get("fallbackLaunch")! };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    endNavigationIntent();
    window.sessionStorage.clear();
    window.history.replaceState({}, "", readerHref);
    review();
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    catalog([primaryBinding, alternateBinding]);
    vi.mocked(loadSourceDetail).mockResolvedValue(detail);
    vi.mocked(loadSourceChapters).mockResolvedValue([chapter]);
    client.chapters.mockResolvedValue([{ ...chapter, id: alternate.chapterId, mangaId: alternate.mangaId, language: "id" }]);
    client.pages.mockResolvedValue({ chapterId: alternate.chapterId, pages: [rawPage] });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it.each(["detail", "chapters", "both"])("recovers a %s outage using an unavailable but confirmed primary binding", async missing => {
    if (missing !== "chapters") vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    if (missing !== "detail") vi.mocked(loadSourceChapters).mockRejectedValue(outage);
    render(await renderReader(optIn()));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(queryCatalogIndex).toHaveBeenCalledWith(expect.objectContaining({ workIds: [workId], hideNsfw: true }));
    expect(loadSourcePages).not.toHaveBeenCalled();
    expect(client.chapters).toHaveBeenCalledWith(alternate.sourceId, alternate.mangaId, expect.anything());
    expect(client.pages).toHaveBeenCalledOnce();
    expect(client.router.replace).toHaveBeenCalledExactlyOnceWith(getReaderHref(alternate.sourceId, alternate.mangaId, alternate.chapterId, returnTo));
  });

  it("does not treat a URL launch marker as consent", async () => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    const href = `${readerHref}&fallbackLaunch=${searchParams.fallbackLaunch}`;
    window.history.replaceState({}, "", href);
    render(await renderReader(searchParams));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(queryCatalogIndex).toHaveBeenCalledOnce();
    expect(client.chapters).not.toHaveBeenCalled();
    expect(client.router.replace).not.toHaveBeenCalled();
  });

  it.each([
    ["no launch", { returnTo }],
    ["duplicate launch", { ...searchParams, fallbackLaunch: [searchParams.fallbackLaunch] }],
    ["invalid return", { ...searchParams, returnTo: "https://other.test/catalog/work/verified-work" }],
    ["wrong work", { ...searchParams, returnTo: "/catalog/work/other" }],
  ])("does not query catalog evidence for %s", async (_reason, params) => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    await renderReader(params);
    expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it.each(["CONTENT_RESTRICTED", "UPSTREAM_BLOCKED", "CONTENT_NOT_FOUND", "CHAPTER_UNAVAILABLE", "SOURCE_DISABLED", "MAPPING_UNAVAILABLE"] as const)(
    "rejects %s even if the other metadata request failed first with an outage", async code => {
      vi.mocked(loadSourceDetail).mockRejectedValue(outage);
      vi.mocked(loadSourceChapters).mockRejectedValue(new SourceError("Denied", { code, sourceId: primary.sourceId }));
      await renderReader(searchParams);
      expect(queryCatalogIndex).not.toHaveBeenCalled();
    },
  );

  it.each([
    { reason: "missing", chapters: [] },
    { reason: "locked", chapters: [{ ...chapter, isLocked: true }] },
    { reason: "mismatched", chapters: [{ ...chapter, mangaId: "wrong-parent" }] },
    { reason: "ambiguous", chapters: [chapter, chapter] },
  ])("stays closed when the available chapter is $reason", async ({ chapters }) => {
      vi.mocked(loadSourceDetail).mockRejectedValue(outage);
      vi.mocked(loadSourceChapters).mockResolvedValue(chapters);
      await renderReader(searchParams);
      expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it("does not substitute catalog identity for MangaDex removal and scanlation checks", async () => {
    const mangaDex = { ...primary, sourceId: "mangadex" };
    review(mangaDex);
    catalog([{ ...binding(mangaDex), isAvailable: false }, alternateBinding]);
    vi.mocked(loadSourceChapters).mockRejectedValue(new SourceError("Provider down", { code: "SOURCE_DOWN", sourceId: mangaDex.sourceId }));
    await renderReader(searchParams, mangaDex);
    expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it.each([
    ["unconfirmed primary", [{ ...primaryBinding, confidence: "HIGH_CONFIDENCE" }, alternateBinding]],
    ["no current binding", [alternateBinding]],
    ["no attested language", [{ ...primaryBinding, language: undefined }, alternateBinding]],
    ["language mismatch", [primaryBinding, { ...alternateBinding, language: "en" }]],
    ["unavailable alternate", [primaryBinding, { ...alternateBinding, isAvailable: false }]],
    ["restricted alternate", [primaryBinding, { ...alternateBinding, isNsfw: true }]],
    ["restricted work", [primaryBinding, alternateBinding], "erotica"],
  ] satisfies [string, CatalogSourceBinding[], string?][])("stays closed for %s", async (_reason, bindings, rating?) => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    catalog(bindings, rating);
    const result = await renderReader(searchParams);
    expect(queryCatalogIndex).toHaveBeenCalledOnce();
    expect((result.props as { children?: ReactNode[] }).children?.[0]).toBeUndefined();
  });

  it.each(["inactive catalog", "unapproved reviewed evidence", "unreviewed chapter"])("does not accept %s", async invalid => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    if (invalid === "inactive catalog") vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    else if (invalid === "unapproved reviewed evidence") vi.stubEnv("YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256", "0".repeat(64));
    else review({ ...primary, chapterId: "unrelated-chapter" });
    await renderReader(searchParams);
    expect(queryCatalogIndex).not.toHaveBeenCalled();
  });

  it("does not navigate after the user leaves during alternate page verification", async () => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    client.pages.mockImplementation(async () => {
      beginNavigationIntent("/library");
      return { chapterId: alternate.chapterId, pages: [rawPage] };
    });
    render(await renderReader(optIn()));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(client.pages).toHaveBeenCalledOnce();
    expect(client.router.replace).not.toHaveBeenCalled();
  });

  it.each(["wrong chapter", "empty pages"])("does not navigate to an alternate with %s", async invalid => {
    vi.mocked(loadSourceDetail).mockRejectedValue(outage);
    client.pages.mockResolvedValue(invalid === "wrong chapter"
      ? { chapterId: primary.chapterId, pages: [rawPage] }
      : { chapterId: alternate.chapterId, pages: [] });
    render(await renderReader(optIn()));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(client.pages).toHaveBeenCalledOnce();
    expect(client.router.replace).not.toHaveBeenCalled();
  });
});
