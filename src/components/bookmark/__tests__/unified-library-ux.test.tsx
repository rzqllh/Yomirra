import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@/shared/lib/notify";
import { ReadingTab } from "../reading-tab";
import { DuplicateReviewBanner } from "../duplicate-review-banner";
import { WorkMergeSheet } from "../work-merge-sheet";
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
    expect(resumeLink.getAttribute("href")).toBe("/manga/komiku/solo-k/read/k-ch-12?returnTo=%2Fbookmark");
  });

  it("allows a manual merge to override the latest source before committing", () => {
    const onConfirmMerge = vi.fn();
    const origin = { sourceId: "shinigami", mangaId: "first" };
    const alternate = { sourceId: "komiku", mangaId: "other" };
    useHistoryStore.getState().upsertHistory({
      ...origin, chapterId: "c-8", chapterNumber: 8, mangaTitle: "First", readAt: 1000,
    });
    render(<WorkMergeSheet open onOpenChange={vi.fn()} sourceTitle="First" origin={[origin]}
      targets={[{ groupKey: "second", title: "Other", sourceLabel: "Komiku", sourceBindings: [alternate] }]}
      onConfirmMerge={onConfirmMerge} />);
    fireEvent.click(screen.getByRole("button", { name: /Gabungkan|Pilih/ }));
    expect(onConfirmMerge).not.toHaveBeenCalled();
    expect((screen.getByRole("radio", { name: /Chapter 8/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Komiku.*Belum dibaca/ }));
    fireEvent.click(screen.getByRole("button", { name: "Gabungkan" }));
    expect(onConfirmMerge).toHaveBeenCalledWith("second", alternate);
  });

  it("steps across duplicate suggestions, skips in-session without persistence, marks not-same, and picks primary source on review", () => {
    const onMerge = vi.fn();
    const onMarkNotSame = vi.fn();
    const onDismiss = vi.fn();
    useHistoryStore.getState().upsertHistory({
      sourceId: "shinigami", mangaId: "nm-1", chapterId: "zero",
      mangaTitle: "Nano Machine", chapterNumber: 0, progressPercent: 30, readAt: 2000,
    });
    useHistoryStore.getState().upsertHistory({
      sourceId: "komiku", mangaId: "nm-2", chapterId: "five",
      mangaTitle: "Nano Machine", chapterNumber: 5, progressPercent: 40, readAt: 1000,
    });

    const suggestions = [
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
        reason: "exact-title" as const,
        corroboratingSignals: [],
      },
      {
        pairKey: "c||d",
        left: {
          groupKey: "g3",
          title: "The Regressor And The Blind Saintess",
          sourceBindings: [{ sourceId: "shinigami", mangaId: "rbs-1" }],
        },
        right: {
          groupKey: "g4",
          title: "The Regressor and the Blind Saint",
          sourceBindings: [{ sourceId: "asura", mangaId: "rbs-2" }],
        },
        score: 0.92,
        reason: "high-similarity" as const,
        corroboratingSignals: [],
      },
    ];

    render(
      <DuplicateReviewBanner
        suggestions={suggestions}
        onMerge={onMerge}
        onMarkNotSame={onMarkNotSame}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByText("1 / 2")).toBeDefined();
    expect(screen.getAllByText(/Nano Machine/)).toHaveLength(1);
    expect(screen.getByText(/Shinigami · Komiku/i)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Tinjau" }));
    const sameTitle = within(screen.getByRole("dialog"));
    expect(sameTitle.getAllByText("Nano Machine")).toHaveLength(1);
    const latest = sameTitle.getByRole("radio", { name: /^Shinigami.*Chapter 0.*30% chapter.*Disarankan/ });
    const alternate = sameTitle.getByRole("radio", { name: /^Komiku.*Chapter 5/ });
    expect((latest as HTMLInputElement).checked).toBe(true);
    fireEvent.click(alternate);
    expect((alternate as HTMLInputElement).checked).toBe(true);
    fireEvent.click(sameTitle.getByRole("button", { name: "Batal" }));
    expect(onMerge).not.toHaveBeenCalled();
    expect(onMarkNotSame).not.toHaveBeenCalled();

    // Step 1 -> 2 locally
    fireEvent.click(screen.getByRole("button", { name: "Saran berikutnya" }));
    expect(screen.getByText("2 / 2")).toBeDefined();
    expect(screen.getByText("The Regressor And The Blind Saintess")).toBeDefined();
    expect(screen.getByText("The Regressor and the Blind Saint")).toBeDefined();

    // Open review dialog on #2, select right-hand binding (asura / rbs-2) as primary, and confirm merge
    fireEvent.click(screen.getByRole("button", { name: /^Tinjau$/i }));
    const reviewDialog = screen.getByRole("dialog");
    expect(within(reviewDialog).getByText(suggestions[1].left.title)).toBeDefined();
    expect(within(reviewDialog).getByText(suggestions[1].right.title)).toBeDefined();
    const radioOptions = within(reviewDialog).getAllByRole("radio");
    expect(radioOptions).toHaveLength(2);
    fireEvent.click(radioOptions[1]);
    expect((radioOptions[1] as HTMLInputElement).checked).toBe(true);
    expect(onMerge).not.toHaveBeenCalled();
    fireEvent.click(within(reviewDialog).getByRole("button", { name: "Gabungkan" }));
    expect(onMerge).toHaveBeenCalledTimes(1);
    expect(onMerge).toHaveBeenCalledWith(
      expect.objectContaining({ pairKey: "c||d" }),
      { sourceId: "asura", mangaId: "rbs-2" }
    );

    // Mark not-same fires persistent rejection callback
    fireEvent.click(screen.getByRole("button", { name: /Bukan seri yang sama/i }));
    expect(onMarkNotSame).toHaveBeenCalledTimes(1);
    expect(onMarkNotSame).toHaveBeenCalledWith(expect.objectContaining({ pairKey: "c||d" }));

    // Step back to #1 and skip in-session without calling dismiss callback
    fireEvent.click(screen.getByRole("button", { name: "Saran sebelumnya" }));
    fireEvent.click(screen.getByRole("button", { name: /Lewati/i }));
    expect(onDismiss).not.toHaveBeenCalled();
    expect(screen.queryByText(/Nano Machine/)).toBeNull();
    expect(screen.getByText("The Regressor And The Blind Saintess")).toBeDefined();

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

  it("hides a merged multi-source history group immediately on Undo removal even when preferredPrimary differs from latest group source", async () => {
    const toastSpy = vi.spyOn(toast, "info").mockImplementation(() => "");
    try {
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

      const { result } = renderHook(() => useBookmarkReading());
      const { rerender } = render(
        <ReadingTab
          groupedHistory={result.current.groupedHistory}
          pendingDeletions={result.current.pendingDeletions}
          onRemoveHistory={result.current.handleRemoveHistory}
        />
      );

      expect(screen.getByRole("heading", { name: "Solo Leveling" })).toBeDefined();

      // ReadingTab passes preferredPrimary ("komiku", "solo-k") even though group.sourceId is "shinigami"
      act(() => {
        result.current.handleRemoveHistory("komiku", "solo-k");
      });

      rerender(
        <ReadingTab
          groupedHistory={result.current.groupedHistory}
          pendingDeletions={result.current.pendingDeletions}
          onRemoveHistory={result.current.handleRemoveHistory}
        />
      );
      expect(screen.queryByRole("heading", { name: "Solo Leveling" })).toBeNull();

      const toastOptions = toastSpy.mock.calls.at(-1)?.[1] as { action?: { onClick?: () => void } } | undefined;
      expect(toastOptions?.action?.onClick).toBeTypeOf("function");
      act(() => {
        toastOptions?.action?.onClick?.();
      });

      rerender(
        <ReadingTab
          groupedHistory={result.current.groupedHistory}
          pendingDeletions={result.current.pendingDeletions}
          onRemoveHistory={result.current.handleRemoveHistory}
        />
      );
      expect(screen.getByRole("heading", { name: "Solo Leveling" })).toBeDefined();
    } finally {
      toastSpy.mockRestore();
    }
  });
});
