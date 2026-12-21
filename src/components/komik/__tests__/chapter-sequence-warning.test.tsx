import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/shared/api-client";
import { chapterBindingKey } from "@/shared/lib/canonical-chapters";
import type { Chapter, MangaDetail } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useUpdateStore } from "@/shared/store/update-store";
import { ChapterSequenceWarning } from "../chapter-sequence-warning";

vi.mock("@/shared/api-client", () => ({ apiClient: { getChapters: vi.fn() } }));
vi.mock("@/shared/hooks/use-nsfw-source-ids", () => ({
  useNsfwSourceIds: () => ({ ids: new Set(["komikindo"]), status: "KNOWN" }),
}));

const detail: MangaDetail = {
  id: "main", title: "Title", coverUrl: "", description: "", genres: [], status: "ONGOING", canonicalId: "one",
  mirrors: ["shinigami", "kiryuu", "komikindo", "komiku"].map(sourceId => ({
    sourceId, canonicalId: sourceId === "komiku" ? "other" : "one", sourceSlug: "alternate", sourceTitle: "Title",
    language: "id", sourceUrl: "", matchConfidence: 1, lastVerifiedAt: "",
  })),
};
const context = { sourceId: "shinigami", detail, returnTo: "/bookmark" };
const issue = { number: 44, duplicate: false, gap: { first: 45, last: 45 } };
const candidate = { mangaId: "alternate", id: "part/45", title: "Chapter 45", number: 45, date: "", isLocked: false };
const getChapters = vi.mocked(apiClient.getChapters);

function mount() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChapterSequenceWarning issue={issue} context={context} />
      <ChapterSequenceWarning issue={{ number: 46, duplicate: false, gap: { first: 47, last: 47 } }} context={context} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  useSettingsStore.setState({ hideNsfw: true });
  useSourcePreferencesStore.setState({ disabledSources: [] });
});
afterEach(() => {
  useUpdateStore.setState({ items: {} });
});

describe("chapter sequence warnings", () => {
  it("does no lookup for duplicates, offline warnings or ineligible mirrors", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] });
    mount();
    render(<ChapterSequenceWarning issue={{ number: 45, duplicate: true }} context={context} />);
    render(<ChapterSequenceWarning issue={issue} />);
    expect(screen.getByText("Nomor chapter 45 muncul lebih dari sekali.")).toBeTruthy();
    expect(getChapters).not.toHaveBeenCalled();
  });

  it("shares a single allowed source lookup across rows and preserves the reader return path", async () => {
    getChapters.mockResolvedValue([candidate]);
    mount();
    const link = await screen.findByRole("link", { name: "Ch. 45 tersedia di Kiryuu" });
    expect(link.getAttribute("href")).toBe("/manga/kiryuu/alternate/read/part%2F45?returnTo=%2Fbookmark");
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(getChapters).toHaveBeenCalledExactlyOnceWith("kiryuu", "alternate", expect.objectContaining({ signal: expect.anything() }));
    act(() => useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] }));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps the warning when a mirror fails and retries on request", async () => {
    getChapters.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([candidate]);
    mount();
    const retry = await screen.findAllByRole("button", { name: "Cek ulang sumber lain" });
    expect(screen.getByText("Chapter 45 tidak ada di sumber ini.")).toBeTruthy();
    expect(getChapters).toHaveBeenCalledTimes(1);
    fireEvent.click(retry[0]);
    expect(await screen.findByRole("link")).toBeTruthy();
    expect(getChapters).toHaveBeenCalledTimes(2);
  });

  it("cancels a lookup when the binding becomes disabled", async () => {
    let finish!: (rows: Chapter[]) => void;
    getChapters.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    mount();
    const signal = getChapters.mock.calls[0][2]?.signal;
    act(() => useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] }));
    expect(signal?.aborted).toBe(true);
    await act(async () => finish([candidate]));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("suppresses a known short release only for the exact binding", async () => {
    getChapters.mockResolvedValue([candidate]);
    mount();
    expect(await screen.findByRole("link")).toBeTruthy();
    const short = chapterBindingKey({ sourceId: "kiryuu", mangaId: "alternate", chapterId: candidate.id });
    act(() => useUpdateStore.setState({ items: { saved: {
      sourceId: "kiryuu", mangaId: "alternate", mangaTitle: "Title", detectedAt: "2026-01-01", shortChapterKeys: [short],
    } } }));
    await waitFor(() => expect(screen.queryByRole("link")).toBeNull());
    expect(getChapters).toHaveBeenCalledTimes(1);
  });
});
