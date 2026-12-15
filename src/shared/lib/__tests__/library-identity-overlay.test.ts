import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitLibraryIdentityOverlayCAS,
  createEmptyLibraryIdentityOverlay,
  decodeLibraryIdentityOverlay,
  markNotSameInOverlay,
  mergeClustersInOverlay,
  readLibraryIdentityOverlay,
  setPrimarySourceInOverlay,
  splitMemberInOverlay,
} from "../library-identity-overlay";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { bindLocalReadingOwner, setLocalDataOwnerUid } from "../local-data-owner";
import { clearUserScopedReadingState, switchLocalReadingOwner } from "../local-data-cleanup";

const mocks = vi.hoisted(() => ({
  authUid: "user-A" as string | null,
  serverDocData: null as Record<string, unknown> | null,
  serverExists: false,
  docFromServerCalls: 0,
  transactionSetCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/shared/lib/firebase", () => ({
  initFirebase: vi.fn(async () => ({
    auth: { currentUser: mocks.authUid ? { uid: mocks.authUid } : null },
    db: { kind: "mock-db" },
  })),
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn((_db, ...segments: string[]) => ({ path: segments.join("/") })),
  getDocFromServer: vi.fn(async () => {
    mocks.docFromServerCalls += 1;
    return {
      exists: () => mocks.serverExists,
      data: () => mocks.serverDocData,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  }),
  runTransaction: vi.fn(async (_db, callback) => {
    const transaction = {
      get: async () => ({
        exists: () => mocks.serverExists,
        data: () => mocks.serverDocData,
      }),
      set: (_ref: unknown, data: Record<string, unknown>) => {
        mocks.transactionSetCalls.push(data);
        mocks.serverExists = true;
        mocks.serverDocData = data;
      },
    };
    return callback(transaction);
  }),
  serverTimestamp: vi.fn(() => "SERVER_TS"),
}));

describe("Wave 3 Single-Doc LibraryIdentity Overlay & CAS", () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.authUid = "user-A";
    mocks.serverDocData = null;
    mocks.serverExists = false;
    mocks.docFromServerCalls = 0;
    mocks.transactionSetCalls = [];
    bindLocalReadingOwner(null);
    useLibraryIdentityStore.getState().clearOverlay();
    useLibraryStore.getState().clearLibrary();
    useHistoryStore.getState().clearHistory();
  });

  it("loads users/{uid}/preferences/libraryIdentity with 1 server read and isolates uid", async () => {
    mocks.serverExists = true;
    mocks.serverDocData = {
      schemaVersion: 1,
      revision: 3,
      clusters: {
        c1: {
          clusterId: "c1",
          members: [
            { sourceId: "shinigami", mangaId: "s-1" },
            { sourceId: "komiku", mangaId: "k-1" },
          ],
          primary: { sourceId: "komiku", mangaId: "k-1" },
          updatedAt: "2026-12-14T00:00:00Z",
        },
      },
      notSamePairs: {},
    };

    const loaded = await readLibraryIdentityOverlay("user-A");
    expect(mocks.docFromServerCalls).toBe(1);
    expect(loaded.revision).toBe(3);
    expect(loaded.clusters.c1?.primary).toEqual({ sourceId: "komiku", mangaId: "k-1" });

    await expect(readLibraryIdentityOverlay("user-B")).rejects.toThrow(/Authenticated account changed/);
  });

  it("enforces Firestore transaction CAS revision check and bound local owner", async () => {
    setLocalDataOwnerUid("user-A");
    mocks.serverExists = true;
    mocks.serverDocData = { schemaVersion: 1, revision: 2, clusters: {}, notSamePairs: {} };

    const base = decodeLibraryIdentityOverlay(mocks.serverDocData);
    const merged = mergeClustersInOverlay(base, [{ sourceId: "shinigami", mangaId: "s1" }], [{ sourceId: "komiku", mangaId: "k1" }]);
    if ("blockedReason" in merged) throw new Error("unexpected block");

    await expect(commitLibraryIdentityOverlayCAS("user-A", 1, merged.overlay)).rejects.toThrow(
      "LIBRARY_IDENTITY_STALE_REVISION"
    );

    const committed = await commitLibraryIdentityOverlayCAS("user-A", 2, merged.overlay);
    expect(committed.revision).toBe(3);
    expect(mocks.transactionSetCalls).toHaveLength(1);
    expect(mocks.transactionSetCalls[0].revision).toBe(3);
  });

  it("isolates guest localStorage and switches cleanly across accounts without cross-leakage", async () => {
    await useLibraryIdentityStore.getState().mergeWorks(
      [{ sourceId: "shinigami", mangaId: "guest-a" }],
      [{ sourceId: "komiku", mangaId: "guest-b" }]
    );
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(1);

    mocks.authUid = "user-A";
    switchLocalReadingOwner("user-A");
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(0);

    await useLibraryIdentityStore.getState().mergeWorks(
      [{ sourceId: "shinigami", mangaId: "acct-a" }],
      [{ sourceId: "mangadex", mangaId: "acct-b" }]
    );
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(1);

    mocks.authUid = "user-B";
    switchLocalReadingOwner("user-B");
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(0);

    clearUserScopedReadingState();
    expect(useLibraryIdentityStore.getState().overlay).toEqual(createEmptyLibraryIdentityOverlay());
  });

  it("performs non-destructive merge, primary switch, split, and undo without mutating library/history records", async () => {
    useLibraryStore.getState().addToLibrary({
      id: "doc-shinigami",
      sourceId: "shinigami",
      mangaId: "sl-1",
      title: "Solo Leveling",
      addedAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    });
    useLibraryStore.getState().addToLibrary({
      id: "doc-komiku",
      sourceId: "komiku",
      mangaId: "sl-2",
      title: "Solo Leveling",
      addedAt: "2026-01-02T00:00:00Z",
      updatedAt: "2026-01-02T00:00:00Z",
    });
    useHistoryStore.getState().upsertHistory({
      sourceId: "shinigami",
      mangaId: "sl-1",
      chapterId: "ch-10",
      mangaTitle: "Solo Leveling",
      chapterTitle: "Chapter 10",
      readAt: 1000,
    });

    const libBefore = structuredClone(useLibraryStore.getState().items);
    const histBefore = structuredClone(useHistoryStore.getState().items);

    const ok = await useLibraryIdentityStore.getState().mergeWorks(
      [{ sourceId: "shinigami", mangaId: "sl-1" }],
      [{ sourceId: "komiku", mangaId: "sl-2" }]
    );
    expect(ok).toBe(true);
    expect(useLibraryStore.getState().items).toEqual(libBefore);
    expect(useHistoryStore.getState().items).toEqual(histBefore);
    expect(Object.values(useLibraryStore.getState().items).some((i) => "_compacted" in i)).toBe(false);

    // Split & undo round-trip
    await useLibraryIdentityStore.getState().splitSource(
      [
        { sourceId: "shinigami", mangaId: "sl-1" },
        { sourceId: "komiku", mangaId: "sl-2" },
      ],
      { sourceId: "komiku", mangaId: "sl-2" }
    );
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(0);

    const undone = await useLibraryIdentityStore.getState().undoLastAction();
    expect(undone).toBe(true);
    expect(Object.keys(useLibraryIdentityStore.getState().overlay.clusters)).toHaveLength(1);

    // Negative decision separates & blocks future re-merge
    let overlay = setPrimarySourceInOverlay(
      useLibraryIdentityStore.getState().overlay,
      [
        { sourceId: "shinigami", mangaId: "sl-1" },
        { sourceId: "komiku", mangaId: "sl-2" },
      ],
      { sourceId: "komiku", mangaId: "sl-2" }
    );
    overlay = splitMemberInOverlay(
      overlay,
      [
        { sourceId: "shinigami", mangaId: "sl-1" },
        { sourceId: "komiku", mangaId: "sl-2" },
      ],
      { sourceId: "komiku", mangaId: "sl-2" }
    );
    overlay = markNotSameInOverlay(
      overlay,
      [{ sourceId: "shinigami", mangaId: "sl-1" }],
      [{ sourceId: "komiku", mangaId: "sl-2" }]
    );
    const blocked = mergeClustersInOverlay(
      overlay,
      [{ sourceId: "shinigami", mangaId: "sl-1" }],
      [{ sourceId: "komiku", mangaId: "sl-2" }]
    );
    expect(blocked).toEqual({ blockedReason: "negative-decision" });
  });
});
