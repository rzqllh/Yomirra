import { create } from "zustand";
import { persist } from "zustand/middleware";
import { toast } from "@/shared/lib/notify";
import type { CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import {
  commitLibraryIdentityOverlayCAS,
  createEmptyLibraryIdentityOverlay,
  decodeLibraryIdentityOverlay,
  dismissSuggestionInOverlay,
  markNotSameInOverlay,
  mergeClustersInOverlay,
  setPrimarySourceInOverlay,
  splitMemberInOverlay,
  type LibraryIdentityOverlay,
} from "@/shared/lib/library-identity-overlay";
import { getLocalDataOwnerUid } from "@/shared/lib/local-data-owner";

export interface LibraryIdentityUndoEntry {
  label: string;
  previousOverlay: LibraryIdentityOverlay;
}

interface LibraryIdentityState {
  overlay: LibraryIdentityOverlay;
  lastUndo: LibraryIdentityUndoEntry | null;
  mergeWorks: (
    refsA: readonly CanonicalSourceIdentity[],
    refsB: readonly CanonicalSourceIdentity[],
    preferredPrimary?: CanonicalSourceIdentity,
    label?: string
  ) => Promise<boolean>;
  setPrimarySource: (
    groupMembers: readonly CanonicalSourceIdentity[],
    primaryRef: CanonicalSourceIdentity
  ) => Promise<boolean>;
  splitSource: (
    groupMembers: readonly CanonicalSourceIdentity[],
    memberToSplit: CanonicalSourceIdentity
  ) => Promise<boolean>;
  markNotSame: (
    refsA: readonly CanonicalSourceIdentity[],
    refsB: readonly CanonicalSourceIdentity[]
  ) => Promise<boolean>;
  dismissSuggestion: (
    refsA: readonly CanonicalSourceIdentity[],
    refsB: readonly CanonicalSourceIdentity[]
  ) => Promise<boolean>;
  undoLastAction: () => Promise<boolean>;
  syncWithCloud: (cloudOverlay: LibraryIdentityOverlay) => void;
  clearOverlay: () => void;
}

let overlayResetVersion = 0;

async function commitOptimisticOverlay(
  previousOverlay: LibraryIdentityOverlay,
  nextOverlay: LibraryIdentityOverlay,
  undoLabel: string | null,
  setState: (partial: Partial<LibraryIdentityState>) => void,
  getState: () => LibraryIdentityState
): Promise<boolean> {
  const mutationResetVersion = overlayResetVersion;
  const ownerUid = getLocalDataOwnerUid();

  setState({
    overlay: nextOverlay,
    ...(undoLabel ? { lastUndo: { label: undoLabel, previousOverlay } } : {}),
  });

  if (!ownerUid) {
    return true;
  }

  try {
    const committed = await commitLibraryIdentityOverlayCAS(
      ownerUid,
      previousOverlay.revision,
      nextOverlay
    );
    if (
      overlayResetVersion === mutationResetVersion &&
      getLocalDataOwnerUid() === ownerUid &&
      getState().overlay === nextOverlay
    ) {
      setState({ overlay: committed });
    }
    return true;
  } catch (error) {
    if (
      overlayResetVersion === mutationResetVersion &&
      getLocalDataOwnerUid() === ownerUid &&
      getState().overlay === nextOverlay
    ) {
      setState({ overlay: previousOverlay, lastUndo: null });
    }
    const isStale = error instanceof Error && error.message === "LIBRARY_IDENTITY_STALE_REVISION";
    toast.error(isStale ? "Data judul dan sumber di Library berubah di perangkat lain" : "Perubahan judul dan sumber gagal disimpan", {
      description: isStale
        ? "Muat ulang atau sinkronkan ulang sebelum menggabungkan sumber."
        : "Perubahan judul dan sumber tidak tersinkron ke akunmu.",
    });
    return false;
  }
}

export const useLibraryIdentityStore = create<LibraryIdentityState>()(
  persist(
    (set, get) => ({
      overlay: createEmptyLibraryIdentityOverlay(),
      lastUndo: null,

      mergeWorks: async (refsA, refsB, preferredPrimary, label) => {
        const previous = get().overlay;
        const result = mergeClustersInOverlay(previous, refsA, refsB, preferredPrimary);
        if ("blockedReason" in result) {
          toast.error("Judul belum bisa digabungkan", {
            description:
              result.blockedReason === "negative-decision"
                ? "Kedua judul sudah ditandai bukan seri yang sama."
                : "Referensi sumber tidak valid.",
          });
          return false;
        }
        return commitOptimisticOverlay(
          previous,
          result.overlay,
          label ?? "Penggabungan sumber",
          set,
          get
        );
      },

      setPrimarySource: async (groupMembers, primaryRef) => {
        const previous = get().overlay;
        const next = setPrimarySourceInOverlay(previous, groupMembers, primaryRef);
        return commitOptimisticOverlay(previous, next, null, set, get);
      },

      splitSource: async (groupMembers, memberToSplit) => {
        const previous = get().overlay;
        const next = splitMemberInOverlay(previous, groupMembers, memberToSplit);
        return commitOptimisticOverlay(previous, next, "Pemisahan sumber", set, get);
      },

      markNotSame: async (refsA, refsB) => {
        const previous = get().overlay;
        const next = markNotSameInOverlay(previous, refsA, refsB);
        if (next === previous) return true;
        return commitOptimisticOverlay(previous, next, "Bukan seri yang sama", set, get);
      },

      dismissSuggestion: async (refsA, refsB) => {
        const previous = get().overlay;
        const next = dismissSuggestionInOverlay(previous, refsA, refsB);
        if (next === previous) return true;
        return commitOptimisticOverlay(previous, next, null, set, get);
      },

      undoLastAction: async () => {
        const undo = get().lastUndo;
        if (!undo) return false;
        const previous = get().overlay;
        const restored: LibraryIdentityOverlay = {
          ...undo.previousOverlay,
          revision: previous.revision + 1,
          updatedAt: new Date().toISOString(),
        };
        const ok = await commitOptimisticOverlay(previous, restored, null, set, get);
        if (ok) {
          set({ lastUndo: null });
        }
        return ok;
      },

      syncWithCloud: (cloudOverlay) => {
        overlayResetVersion += 1;
        set({
          overlay: decodeLibraryIdentityOverlay(cloudOverlay),
          lastUndo: null,
        });
      },

      clearOverlay: () => {
        overlayResetVersion += 1;
        set({
          overlay: createEmptyLibraryIdentityOverlay(),
          lastUndo: null,
        });
      },
    }),
    {
      name: "yomirra-library-identity",
      version: 1,
      partialize: (state) => ({
        overlay: state.overlay,
      }),
    }
  )
);
