// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, type Auth } from "firebase/auth";
import {
  connectFirestoreEmulator, disableNetwork, doc, enableNetwork, getDocFromServer, getFirestore, setDoc, terminate, type Firestore,
} from "firebase/firestore";
import { executeGuestMerge, fetchCloudSnapshot, restoreGuestBackup, restoreGuestBackupToStores } from "../guest-merge-engine";
import { automaticReadingUploadAllowed, getLocalDataOwnerUid } from "../local-data-owner";
import { clearUserScopedReadingState, switchLocalReadingOwner } from "../local-data-cleanup";
import { protectImportedRows } from "../reading-sync-provenance";
import { pullCustomCollections, pushCustomCollections, retryPendingHistoryWrites } from "../sync-utils";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";

const session = vi.hoisted(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return values.size; },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  return { auth: null as Auth | null, db: null as Firestore | null };
});
vi.mock("@/shared/lib/firebase", () => ({ initFirebase: async () => session }));

const enabled = process.env.YOMIRRA_FIREBASE_EMULATOR_TEST === "1";
const clients: { app: FirebaseApp; auth: Auth; db: Firestore }[] = [];

function device(name: string) {
  const app = initializeApp({ projectId: "demo-yomirra-release", apiKey: "emulator-only-key", authDomain: "localhost" }, name);
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  const client = { app, auth, db };
  clients.push(client);
  return client;
}

const comic = (id: string): LibraryItem => ({
  id, title: id, sourceId: "fixture-source", mangaId: id,
  addedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
});

describe.skipIf(!enabled)("reading recovery on loopback Firestore", () => {
  let owner: ReturnType<typeof device>;
  let other: ReturnType<typeof device>;
  let uid: string;
  beforeAll(async () => {
    if (process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8080" ||
        process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099") {
      throw new Error("Refusing to run outside the explicit demo emulators");
    }
    owner = device("reading-recovery-owner");
    other = device("reading-recovery-other");
    uid = (await createUserWithEmailAndPassword(owner.auth, `recovery-${randomUUID()}@example.test`, "synthetic-password")).user.uid;
    await createUserWithEmailAndPassword(other.auth, `recovery-${randomUUID()}@example.test`, "synthetic-password");
    Object.assign(session, owner);
    await Promise.all([
      setDoc(doc(owner.db, `users/${uid}/libraryV2`, "cloud-comic"), comic("cloud-comic")),
      setDoc(doc(owner.db, `users/${uid}/library`, "legacy-comic"), comic("legacy-comic")),
      setDoc(doc(owner.db, `users/${uid}/history`, "fixture-source::cloud-comic::chapter"), {
        sourceId: "fixture-source", mangaId: "cloud-comic", chapterId: "chapter", readAt: 1000,
      }),
      setDoc(doc(owner.db, `users/${uid}/preferences`, "sources"), { disabledSources: ["fixture-source"] }),
      setDoc(doc(owner.db, `users/${uid}/preferences`, "collections"), { collections: [], membershipsByManga: {} }),
      setDoc(doc(owner.db, `users/${uid}/preferences`, "canonicalSources"), { values: { "cloud-comic": "fixture-source" } }),
    ]);
  }, 30_000);

  afterAll(async () => {
    for (const { app, db } of clients) {
      await terminate(db);
      await deleteApp(app);
    }
    vi.unstubAllGlobals();
  }, 15_000);

  it("uses server snapshots and keeps merge, replacement, restore, and local reset write-free", async () => {
    await expect(pushCustomCollections([], {}, {}, uid)).rejects.toThrow("owner changed");
    const cloud = await fetchCloudSnapshot(uid);
    expect(Object.keys(cloud.library)).toEqual(["cloud-comic", "legacy-comic"]);
    expect(cloud.collections?.updatedAt).toBe("");
    await disableNetwork(owner.db);
    try {
      await expect(fetchCloudSnapshot(uid)).rejects.toThrow();
    } finally {
      await enableNetwork(owner.db);
    }
    for (const strategy of ["merge", "cloud-replace"] as const) {
      const library = { "guest-comic": comic("guest-comic") };
      const history = {};
      useLibraryStore.setState({ items: library });
      useHistoryStore.setState({ items: history });
      useSettingsStore.setState({ perTitleSourcePreferences: {} });
      const result = await executeGuestMerge({ uid, strategy, guestSnapshot: { library, history }, cloudSnapshot: cloud });
      expect(result.stats.actualCloudWrites).toBe(0);
      expect(getLocalDataOwnerUid()).toBe(uid);
      expect(automaticReadingUploadAllowed(uid)).toBe(false);
      expect(Boolean(useLibraryStore.getState().items["guest-comic"])).toBe(strategy === "merge");
      expect(restoreGuestBackup()).toMatchObject({ library });
      expect(restoreGuestBackupToStores()).toBe(false);
      switchLocalReadingOwner(null);
      expect(restoreGuestBackupToStores()).toBe(true);
      clearUserScopedReadingState();
      expect(await fetchCloudSnapshot(uid)).toEqual(cloud);
    }
  }, 30_000);

  it("syncs collection deletes and status and rejects another owner's queued mutation", async () => {
    switchLocalReadingOwner(uid);
    const collectionStore = useCollectionStore.getState();
    collectionStore.createCollection("Synthetic reading list");
    const [collection] = useCollectionStore.getState().collections;
    expect(collection).toBeDefined();
    collectionStore.addMangaToCollection("cloud-comic", collection.id);
    collectionStore.setReadingStatus("cloud-comic", "reading");
    await collectionStore.flushCollections(uid);
    expect(await pullCustomCollections(uid, true)).toMatchObject({
      membershipsByManga: { "cloud-comic": [collection.id] }, readingStatusByManga: { "cloud-comic": "reading" },
    });
    collectionStore.clearReadingStatus("cloud-comic");
    collectionStore.deleteCollection(collection.id);
    await collectionStore.flushCollections(uid);
    expect(await pullCustomCollections(uid, true)).toMatchObject({ collections: [], membershipsByManga: {}, readingStatusByManga: {} });
    Object.assign(session, other);
    try {
      await expect(pushCustomCollections([], {}, {}, uid)).rejects.toThrow("owner changed");
      await expect(fetchCloudSnapshot(uid)).rejects.toThrow("Account changed");
      expect(await pullCustomCollections(other.auth.currentUser!.uid, true)).toBeNull();
    } finally {
      Object.assign(session, owner);
    }
  }, 30_000);

  it("retries a debounced progress change after returning to its account", async () => {
    switchLocalReadingOwner(uid);
    const key = "fixture-source::cloud-comic::pending-progress";
    const remote = doc(owner.db, `users/${uid}/history`, key);
    useHistoryStore.getState().upsertHistory({
      sourceId: "fixture-source", mangaId: "cloud-comic", chapterId: "pending-progress",
      mangaTitle: "Cloud Comic", chapterTitle: "Chapter 1", readAt: Date.now(),
    });
    useHistoryStore.getState().saveProgress("fixture-source", "cloud-comic", "pending-progress", 12);
    switchLocalReadingOwner(null);
    await retryPendingHistoryWrites(uid, () => useHistoryStore.getState().items);
    expect((await getDocFromServer(remote)).exists()).toBe(false);

    switchLocalReadingOwner(uid);
    expect(useHistoryStore.getState().items[key]?.pageIndex).toBe(12);
    await retryPendingHistoryWrites(uid, () => useHistoryStore.getState().items);
    expect((await getDocFromServer(remote)).data()?.pageIndex).toBe(12);
  }, 30_000);

  it("flushes queued collection deletions over concurrent Firestore updates without clobbering other-device changes", async () => {
    switchLocalReadingOwner(uid);
    const collectionStore = useCollectionStore.getState();
    collectionStore.clearCollections();
    const c1 = { id: "c1", name: "Delete offline", createdAt: "t1", updatedAt: "t1", sortOrder: 0 };
    const c2 = { id: "c2", name: "Keep", createdAt: "t2", updatedAt: "t2", sortOrder: 1 };
    const c3 = { id: "c3", name: "Device B collection", createdAt: "t3", updatedAt: "t3", sortOrder: 2 };

    // Seed Device A's local state before concurrent Device B updates.
    useCollectionStore.setState({
      collections: [c1, c2],
      membershipsByManga: { m1: ["c1"], m2: ["c2"] },
      readingStatusByManga: { m1: "reading", m2: "plan-to-read" },
      collectionsDirty: false,
      pendingCollectionOps: [],
    });

    // Simulate Device B updating Firestore first while Device A is offline.
    await setDoc(doc(owner.db, `users/${uid}/preferences`, "collections"), {
      collections: [c1, c2, c3],
      membershipsByManga: { m1: ["c1"], m2: ["c2"], m3: ["c3"] },
      readingStatusByManga: { m1: "reading", m2: "plan-to-read", m3: "completed" },
      updatedAt: "t-device-b",
    });

    // Queue Device A offline deletions without calling Firestore yet.
    await disableNetwork(owner.db);
    try {
      collectionStore.deleteCollection("c1");
      collectionStore.removeMangaFromCollection("m2", "c2");
      collectionStore.clearReadingStatus("m1");
    } finally {
      await enableNetwork(owner.db);
    }

    await collectionStore.flushCollections(uid);

    const cloudAfter = await pullCustomCollections(uid, true);
    expect(cloudAfter?.collections.map(c => c.id)).toEqual(["c2", "c3"]);
    expect(cloudAfter?.membershipsByManga).toEqual({ m3: ["c3"] });
    expect(cloudAfter?.readingStatusByManga).toEqual({ m2: "plan-to-read", m3: "completed" });
    expect(useCollectionStore.getState()).toMatchObject({
      collectionsDirty: false,
      pendingCollectionOps: [],
      membershipsByManga: { m3: ["c3"] },
      readingStatusByManga: { m2: "plan-to-read", m3: "completed" },
    });
    expect(useCollectionStore.getState().collections.map(c => c.id)).toEqual(["c2", "c3"]);
  }, 30_000);

  it("preserves device-only imported collection memberships and reading status across flush and cloud pull", async () => {
    switchLocalReadingOwner(uid);
    protectImportedRows(uid, { library: ["guest-comic"], history: [], preferences: [] });
    const collectionStore = useCollectionStore.getState();
    collectionStore.addMangaToCollection("guest-comic", "c2");
    collectionStore.setReadingStatus("guest-comic", "reading");
    await collectionStore.flushCollections(uid);

    const cloudAfter = await pullCustomCollections(uid, true);
    expect(cloudAfter?.membershipsByManga["guest-comic"]).toBeUndefined();
    expect(cloudAfter?.readingStatusByManga?.["guest-comic"]).toBeUndefined();

    collectionStore.syncWithCloud(
      cloudAfter!.collections,
      cloudAfter!.membershipsByManga,
      cloudAfter!.readingStatusByManga,
    );
    expect(useCollectionStore.getState()).toMatchObject({
      collectionsDirty: false,
      pendingCollectionOps: [],
      membershipsByManga: expect.objectContaining({ "guest-comic": ["c2"], m3: ["c3"] }),
      readingStatusByManga: expect.objectContaining({ "guest-comic": "reading", m3: "completed" }),
    });
  }, 30_000);
});
