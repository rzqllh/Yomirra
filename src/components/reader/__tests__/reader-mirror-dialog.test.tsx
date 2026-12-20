import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginNavigationIntent, endNavigationIntent } from "@/shared/lib/navigation-intent";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import type { Chapter, MangaDetail } from "@/shared/sources/source-types";
import { useReaderMirrors } from "../reader-mirror-dialog";

const mocks = vi.hoisted(() => ({ replace: vi.fn(), chapters: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.replace }) }));
vi.mock("@/shared/api-client", () => ({ apiClient: { getChapters: mocks.chapters } }));
vi.mock("@/shared/hooks/use-nsfw-source-ids", () => ({
  useNsfwSourceIds: () => ({ ids: new Set(["komikindo"]), status: "KNOWN" }),
}));

const current = { mangaId: "a", id: "1", title: "Chapter 1", number: 1, date: "", isLocked: false };
const candidate = { ...current, mangaId: "b", id: "part/one" };
const detail: MangaDetail = {
  id: "a", title: "Title", coverUrl: "", description: "", genres: [], status: "ONGOING", canonicalId: "one",
  mirrors: ["shinigami", "kiryuu", "komikindo", "komiku"].map(sourceId => ({
    sourceId, canonicalId: sourceId === "komiku" ? "other" : "one", sourceSlug: "b", sourceTitle: "Title",
    language: "id", sourceUrl: "", matchConfidence: 1, lastVerifiedAt: "",
  })),
};

function Toolbar() {
  const { open, dialog } = useReaderMirrors("shinigami", detail, current, "/bookmark");
  return <>{open && <button onClick={open}>Switch</button>}{dialog}</>;
}

function startRequest() {
  render(<Toolbar />);
  fireEvent.click(screen.getByText("Switch"));
  expect(mocks.chapters).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Kiryuu/ }));
}

beforeEach(() => {
  vi.resetAllMocks();
  endNavigationIntent();
  useSettingsStore.setState({ hideNsfw: true });
  useSourcePreferencesStore.setState({ disabledSources: [] });
});

describe("reader mirror dialog", () => {
  it("excludes disabled, hidden, foreign and current bindings", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] });
    render(<Toolbar />);
    expect(screen.queryByText("Switch")).toBeNull();
  });

  it("recovers from a failed request and keeps the return destination", async () => {
    mocks.chapters.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([candidate]);
    startRequest();
    expect((await screen.findByRole("alert")).textContent).toContain("gagal");
    fireEvent.click(screen.getByRole("button", { name: /Kiryuu/ }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/manga/kiryuu/b/read/part%2Fone?returnTo=%2Fbookmark"));
  });

  it.each(["navigate", "disable", "change scope", "close"])("aborts and ignores late results on %s", async action => {
    let finish!: (value: Chapter[]) => void;
    mocks.chapters.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    startRequest();
    const signal: AbortSignal = mocks.chapters.mock.calls[0][2].signal;
    act(() => {
      if (action === "navigate") beginNavigationIntent("/bookmark");
      if (action === "disable") useSourcePreferencesStore.setState({ disabledSources: ["kiryuu"] });
      if (action === "change scope") useSettingsStore.setState({ hideNsfw: false });
      if (action === "close") fireEvent.click(screen.getByRole("button", { name: "Tutup" }));
    });
    expect(signal.aborted).toBe(true);
    await act(async () => finish([candidate]));
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
