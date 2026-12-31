import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ReadingTab } from "../reading-tab";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { createEmptyLibraryIdentityOverlay } from "@/shared/lib/library-identity-overlay";
import type { useLibraryIdentityActions } from "@/shared/hooks/use-library-identity-actions";
import { useSettingsStore } from "@/shared/store/settings-store";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/bookmark",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

const groupedHistory = [
  {
    sourceId: "komiku",
    mangaId: "nano-machine",
    mangaTitle: "Nano Machine",
    latestReadAt: 1_700_000_000_000,
    chapters: [
      {
        chapterId: "chapter-12",
        chapterTitle: "Chapter 12",
        readAt: 1_700_000_000_000,
        progressPercent: 42,
      },
    ],
  },
];

describe("ReadingTab", () => {
  beforeEach(() => {
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSettingsStore.setState({ perTitleSourcePreferences: {} });
  });

  it("does not resume a disabled provider even with a legacy cursor", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["komiku"] });
    render(<ReadingTab groupedHistory={groupedHistory} pendingDeletions={new Set()} onRemoveHistory={vi.fn()} />);
    expect(screen.queryByRole("link", { name: /lanjut (?:baca|membaca) nano machine/i })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Chapter terakhir belum tersedia");
    expect(screen.getByRole("link", {name: "Lihat detail komik Nano Machine"}).getAttribute("href")).toBe("/catalog/saved/komiku%3A%3Anano-machine");
    fireEvent.keyDown(screen.getByRole("button", { name: "Opsi untuk Nano Machine" }), { key: "Enter" });
    expect(screen.queryByRole("menuitem", { name: "Buka detail komik" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Pilih sumber" })).toBeNull();
  });
  it("keeps the source picker out of history management for a disabled source", () => {
    useSourcePreferencesStore.setState({ disabledSources: ["komiku"] });
    const identityActions: ReturnType<typeof useLibraryIdentityActions> = {
      overlay: createEmptyLibraryIdentityOverlay(), duplicateSuggestions: [], canUndoMerge: false,
      handleMergeSuggestion: vi.fn(), handleRejectSuggestion: vi.fn(), handleDismissSuggestion: vi.fn(),
      handleMergeWorks: vi.fn(), handleSetPrimary: vi.fn(), handleSplitSource: vi.fn(), handleUndo: vi.fn(),
      buildMergeTargetsFor: vi.fn(() => []),
    };
    render(<ReadingTab groupedHistory={groupedHistory} pendingDeletions={new Set()} onRemoveHistory={vi.fn()} identityActions={identityActions} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Opsi untuk Nano Machine" }), { key: "Enter" });
    expect(screen.queryByRole("menuitem", { name: "Lanjutkan membaca" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Pilih sumber" })).toBeNull();
    expect(screen.getByRole("link", {name: "Buka detail komik Nano Machine"}).getAttribute("href")).toBe("/catalog/saved/komiku%3A%3Anano-machine");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("renders the continue navigation without nested interactive elements", () => {
    const { container } = render(
      <ReadingTab
        groupedHistory={groupedHistory}
        pendingDeletions={new Set()}
        onRemoveHistory={vi.fn()}
      />
    );

    const continueLink = screen.getByRole("link", {
      name: /lanjut (?:baca|membaca) nano machine/i,
    });
    expect(continueLink.getAttribute("href")).toBe("/manga/komiku/nano-machine/read/chapter-12?returnTo=%2Fbookmark");
    expect(screen.getByRole("link",{name:"Buka detail komik Nano Machine"}).getAttribute("href")).toBe("/manga/komiku/nano-machine?returnTo=%2Fbookmark");
    expect(continueLink.querySelector("button")).toBeNull();
    expect(container.querySelector("a button, button a, a a")).toBeNull();
  });

  it("keeps destructive actions within the explicit history management dialog", async () => {
    render(<ReadingTab groupedHistory={groupedHistory} pendingDeletions={new Set()} onRemoveHistory={vi.fn()} />);
    fireEvent.keyDown(screen.getByRole("button", {name:"Opsi untuk Nano Machine"}), {key:"Enter"});
    expect(screen.queryByRole("menuitem",{name:"Hapus dari riwayat"})).toBeNull();
    fireEvent.click(screen.getByRole("menuitem",{name:"Kelola riwayat"}));
    expect(await screen.findByRole("dialog",{name:"Kelola riwayat"})).toBeDefined();
    expect(screen.getByRole("button",{name:"Hapus dari riwayat"})).toBeDefined();
  });

  it("provides accessible options menu and continue actions", () => {
    render(
      <ReadingTab
        groupedHistory={groupedHistory}
        pendingDeletions={new Set()}
        onRemoveHistory={vi.fn()}
      />
    );

    const optionsButton = screen.getByRole("button", {
      name: "Opsi untuk Nano Machine",
    });
    const continueLink = screen.getByRole("link", {
      name: /lanjut (?:baca|membaca) nano machine/i,
    });

    expect(optionsButton).toBeTruthy();
    expect(continueLink).toBeTruthy();
  });
});
