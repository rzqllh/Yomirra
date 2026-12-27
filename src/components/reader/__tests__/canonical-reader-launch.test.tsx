import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ComponentProps, type ReactNode, StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalChapterList } from "@/components/komik/canonical-chapter-list";
import { consumeChapterFallbackConsent, withChapterFallbackConsent } from "@/shared/lib/chapter-fallback-consent";
import { beginNavigationIntent, endNavigationIntent } from "@/shared/lib/navigation-intent";
import { getReaderHref } from "@/shared/lib/routes";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { getReaderChapterHref } from "../reader-navigation";
import { ReaderView } from "../reader-view";

const mocks = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), chapters: vi.fn(), pages: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("@/shared/api-client", () => ({ apiClient: {
  getChapters: mocks.chapters,
  pagesQuery: (sourceId: string, mangaId: string, chapterId: string) => ({
    queryKey: ["pages", sourceId, mangaId, chapterId],
    queryFn: () => mocks.pages(sourceId, mangaId, chapterId),
  }),
} }));
vi.mock("@/shared/hooks/use-alternate-source", () => ({ useAlternateSource: () => ({}) }));
vi.mock("@/components/komik/alternate-source-modal", () => ({ AlternateSourceModal: () => null }));
vi.mock("@/components/komik/content-access-boundary", () => ({ ContentAccessBoundary: ({ children }: { children: ReactNode }) => children }));
vi.mock("../reader-shell", () => ({ ReaderShell: ({ children }: { children: ReactNode }) => children }));
vi.mock("../continuous-vertical-reader", () => ({ ContinuousVerticalReader: ({ onCurrentChapterImageFailure }: {
  onCurrentChapterImageFailure: () => void;
}) => <button onClick={onCurrentChapterImageFailure}>Permanent image failure</button> }));
vi.mock("../paged-reader", () => ({ PagedReader: ({ onCurrentChapterImageFailure }: {
  onCurrentChapterImageFailure: () => void;
}) => <button onClick={onCurrentChapterImageFailure}>Permanent image failure</button> }));

const workId = "work-1";
const returnTo = `/catalog/work/${workId}`;
const primary = { sourceId: "primary", mangaId: "main%20literal", chapterId: "chapter/one" };
const empty = { sourceId: "empty", mangaId: "other", chapterId: "one-empty" };
const alternate = { sourceId: "alternate", mangaId: "different", chapterId: "one-alternate" };
const bindings = [primary, empty, alternate];
const readerHref = getReaderHref(primary.sourceId, primary.mangaId, primary.chapterId, returnTo);
const alternateHref = getReaderHref(alternate.sourceId, alternate.mangaId, alternate.chapterId, returnTo);
const pages = [{ index: 0, url: "/image.png" }];
const chapters = (binding: typeof primary) => [{ id: binding.chapterId, mangaId: binding.mangaId, language: "en", number: 1, title: "Chapter 1", date: "" }];

function mount(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<StrictMode><QueryClientProvider client={client}>{children}</QueryClientProvider></StrictMode>);
}

function mountReader(initialPages: ComponentProps<typeof ReaderView>["initialPages"], optIn = true) {
  window.history.replaceState({}, "", optIn ? withChapterFallbackConsent(readerHref, workId, primary) : readerHref);
  return mount(<ReaderView {...primary} initialPages={initialPages} initialChapters={chapters(primary)}
    initialDetail={{ title: "Title" } as ComponentProps<typeof ReaderView>["initialDetail"]}
    returnTo={returnTo} verifiedFallback={{ workId, language: "en", alternatives: [empty, alternate] }} />);
}

function mountList() {
  return mount(<CanonicalChapterList workId={workId} returnTo={returnTo}
    sources={bindings.map(binding => ({ ...binding, name: binding.sourceId, language: "en" }))}
    reviewed={[{ workId, id: "one", language: "en", evidence: "reviewed", bindings }]} />);
}

beforeEach(() => {
  vi.resetAllMocks();
  endNavigationIntent();
  window.history.replaceState({}, "", returnTo);
  window.sessionStorage.clear();
  useSettingsStore.setState({ perTitleSourcePreferences: {}, globalSourceOrder: bindings.map(binding => binding.sourceId) });
  useLibraryStore.setState({ items: {} });
  useSourcePreferencesStore.setState({ disabledSources: [] });
  mocks.chapters.mockImplementation(async (sourceId: string) => chapters(bindings.find(binding => binding.sourceId === sourceId)!));
  mocks.pages.mockImplementation(async (sourceId: string, _mangaId: string, chapterId: string) => ({ chapterId, pages: sourceId === empty.sourceId ? [] : pages }));
});

describe("canonical reader launches", () => {
  it("consumes only the latest exact opt-in launch, once", () => {
    const stale = withChapterFallbackConsent(readerHref, workId, primary);
    const current = withChapterFallbackConsent(readerHref, workId, primary);
    for (const href of [stale, readerHref]) {
      window.history.replaceState({}, "", href);
      expect(consumeChapterFallbackConsent(workId, primary)).toBe(false);
    }
    window.history.replaceState({}, "", current);
    expect(consumeChapterFallbackConsent(workId, { ...primary, chapterId: "other" })).toBe(false);
    expect(consumeChapterFallbackConsent(workId, { ...primary, mangaId: "main literal" })).toBe(false);
    expect(consumeChapterFallbackConsent("other-work", primary)).toBe(false);
    expect(consumeChapterFallbackConsent(workId, primary)).toBe(true);
    expect(consumeChapterFallbackConsent(workId, primary)).toBe(false);
  });

  it.each(["turn off opt-in", "leave the catalog"])("cancels an in-flight launch when users %s", async change => {
    let finish!: (value: unknown) => void;
    mocks.pages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mountList();
    const optIn = await screen.findByRole("checkbox");
    fireEvent.click(optIn);
    fireEvent.click(screen.getByRole("button", { name: "Baca di primary" }));
    await waitFor(() => expect(mocks.pages).toHaveBeenCalledTimes(1));
    if (change === "turn off opt-in") {
      fireEvent.click(optIn);
      expect(screen.getByRole("link", { name: "Baca di primary" }).getAttribute("href")).toBe(readerHref);
    } else {
      act(() => { beginNavigationIntent("/library"); });
    }
    await act(async () => finish({ chapterId: primary.chapterId, pages }));
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("revokes a launch that has not arrived when the binding selection changes", async () => {
    mountList();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Baca di primary" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledOnce());
    const [href] = mocks.push.mock.calls[0];
    expect(new URL(href, window.location.origin).searchParams.get("fallbackLaunch")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    act(() => useSettingsStore.getState().setPerTitleSourcePreference(workId, alternate.sourceId));
    window.history.replaceState({}, "", href);
    expect(consumeChapterFallbackConsent(workId, primary)).toBe(false);
  });

  it.each(["empty", "failed", "image"])("recovers from %s only after verifying alternate pages", async failure => {
    if (failure === "empty") mocks.pages.mockResolvedValueOnce({ chapterId: primary.chapterId, pages: [] });
    if (failure === "failed") mocks.pages.mockRejectedValueOnce(new Error("page list unavailable"));
    mountReader(failure === "image" ? pages : []);
    if (failure === "image") {
      const trigger = screen.getByRole("button", { name: "Permanent image failure" });
      fireEvent.click(trigger);
      fireEvent.click(trigger);
    }
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledExactlyOnceWith(alternateHref));
    const checked = mocks.pages.mock.calls.map(([sourceId]) => sourceId);
    expect(checked).toEqual(failure === "image" ? [empty.sourceId, alternate.sourceId] : [primary.sourceId, empty.sourceId, alternate.sourceId]);
    expect(getReaderChapterHref(primary.sourceId, primary.mangaId, "chapter/two"))
      .toBe(getReaderHref(primary.sourceId, primary.mangaId, "chapter/two", returnTo));
  });

  it("does not redirect to empty or wrong-binding pages and retries locally after empty SSR", async () => {
    mocks.pages.mockResolvedValueOnce({ chapterId: primary.chapterId, pages: [] })
      .mockResolvedValueOnce({ chapterId: empty.chapterId, pages: [] })
      .mockResolvedValueOnce({ chapterId: "other-chapter", pages });
    mountReader([]);
    await waitFor(() => expect(mocks.pages).toHaveBeenCalledTimes(3));
    expect(mocks.replace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    await screen.findByRole("button", { name: "Permanent image failure" });
    expect(mocks.pages).toHaveBeenCalledTimes(4);
    expect(mocks.pages).toHaveBeenLastCalledWith(primary.sourceId, primary.mangaId, primary.chapterId);
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("does not use consent from an unmounted reader or a non-opt-in URL", () => {
    const armed = mountReader(pages);
    const abandoned = window.location.href;
    armed.unmount();
    mountReader(pages, false);
    fireEvent.click(screen.getByRole("button", { name: "Permanent image failure" }));
    expect(mocks.chapters).not.toHaveBeenCalled();
    window.history.replaceState({}, "", abandoned);
    expect(consumeChapterFallbackConsent(workId, primary)).toBe(false);
  });

  it.each([false, true])("clears only this work's preference and aliases (work override: %s)", async explicit => {
    useSettingsStore.setState({ perTitleSourcePreferences: {
      ...(explicit ? { [workId]: empty.sourceId } : {}),
      [`${primary.sourceId}::${primary.mangaId}`]: alternate.sourceId,
      [`${alternate.sourceId}::${alternate.mangaId}`]: alternate.sourceId,
      "other-work": empty.sourceId,
      [`${primary.sourceId}::another-title`]: primary.sourceId,
    } });
    mountList();
    fireEvent.click(await screen.findByText("Kelola pilihan sumber"));
    const clear = await screen.findByRole("button", { name: "Hapus pilihan tersimpan" });
    expect((await screen.findAllByRole("link", { name: /^Baca di/ }))[0].textContent).toBe(`Baca di ${explicit ? empty.sourceId : alternate.sourceId}`);
    fireEvent.click(clear);
    expect(screen.getAllByRole("link", { name: /^Baca di/ })[0].textContent).toBe("Baca di primary");
    expect(useSettingsStore.getState().perTitleSourcePreferences).toEqual({
      "other-work": empty.sourceId,
      [`${primary.sourceId}::another-title`]: primary.sourceId,
    });
  });
});
