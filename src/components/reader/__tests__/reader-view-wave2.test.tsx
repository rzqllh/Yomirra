import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { setIncognito } from "@/shared/store/incognito-store";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderView } from "../reader-view";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import type { MangaDetail } from "@/shared/sources/source-types";

const capturedProps = vi.hoisted(() => ({
  prevChapterId: undefined as string | undefined,
  nextChapterId: undefined as string | undefined,
  chapterTitle: undefined as string | undefined,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getChapters: vi.fn().mockResolvedValue([]),
    pagesQuery: (sourceId: string, mangaId: string, chapterId: string) => ({
      queryKey: ["pages", sourceId, mangaId, chapterId],
      queryFn: async () => ({ chapterId, pages: [{ index: 0, url: "/p1.jpg" }] }),
    }),
  },
}));
vi.mock("@/shared/hooks/use-alternate-source", () => ({ useAlternateSource: () => ({}) }));
vi.mock("@/components/komik/alternate-source-modal", () => ({ AlternateSourceModal: () => null }));
vi.mock("@/components/komik/content-access-boundary", () => ({
  ContentAccessBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../reader-shell", () => ({
  ReaderShell: ({ children, chapterTitle }: { children: ReactNode; chapterTitle?: string }) => {
    capturedProps.chapterTitle = chapterTitle;
    return <div>{children}</div>;
  },
}));
vi.mock("../continuous-vertical-reader", () => ({
  ContinuousVerticalReader: ({
    prevChapterId,
    nextChapterId,
  }: {
    prevChapterId?: string;
    nextChapterId?: string;
  }) => {
    capturedProps.prevChapterId = prevChapterId;
    capturedProps.nextChapterId = nextChapterId;
    return <div data-testid="continuous-reader" />;
  },
}));
vi.mock("../paged-reader", () => ({
  PagedReader: () => <div data-testid="paged-reader" />,
}));

describe("Wave 2 ReaderView & catalog mode parity", () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: {} });
    useLibraryStore.setState({ items: {} });
    capturedProps.prevChapterId = undefined;
    capturedProps.nextChapterId = undefined;
    capturedProps.chapterTitle = undefined;
  });

  it("suspends both chapter visits and saved library cursors until explicitly resumed", () => {
    const detail = { id: "series", title: "Komik", status: "ONGOING", genres: [], coverUrl: "", description: "" } as MangaDetail;
    useLibraryStore.getState().addToLibrary({
      sourceId: "shinigami", mangaId: "series", title: detail.title, addedAt: "2026-01-01", updatedAt: "2026-01-01",
    });
    const library = useLibraryStore.getState().items;
    setIncognito(true);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <ReaderView sourceId="shinigami" mangaId="series" chapterId="chapter"
          initialDetail={detail} initialPages={[{ index: 1, url: "/p.jpg" }]}
          initialChapters={[{ id: "chapter", mangaId: "series", number: 1, title: "Chapter 1", date: "" }]} />
      </QueryClientProvider>
    );
    expect(useHistoryStore.getState().items).toEqual({});
    expect(useLibraryStore.getState().items).toBe(library);
    act(() => { setIncognito(false); });
    expect(useHistoryStore.getState().items["shinigami::series::chapter"]).toBeDefined();
    expect(useLibraryStore.getState().getLibraryItem("shinigami", "series")?.lastReadChapterId).toBe("chapter");
    view.unmount();
  });

  it.each(["off", "active"] as const)(
    "aligns URL-encoded decodedChapterId across reader navigation, history, and library under catalog mode %s",
    async (catalogMode) => {
      const verifiedFallback =
        catalogMode === "active"
          ? {
              workId: "w-komiku",
              language: "id",
              alternatives: [{ sourceId: "shinigami", mangaId: "star-general", chapterId: "ch-0" }],
            }
          : undefined;

      useLibraryStore.getState().addToLibrary({
        id: "saved-komiku",
        sourceId: "komiku-ii",
        mangaId: "45959::legend-of-star-general",
        title: "Legend of Star General",
        addedAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      });

      const chapters = [
        { id: "45959::488542", mangaId: "45959::legend-of-star-general", number: 2, title: "Chapter 2", date: "" },
        { id: "45959::488541", mangaId: "45959::legend-of-star-general", number: 0, title: "Chapter 0", date: "" },
        { id: "45959::488540", mangaId: "45959::legend-of-star-general", number: null, title: "Prologue", date: "" },
      ];
      const detail = {
        id: "45959::legend-of-star-general",
        title: "Legend of Star General",
        coverUrl: "https://example.com/c.jpg",
        description: "",
        genres: [],
        status: "ONGOING",
      } as MangaDetail;

      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <ReaderView
            sourceId="komiku-ii"
            mangaId="45959"
            chapterId="45959%3A%3A488541"
            initialDetail={detail}
            initialChapters={chapters}
            initialPages={[{ index: 0, url: "/p1.jpg" }]}
            verifiedFallback={verifiedFallback}
          />
        </QueryClientProvider>
      );

      await waitFor(() => {
        expect(capturedProps.chapterTitle).toBe("Chapter 0");
        expect(capturedProps.nextChapterId).toBe("45959::488542");
        expect(capturedProps.prevChapterId).toBe("45959::488540");
      });

      const history = useHistoryStore.getState().items["komiku-ii::45959::45959::488541"];
      expect(history).toBeDefined();
      expect(history.chapterTitle).toBe("Chapter 0");
      expect(history.chapterNumber).toBe(0);

      const lib = useLibraryStore.getState().getLibraryItem("komiku-ii", "45959");
      expect(lib?.lastReadChapterId).toBe("45959::488541");
      expect(lib?.lastReadChapterTitle).toBe("Chapter 0");
    }
  );
});
