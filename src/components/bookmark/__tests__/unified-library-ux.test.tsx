import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReadingTab } from "../reading-tab";
import { DuplicateReviewBanner } from "../duplicate-review-banner";
import { WorkSourceSheet } from "../work-source-sheet";
import { useBookmarkReading } from "@/shared/hooks/use-bookmark-reading";
import { useBookmarkCollection } from "@/shared/hooks/use-bookmark-collection";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/bookmark",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

vi.mock("@/shared/hooks/use-mounted", () => ({
  useMounted: () => true,
}));

vi.mock("@/shared/hooks/use-nsfw-source-ids", () => ({
  useNsfwSourceIds: () => ({ status: "KNOWN", ids: new Set() }),
}));

describe("Wave 3 Unified Library UX & Binding Alignment", () => {
  beforeEach(() => {
    useHistoryStore.getState().clearHistory();
    useLibraryStore.getState().clearLibrary();
    useLibraryIdentityStore.getState().clearOverlay();
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSettingsStore.setState({ perTitleSourcePreferences: {}, hideNsfw: true });
  });

  it("renders unified card with source count badge and exact source/chapter/progress/href alignment on primary switch", async () => {
    useLibraryStore.getState().addToLibrary({
      id: "saved-solo",
      sourceId: "shinigami",
      mangaId: "solo-s",
      title: "Solo Leveling",
      coverUrl: "https://example.com/s.jpg",
      addedAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    useLibraryStore.getState().addToLibrary({
      id: "saved-komiku",
      sourceId: "komiku",
      mangaId: "solo-k",
      title: "Solo Leveling",
      coverUrl: "https://example.com/k.jpg",
      addedAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    });

    useHistoryStore.getState().upsertHistory({
      sourceId: "shinigami",
      mangaId: "solo-s",
      chapterId: "s-ch-20",
      mangaTitle: "Solo Leveling",
      chapterTitle: "Chapter 20",
      progressPercent: 50,
      readAt: 2000,
    });
    useHistoryStore.getState().upsertHistory({
      sourceId: "komiku",
      mangaId: "solo-k",
      chapterId: "k-ch-12",
      mangaTitle: "Solo Leveling",
      chapterTitle: "Chapter 12",
      progressPercent: 25,
      readAt: 1000,
    });

    await useLibraryIdentityStore.getState().mergeWorks(
      [{ sourceId: "shinigami", mangaId: "solo-s" }],
      [{ sourceId: "komiku", mangaId: "solo-k" }],
      { sourceId: "komiku", mangaId: "solo-k" }
    );

    const { result: reading } = renderHook(() => useBookmarkReading());
    const { result: collection } = renderHook(() => useBookmarkCollection());

    expect(reading.current.groupedHistory).toHaveLength(1);
    expect(collection.current.paginatedCollection).toHaveLength(1);

    render(
      <ReadingTab
        groupedHistory={reading.current.groupedHistory}
        pendingDeletions={new Set()}
        onRemoveHistory={vi.fn()}
      />
    );

    // Primary is set to Komiku -> displayed badge, chapter, % chapter, AND Lanjut href must all belong to Komiku!
    expect(screen.getByText(/Komiku · \+1 sumber/i)).toBeDefined();
    expect(screen.getByText("Chapter 12")).toBeDefined();
    expect(screen.getByText("25% chapter")).toBeDefined();
    expect(screen.queryByText("Chapter 20")).toBeNull();

    const resumeLink = screen.getByRole("link", { name: /lanjut (?:baca|membaca) solo leveling/i });
    expect(resumeLink.getAttribute("href")).toBe("/manga/komiku/solo-k/read/k-ch-12?returnTo=%2Flibrary");
  });

  it("renders DuplicateReviewBanner actions and WorkSourceSheet switcher controls", () => {
    const onMerge = vi.fn();
    const onMarkNotSame = vi.fn();
    const onDismiss = vi.fn();

    render(
      <DuplicateReviewBanner
        suggestions={[
          {
            pairKey: "a||b",
            left: {
              groupKey: "g1",
              title: "Nano Machine",
              sourceBindings: [{ sourceId: "shinigami", mangaId: "nm-1" }],
            },
            right: {
              groupKey: "g2",
              title: "Nano Machine",
              sourceBindings: [{ sourceId: "komiku", mangaId: "nm-2" }],
            },
            score: 1,
            reason: "exact-title",
            corroboratingSignals: [],
          },
        ]}
        onMerge={onMerge}
        onMarkNotSame={onMarkNotSame}
        onDismiss={onDismiss}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Tinjau & Gabungkan/i }));
    fireEvent.click(screen.getByRole("button", { name: /Bukan seri yang sama/i }));
    fireEvent.click(screen.getByRole("button", { name: /Lewati/i }));
    expect(onMerge).toHaveBeenCalledTimes(1);
    expect(onMarkNotSame).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);

    const onSetPrimary = vi.fn();
    const onSplitSource = vi.fn();
    render(
      <WorkSourceSheet
        open={true}
        onOpenChange={vi.fn()}
        title="Nano Machine"
        sources={[
          {
            sourceId: "shinigami",
            mangaId: "nm-1",
            sourceName: "Shinigami",
            chapterLabel: "Chapter 20",
            progressPercent: 50,
            href: "/manga/shinigami/nm-1",
            isPrimary: true,
          },
          {
            sourceId: "komiku",
            mangaId: "nm-2",
            sourceName: "Komiku.org",
            chapterLabel: "Chapter 12",
            progressPercent: 25,
            href: "/manga/komiku/nm-2",
            isPrimary: false,
          },
        ]}
        onSetPrimary={onSetPrimary}
        onSplitSource={onSplitSource}
      />
    );

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText("Sumber utama")).toBeDefined();
    fireEvent.click(within(sheet).getByRole("button", { name: /Jadikan sumber utama/i }));
    expect(onSetPrimary).toHaveBeenCalledWith(expect.objectContaining({ sourceId: "komiku", mangaId: "nm-2" }));
    fireEvent.click(within(sheet).getAllByRole("button", { name: /Pisahkan sumber/i })[0]);
    expect(onSplitSource).toHaveBeenCalledTimes(1);
  });
});
