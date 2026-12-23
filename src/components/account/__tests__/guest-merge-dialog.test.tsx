import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as React from "react";
import { GuestMergeDialog } from "../guest-merge-dialog";
import { useGuestMergeStore } from "@/shared/store/guest-merge-store";
import { useLibraryStore, LibraryItem } from "@/shared/store/library-store";
import { useHistoryStore, HistoryItem } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";
import { getLocalDataOwnerUid, clearLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import * as guestMergeEngine from "@/shared/lib/guest-merge-engine";
import { toast } from "@/shared/lib/notify";

const mockLogout = vi.fn();
vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({
    logout: mockLogout,
    user: null,
    loading: false,
    loginWithGoogle: vi.fn(),
  }),
}));

vi.mock("@/shared/lib/notify", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/shared/lib/guest-merge-engine", async importOriginal => ({
  ...await importOriginal<typeof guestMergeEngine>(),
  executeGuestMerge: vi.fn(async ({ strategy }) => ({
    success: true, strategy, stats: { libraryCount: 2, historyCount: 2, actualCloudWrites: 0 },
  })),
}));

describe("GuestMergeDialog Production Regression Suite (Q64 & Q127)", () => {
  const sampleUser = {
    uid: "test-uid-100",
    displayName: "Hafizh",
    email: "hafizh@yomirra.test",
  };

  const sampleGuestLib: Record<string, LibraryItem> = {
    "local-manga-1": {
      id: "local-manga-1",
      sourceId: "mangadex",
      mangaId: "m1",
      title: "Solo Leveling (Local)",
      addedAt: "2026-10-20T00:00:00Z",
      updatedAt: "2026-10-20T00:00:00Z",
    },
  };

  const sampleGuestHist: Record<string, HistoryItem> = {
    "mangadex::m1::ch-1": {
      sourceId: "mangadex",
      mangaId: "m1",
      chapterId: "ch-1",
      mangaTitle: "Solo Leveling (Local)",
      readAt: 1700000000,
      progressPercent: 100,
    },
  };

  const sampleCloudLib: Record<string, LibraryItem> = {
    "cloud-manga-2": {
      id: "cloud-manga-2",
      sourceId: "mangadex",
      mangaId: "m2",
      title: "Omniscient Reader (Cloud)",
      addedAt: "2026-10-22T00:00:00Z",
      updatedAt: "2026-10-22T00:00:00Z",
    },
  };

  const sampleCloudHist: Record<string, HistoryItem> = {
    "mangadex::m2::ch-5": {
      sourceId: "mangadex",
      mangaId: "m2",
      chapterId: "ch-5",
      mangaTitle: "Omniscient Reader (Cloud)",
      readAt: 1700500000,
      progressPercent: 50,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearLocalDataOwnerUid();
    useLibraryStore.setState({ items: { ...sampleGuestLib } });
    useHistoryStore.setState({ items: { ...sampleGuestHist } });
    useSyncDiagnosticsStore.getState().resetDiagnostics();
    useGuestMergeStore.getState().cancelMergeReview();
    useSettingsStore.setState({ perTitleSourcePreferences: {} });
  });

  const startReview = () => {
    const guestSnapshot = { library: sampleGuestLib, history: sampleGuestHist };
    const cloudSnapshot = { library: sampleCloudLib, history: sampleCloudHist };
    useGuestMergeStore.getState().startMergeReview({ user: sampleUser, guestSnapshot, cloudSnapshot,
      diff: guestMergeEngine.computeMergeDiff(guestSnapshot, cloudSnapshot),
    });
  };

  it("keeps the guest data and review when the server read fails", async () => {
    startReview();
    vi.mocked(guestMergeEngine.executeGuestMerge).mockRejectedValueOnce(new Error("Firestore unavailable"));
    render(<GuestMergeDialog />);
    fireEvent.click(screen.getByRole("button", { name: /Terapkan & Lanjutkan/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(useLibraryStore.getState().items).toEqual(sampleGuestLib);
    expect(getLocalDataOwnerUid()).toBeNull();
  });

  it("describes explicitly merging only on this device", async () => {
    startReview();
    render(<GuestMergeDialog />);
    fireEvent.click(screen.getByRole("button", { name: /Terapkan & Lanjutkan/i }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Data digabungkan di perangkat ini", {
      description: expect.stringContaining("Tidak ada data yang dikirim ke cloud."),
    }));
    expect(guestMergeEngine.executeGuestMerge).toHaveBeenCalledWith(expect.objectContaining({ strategy: "merge", uid: sampleUser.uid }));
  });

  it("requires refreshing and reviewing a stale snapshot before trying again", async () => {
    startReview();
    vi.mocked(guestMergeEngine.executeGuestMerge).mockRejectedValueOnce(new Error("GUEST_REVIEW_STALE_SNAPSHOT"));
    render(<GuestMergeDialog />);
    const apply = screen.getByRole("button", { name: /Terapkan & Lanjutkan/i });
    fireEvent.click(apply);
    expect(await screen.findByRole("button", { name: /Periksa Ulang Data Cloud/i })).toBeTruthy();
    expect(apply.hasAttribute("disabled")).toBe(true);
  });

  it("enforces fail-closed protection when snapshot fails and allows cancel to return to guest", async () => {
    useGuestMergeStore.getState().setMergeError({
      user: sampleUser,
      errorMessage: "Firestore quota exceeded",
    });

    render(<GuestMergeDialog />);

    expect(screen.getByText(/Gagal Membaca Data Cloud/i)).toBeTruthy();
    expect(screen.getByText(/Firestore quota exceeded/i)).toBeTruthy();

    // Local data owner UID remains null (guest)
    expect(getLocalDataOwnerUid()).toBeNull();

    expect(useLibraryStore.getState().items).toEqual(sampleGuestLib);

    // Click "Batalkan Masuk Akun"
    const cancelBtn = screen.getByRole("button", { name: /Batalkan Masuk Akun/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(mockLogout).toHaveBeenCalledTimes(1);
      expect(useGuestMergeStore.getState().isMergePending).toBe(false);
      expect(useGuestMergeStore.getState().mergeError).toBeNull();
    });

    // Local data remains unchanged
    expect(useLibraryStore.getState().items).toEqual(sampleGuestLib);
    expect(getLocalDataOwnerUid()).toBeNull();
  });

  it("preserves guest per-title preferred sources when retrying after a cloud snapshot error", async () => {
    useSettingsStore.setState({
      perTitleSourcePreferences: {
        "work:mangadex::m1": "shinigami",
      },
    });
    vi.spyOn(guestMergeEngine, "fetchCloudSnapshot").mockResolvedValueOnce({
      library: sampleCloudLib,
      history: sampleCloudHist,
      preferredSources: {
        "work:mangadex::m1": "mangadex",
      },
    });

    useGuestMergeStore.getState().setMergeError({
      user: sampleUser,
      errorMessage: "Temporary network timeout",
    });

    render(<GuestMergeDialog />);

    fireEvent.click(screen.getByRole("button", { name: /Coba Lagi/i }));

    await waitFor(() => {
      expect(useGuestMergeStore.getState().mergeError).toBeNull();
      expect(useGuestMergeStore.getState().guestSnapshot?.preferredSources).toEqual({
        "work:mangadex::m1": "shinigami",
      });
      expect(useGuestMergeStore.getState().diff?.conflictingPreferredSources).toEqual([
        expect.objectContaining({
          canonicalId: "work:mangadex::m1",
          guestSourceId: "shinigami",
          cloudSourceId: "mangadex",
          choices: ["shinigami", "mangadex"],
        }),
      ]);
    });
  });

  it("requires destructive confirmation before delegating Cloud Replace", async () => {
    useGuestMergeStore.getState().startMergeReview({
      user: sampleUser,
      guestSnapshot: { library: sampleGuestLib, history: sampleGuestHist },
      cloudSnapshot: { library: sampleCloudLib, history: sampleCloudHist },
      diff: {
        hasGuestData: true,
        hasCloudData: true,
        guestOnlyLibrary: [sampleGuestLib["local-manga-1"]],
        cloudOnlyLibrary: [sampleCloudLib["cloud-manga-2"]],
        conflictingLibrary: [],
        guestOnlyHistoryCount: 1,
        cloudOnlyHistoryCount: 1,
        conflictingHistoryCount: 0,
        totalMergedLibraryCount: 2,
        totalMergedHistoryCount: 2,
      },
    });

    render(<GuestMergeDialog />);

    // Select Cloud-Replace option
    const cloudReplaceBtn = screen.getByText(/2\. Gunakan Data Cloud/i);
    fireEvent.click(cloudReplaceBtn);

    const submitBtn = screen.getByRole("button", { name: /Terapkan & Lanjutkan/i });

    // Submit button is disabled before checking destructive confirmation!
    expect(submitBtn.hasAttribute("disabled")).toBe(true);
    expect(getLocalDataOwnerUid()).toBeNull();
    expect(guestMergeEngine.executeGuestMerge).not.toHaveBeenCalled();

    // Check confirmation checkbox
    const confirmCheckbox = screen.getByRole("checkbox");
    fireEvent.click(confirmCheckbox);

    // Button is now enabled
    expect(submitBtn.hasAttribute("disabled")).toBe(false);

    // Apply with confirmation
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Data cloud berhasil diterapkan",
        expect.anything()
      );
    });

    expect(guestMergeEngine.executeGuestMerge).toHaveBeenCalledWith(expect.objectContaining({ strategy: "cloud-replace", uid: sampleUser.uid }));
  });
});
