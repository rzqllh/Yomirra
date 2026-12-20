import * as React from "react";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { MangaHeaderActions } from "../manga-header-actions";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { toast } from "sonner";

vi.mock("sonner", () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("MangaHeaderActions", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      mutedMangaKeys: [],
    });
    useLibraryStore.setState({
      items: {},
    });
    vi.clearAllMocks();
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { name: "success", error: undefined },
    { name: "cancelled share", error: new DOMException("Cancelled", "AbortError") },
    { name: "failed share", error: Object.assign(new Error("Denied"), { name: "NotAllowedError" }) },
  ])("provides the expected feedback after $name", async ({ error }) => {
    const share = error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), {
      share,
      clipboard: { writeText },
    }));
    render(<MangaHeaderActions sourceId="shinigami" mangaId="solo-leveling" title="Solo Leveling" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bagikan" })));

    expect(share).toHaveBeenCalledWith({ title: "Solo Leveling", url: window.location.href });
    expect(writeText).not.toHaveBeenCalled();
    if (error?.name === "NotAllowedError") {
      expect(toast.error).toHaveBeenCalledWith("Tautan gagal dibagikan", { description: window.location.href });
    } else {
      expect(toast.error).not.toHaveBeenCalled();
    }
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    { name: "copies the link when Web Share is unavailable", error: undefined },
    { name: "reports clipboard errors when Web Share is unavailable", error: new Error("Denied") },
  ])("$name", async ({ error }) => {
    const writeText = error
      ? vi.fn().mockRejectedValue(error)
      : vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), {
      share: undefined,
      clipboard: { writeText },
    }));
    render(<MangaHeaderActions sourceId="shinigami" mangaId="solo-leveling" title="Solo Leveling" />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Bagikan" })));

    expect(writeText).toHaveBeenCalledWith(window.location.href);
    if (error) {
      expect(toast.error).toHaveBeenCalledWith("Tautan gagal disalin", { description: window.location.href });
      expect(toast.success).not.toHaveBeenCalled();
    } else {
      expect(toast.success).toHaveBeenCalledWith("Tautan Disalin", {
        description: "Tautan komik berhasil disalin ke papan klip.",
      });
      expect(toast.error).not.toHaveBeenCalled();
    }
  });

  it("offers private reading alongside Share and Bell without a separate copy link button", () => {
    render(
      <MangaHeaderActions
        sourceId="shinigami"
        mangaId="solo-leveling"
        title="Solo Leveling"
      />
    );

    const toggle = screen.getByRole("button", { name: "Mode samaran" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    const shareButton = screen.getByRole("button", { name: /Bagikan/i });
    const bellButton = screen.getByRole("button", { name: /Notifikasi pembaruan/i });
    expect(shareButton).toBeDefined();
    expect(bellButton).toBeDefined();
    expect(shareButton.className).toContain("bg-transparent");
    expect(shareButton.className).toContain("shadow-none");
    expect(shareButton.className).not.toContain("liquid-glass");
    expect(bellButton.className).toContain("bg-transparent");
    expect(bellButton.className).toContain("shadow-none");
    expect(bellButton.className).not.toContain("liquid-glass");
    expect(screen.queryByRole("button", { name: /Salin link/i })).toBeNull();
  });

  it("displays info toast and does NOT toggle mute if manga is not saved in library", () => {
    render(
      <MangaHeaderActions
        sourceId="shinigami"
        mangaId="solo-leveling"
        title="Solo Leveling"
      />
    );

    const bellBtn = screen.getByRole("button", { name: /Notifikasi pembaruan/i });
    fireEvent.click(bellBtn);

    expect(toast.info).toHaveBeenCalledWith(
      "Simpan komik ini terlebih dahulu untuk mengaktifkan notifikasi pembaruan"
    );
    expect(useSettingsStore.getState().mutedMangaKeys).toEqual([]);
  });

  it("toggles mute if manga is saved in library", async () => {
    useLibraryStore.setState({
      items: {
        "shinigami::solo-leveling": {
          sourceId: "shinigami",
          mangaId: "solo-leveling",
          title: "Solo Leveling",
          addedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
    });

    render(
      <MangaHeaderActions
        sourceId="shinigami"
        mangaId="solo-leveling"
        title="Solo Leveling"
      />
    );

    // Wait for mounted state if any
    const bellBtn = screen.getByRole("button", { name: /Senyapkan notifikasi/i });
    fireEvent.click(bellBtn);

    expect(useSettingsStore.getState().mutedMangaKeys).toContain("shinigami::solo-leveling");
  });
});
