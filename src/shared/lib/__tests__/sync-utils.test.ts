import { describe, it, expect, vi, beforeEach } from 'vitest';
import { applyCollectionOps, deleteHistoryItem, deleteLibraryItem, deleteMangaHistory, PartialHistoryDeletionError, pullCustomCollections, pullHistoryData, pullLegacyLibraryData, pushCustomCollections, pushLibraryItem, pushHistoryItem, retryPendingHistoryWrites } from '../sync-utils';
import { initFirebase } from '../firebase';
import { pendingHistoryWrites, protectImportedRows } from '../reading-sync-provenance';

vi.mock('../firebase', () => ({
  initFirebase: vi.fn().mockResolvedValue({
    auth: { currentUser: { uid: 'user123' } },
    db: {}
  })
}));

vi.mock('firebase/firestore', () => {
  const getDocs = vi.fn().mockResolvedValue({
    docs: [{ ref: 'docRef1', data: () => ({ sourceId: 'shinigami', mangaId: 'manga1' }) }],
  });
  return ({
  doc: vi.fn((...path) => ({ path: path.slice(1).join('/') })),
  setDoc: vi.fn().mockResolvedValue(undefined),
  getDocFromServer: vi.fn(),
  runTransaction: vi.fn(),
  deleteDoc: vi.fn().mockResolvedValue(undefined),
  collection: vi.fn(),
  query: vi.fn(),
  where: vi.fn((field, op, val) => ({ field, op, val })),
  getDocs,
  getDocsFromServer: vi.fn(async (...args: unknown[]) => ({
    metadata: { fromCache: false, hasPendingWrites: false },
    ...await getDocs(...args),
  })),
  writeBatch: vi.fn(() => ({
    delete: vi.fn(),
    set: vi.fn(),
    commit: vi.fn().mockResolvedValue(undefined)
  }))
  });
});

describe('Firestore Sync Utils Regression Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('yomirra-local-data-owner-uid', 'user123');
  });
  it('rejects an account switch while Firebase initialization is pending', async () => {
    let resolveFirebase!: (value: never) => void;
    localStorage.setItem('yomirra-local-data-owner-uid', 'owner-A');
    vi.mocked(initFirebase).mockImplementationOnce(() => new Promise(resolve => { resolveFirebase = resolve; }));
    const pending = pushHistoryItem({ sourceId: 's', mangaId: 'm', chapterId: 'c', mangaTitle: 'M', readAt: 1 }, 'owner-A');
    resolveFirebase({ auth: { currentUser: { uid: 'owner-B' } }, db: {} } as never);
    await expect(pending).rejects.toThrow(/Account changed/);
  });

  it('returns identical reads for a legacy collections document without updatedAt', async () => {
    const firestore = await import('firebase/firestore');
    vi.mocked(firestore.getDocFromServer).mockResolvedValue({
      metadata: { fromCache: false, hasPendingWrites: false }, exists: () => true,
      data: () => ({ collections: [], membershipsByManga: {} }),
    } as never);
    const before = await pullCustomCollections('user123', true);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(before?.updatedAt).toBe('');
    expect(await pullCustomCollections('user123', true)).toEqual(before);
  });

  it('keeps imported history and saved titles local at direct upsert and deletion boundaries', async () => {
    const firestore = await import('firebase/firestore');
    const history = { sourceId: 'source', mangaId: 'manga', chapterId: 'chapter', mangaTitle: 'M', readAt: 100 };
    const title = { id: 'saved', sourceId: 'source', mangaId: 'manga', title: 'M', addedAt: '2026-01-01', updatedAt: '2026-01-01' };
    protectImportedRows('user123', { library: ['saved', 'source::manga'], history: ['source::manga::chapter'], preferences: [] });
    const writes = vi.mocked(firestore.setDoc).mock.calls.length;
    const batches = vi.mocked(firestore.writeBatch).mock.calls.length;
    await pushHistoryItem(history);
    await deleteHistoryItem('source', 'manga', 'chapter');
    await pushLibraryItem({ ...title, id: 'linked-id', savedTitleAliases: ['saved'] });
    await deleteLibraryItem('source', 'manga', 'saved');
    expect(firestore.setDoc).toHaveBeenCalledTimes(writes);
    expect(firestore.writeBatch).toHaveBeenCalledTimes(batches);
    await pushHistoryItem({ ...history, chapterId: 'new', savedTitleId: 'saved' });
    expect(firestore.setDoc).toHaveBeenLastCalledWith({ path: 'users/user123/history/source::manga::new' }, { ...history, chapterId: 'new' });
  });

  it('retries owner-bound progress markers using the existing row and respects newer server tombstones', async () => {
    const firestore = await import('firebase/firestore');
    const history = { sourceId: 'source', mangaId: 'manga', chapterId: 'chapter', mangaTitle: 'M', readAt: 100 };
    vi.mocked(firestore.setDoc).mockRejectedValueOnce(new Error('offline'));
    await expect(pushHistoryItem(history)).rejects.toThrow('offline');
    const [marker] = pendingHistoryWrites('user123');
    expect(marker).toEqual({ id: 'source::manga::chapter', readAt: 100, token: expect.any(String) });
    expect(marker.token).not.toContain('M');
    const set = vi.fn();
    vi.mocked(firestore.runTransaction).mockImplementation(async (_db, operation) => operation({
      get: async () => ({ data: () => ({ _deleted: true, deletedAt: 200 }) }), set,
    } as never));
    await retryPendingHistoryWrites('other', () => ({ [marker.id]: history }));
    expect(pendingHistoryWrites('user123')).toHaveLength(1);
    await retryPendingHistoryWrites('user123', () => ({ [marker.id]: history }));
    expect(set).not.toHaveBeenCalled();
    expect(pendingHistoryWrites('user123')).toEqual([]);
  });
  it('blocks history writes and deletes for another account', async () => {
    const item = { sourceId: 's', mangaId: 'm', chapterId: 'c', mangaTitle: 'M', readAt: 1 };
    await expect(pushHistoryItem(item, 'owner-A')).rejects.toThrow(/Account changed/);
    await expect(deleteHistoryItem('s', 'm', 'c', 'owner-A')).rejects.toThrow(/Account changed/);
    await expect(deleteMangaHistory('s', 'm', 'owner-A')).rejects.toThrow(/Account changed/);
    await expect(pushHistoryItem(item, null)).resolves.toBeUndefined();
  });

  it('uses scoped query instead of full scan for deleteMangaHistory', async () => {
    const firestore = await import('firebase/firestore');
    
    await deleteMangaHistory('shinigami', 'manga1');
    
    expect(firestore.query).toHaveBeenCalled();
    expect(firestore.where).toHaveBeenCalledWith('sourceId', '==', 'shinigami');
    expect(firestore.where).toHaveBeenCalledWith('mangaId', '==', 'manga1');
  });

  it('commits canonical and legacy library tombstones atomically with the required identity fields', async () => {
    const firestore = await import('firebase/firestore');

    await deleteLibraryItem('shinigami', 'manga1', 'saved-title-1');
    const libraryBatch = vi.mocked(firestore.writeBatch).mock.results[1]?.value;

    expect(libraryBatch.set).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'users/user123/libraryV2/saved-title-1' }),
      expect.objectContaining({
        _deleted: true,
        id: 'saved-title-1',
        sourceId: 'shinigami',
        mangaId: 'manga1',
        deletedAt: expect.any(String),
      }),
    );
    expect(libraryBatch.set).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'users/user123/library/shinigami::manga1' }),
      expect.objectContaining({ _deleted: true, deletedAt: expect.any(String) }),
    );
    expect(libraryBatch.commit).toHaveBeenCalledOnce();

    await deleteHistoryItem('shinigami', 'manga1', 'chapter-1');
    expect(firestore.setDoc).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'users/user123/history/shinigami::manga1::chapter-1' }),
      expect.objectContaining({
        _deleted: true,
        sourceId: 'shinigami',
        mangaId: 'manga1',
        chapterId: 'chapter-1',
        deletedAt: expect.any(String),
      }),
    );
    expect(firestore.deleteDoc).not.toHaveBeenCalled();
  });

  it('keeps legacy and history tombstones out of public pull helpers', async () => {
    const firestore = await import('firebase/firestore');
    vi.mocked(firestore.getDocs)
      .mockResolvedValueOnce({
        docs: [
          { data: () => ({ sourceId: 'source', mangaId: 'live' }) },
          { data: () => ({ _deleted: true, sourceId: 'source', mangaId: 'deleted' }) },
        ],
      } as never)
      .mockResolvedValueOnce({
        docs: [
          { data: () => ({ sourceId: 'source', mangaId: 'live', chapterId: '1', readAt: 1 }) },
          { data: () => ({ _deleted: true, sourceId: 'source', mangaId: 'deleted', chapterId: '2' }) },
        ],
      } as never);

    await expect(pullLegacyLibraryData()).resolves.toEqual([{ sourceId: 'source', mangaId: 'live' }]);
    await expect(pullHistoryData()).resolves.toEqual([{ sourceId: 'source', mangaId: 'live', chapterId: '1', readAt: 1 }]);
  });

  it('rejects deletion when Firebase is unavailable so store rollback can run', async () => {
    vi.mocked(initFirebase).mockResolvedValueOnce({ auth: null, db: null } as never);

    await expect(deleteLibraryItem('source', 'manga', 'saved-title')).rejects.toThrow(/Firebase/i);
  });

  it('rejects a strict legacy pull when Firestore cannot read migration data', async () => {
    const firestore = await import('firebase/firestore');
    vi.mocked(firestore.getDocs).mockRejectedValueOnce(new Error('legacy read failed'));

    await expect(pullLegacyLibraryData({ strict: true })).rejects.toThrow('legacy read failed');
  });

  it.each([
    { auth: null, db: null },
    { auth: null, db: {} },
    { auth: { currentUser: null }, db: {} },
  ])('rejects strict legacy reads without Firebase or authentication: %j', async (firebase) => {
    vi.mocked(initFirebase).mockResolvedValueOnce(firebase as never);
    await expect(pullLegacyLibraryData({ strict: true, expectedUid: 'user123' })).rejects.toThrow(/Firebase|authenticated/i);
    vi.mocked(initFirebase).mockResolvedValueOnce(firebase as never);
    await expect(pullLegacyLibraryData()).resolves.toEqual([]);
  });

  it('rejects a legacy read for a different expected account before querying', async () => {
    const firestore = await import('firebase/firestore');
    const reads = vi.mocked(firestore.getDocs).mock.calls.length;
    await expect(pullLegacyLibraryData({ strict: true, expectedUid: 'other-user' })).rejects.toThrow(/Account changed/);
    expect(firestore.getDocs).toHaveBeenCalledTimes(reads);
  });

  it('rejects strict legacy data returned after its initiating account signs out', async () => {
    const firestore = await import('firebase/firestore');
    const auth = { currentUser: { uid: 'user123' } as { uid: string } | null };
    vi.mocked(initFirebase).mockResolvedValueOnce({ auth, db: {} } as never);
    let release!: (value: never) => void;
    vi.mocked(firestore.getDocs).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const pending = pullLegacyLibraryData({ strict: true, expectedUid: 'user123' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    auth.currentUser = null;
    release({ docs: [{ data: () => ({ sourceId: 's', mangaId: 'private' }) }] } as never);
    await expect(pending).rejects.toThrow(/Account changed/);
  });

  it('keeps guest library mutations local-only without creating cloud tombstones', async () => {
    const firestore = await import('firebase/firestore');
    const previousCommits = vi.mocked(firestore.writeBatch).mock.calls.length;
    const previousPushes = vi.mocked(firestore.setDoc).mock.calls.length;

    await deleteLibraryItem('source', 'guest-title', 'saved-guest', null);
    await pushLibraryItem({
      sourceId: 'source', mangaId: 'guest-title', title: 'Guest',
      addedAt: '2026-10-29', updatedAt: '2026-10-29',
    }, null);

    expect(vi.mocked(firestore.writeBatch).mock.calls.length).toBe(previousCommits);
    expect(vi.mocked(firestore.setDoc).mock.calls.length).toBe(previousPushes);
  });

  it('refuses cross-account writes and deletes while a queued mutation is settling', async () => {
    const item = {
      id: 'saved-owner-a', sourceId: 'source', mangaId: 'manga',
      title: 'Account A', addedAt: '2026-10-29', updatedAt: '2026-10-29',
    };
    await expect(pushLibraryItem(item, 'owner-A')).rejects.toThrow(/Account changed/);
    await expect(deleteLibraryItem('source', 'manga', 'saved-owner-a', 'owner-A')).rejects.toThrow(/Account changed/);
  });

  const historyDocs = (count: number) => Array.from({ length: count }, (_, index) => ({
    ref: `history-${index}`,
    data: () => ({ sourceId: 'source', mangaId: 'manga', chapterId: `chapter-${index}` }),
  }));

  it('waits for each 450-operation batch before starting the next', async () => {
    const firestore = await import('firebase/firestore');
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const started = new Promise<void>(resolve => { firstStarted = resolve; });
    const first = { set: vi.fn(), commit: vi.fn(() => {
      firstStarted();
      return new Promise<void>(resolve => { releaseFirst = resolve; });
    }) };
    const second = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    const third = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: historyDocs(901) } as never);
    vi.mocked(firestore.writeBatch)
      .mockReturnValueOnce(first as never)
      .mockReturnValueOnce(second as never)
      .mockReturnValueOnce(third as never);

    const pending = deleteMangaHistory('source', 'manga');
    await started;
    expect(first.set).toHaveBeenCalledTimes(450);
    expect(second.set).not.toHaveBeenCalled();
    expect(second.commit).not.toHaveBeenCalled();
    releaseFirst();
    await pending;
    expect([first.set.mock.calls.length, second.set.mock.calls.length, third.set.mock.calls.length]).toEqual([450, 450, 1]);
    for (const batch of [first, second, third]) expect(batch.commit).toHaveBeenCalledOnce();
  });

  it('uses one deletion timestamp even when batch commits take time', async () => {
    const firestore = await import('firebase/firestore');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-10-30T00:00:00Z'));
      const first = { set: vi.fn(), commit: vi.fn(async () => { vi.setSystemTime(new Date('2026-10-30T00:01:00Z')); }) };
      const second = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
      vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: historyDocs(451) } as never);
      vi.mocked(firestore.writeBatch).mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);
      await deleteMangaHistory('source', 'manga');
      expect(first.set.mock.calls[0][1].deletedAt).toBe('2026-10-30T00:00:00.000Z');
      expect(second.set.mock.calls[0][1].deletedAt).toBe(first.set.mock.calls[0][1].deletedAt);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports exactly the committed chapters after a later batch fails and stops', async () => {
    const firestore = await import('firebase/firestore');
    const first = { set: vi.fn(), commit: vi.fn().mockResolvedValue(undefined) };
    const second = { set: vi.fn(), commit: vi.fn().mockRejectedValue(new Error('quota exceeded')) };
    const priorBatches = vi.mocked(firestore.writeBatch).mock.calls.length;
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: historyDocs(901) } as never);
    vi.mocked(firestore.writeBatch).mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);
    let thrown: unknown;
    try { await deleteMangaHistory('source', 'manga'); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(PartialHistoryDeletionError);
    expect((thrown as PartialHistoryDeletionError).committedChapterIds).toEqual(
      Array.from({ length: 450 }, (_, index) => `chapter-${index}`),
    );
    expect(firestore.writeBatch).toHaveBeenCalledTimes(priorBatches + 2);
    expect(second.commit).toHaveBeenCalledOnce();
  });

  it('preserves the original error when the first batch fails', async () => {
    const firestore = await import('firebase/firestore');
    const failure = new Error('first batch unavailable');
    const first = { set: vi.fn(), commit: vi.fn().mockRejectedValue(failure) };
    const priorBatches = vi.mocked(firestore.writeBatch).mock.calls.length;
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: historyDocs(901) } as never);
    vi.mocked(firestore.writeBatch).mockReturnValueOnce(first as never);
    await expect(deleteMangaHistory('source', 'manga')).rejects.toBe(failure);
    expect(firestore.writeBatch).toHaveBeenCalledTimes(priorBatches + 1);
  });

  it('skips existing tombstones without changing their timestamps', async () => {
    const firestore = await import('firebase/firestore');
    const priorBatches = vi.mocked(firestore.writeBatch).mock.calls.length;
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: [{
      ref: 'old', data: () => ({ _deleted: true, deletedAt: '2020-01-01', sourceId: 'source', mangaId: 'manga', chapterId: 'old' }),
    }] } as never);
    await deleteMangaHistory('source', 'manga');
    expect(firestore.writeBatch).toHaveBeenCalledTimes(priorBatches);
  });

  it('stops after an account switch between commits and reports the committed chunk', async () => {
    const firestore = await import('firebase/firestore');
    const auth = { currentUser: { uid: 'user123' } };
    vi.mocked(initFirebase).mockResolvedValueOnce({ auth, db: {} } as never);
    const first = { set: vi.fn(), commit: vi.fn(async () => { auth.currentUser = { uid: 'other-user' }; }) };
    const priorBatches = vi.mocked(firestore.writeBatch).mock.calls.length;
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: historyDocs(901) } as never);
    vi.mocked(firestore.writeBatch).mockReturnValueOnce(first as never);
    await expect(deleteMangaHistory('source', 'manga')).rejects.toMatchObject({
      name: 'PartialHistoryDeletionError',
      committedChapterIds: Array.from({ length: 450 }, (_, index) => `chapter-${index}`),
    });
    expect(firestore.writeBatch).toHaveBeenCalledTimes(priorBatches + 1);
  });

  it('applies queued collection ops transactionally without overwriting concurrent cloud additions', async () => {
    const firestore = await import('firebase/firestore');
    const c1 = { id: 'c1', name: 'Delete Me', createdAt: 't', updatedAt: 't', sortOrder: 0 };
    const c2 = { id: 'c2', name: 'Keep Me', createdAt: 't', updatedAt: 't', sortOrder: 1 };
    const c3 = { id: 'c3', name: 'Other Device', createdAt: 't', updatedAt: 't', sortOrder: 2 };
    let written: Record<string, unknown> | undefined;
    vi.mocked(firestore.runTransaction).mockImplementationOnce(async (_db, operation) => operation({
      get: async () => ({
        data: () => ({
          collections: [c1, c2, c3],
          membershipsByManga: { m1: ['c1'], m2: ['c2'], m3: ['c3'] },
          readingStatusByManga: { m1: 'reading', m3: 'completed' },
        }),
      }),
      set: (_ref: unknown, data: Record<string, unknown>) => { written = data; },
    } as never));

    protectImportedRows('user123', { library: ['guest-comic'], history: [], preferences: [] });
    const merged = await pushCustomCollections(
      [c2],
      {},
      {},
      'user123',
      [
        { type: 'deleteCollection', id: 'c1' },
        { type: 'removeMembership', mangaKeys: ['m2'], collectionId: 'c2' },
        { type: 'clearReadingStatus', mangaKeys: ['m1'] },
        { type: 'addMembership', mangaKey: 'guest-comic', collectionId: 'c2' },
        { type: 'setReadingStatus', mangaKey: 'guest-comic', status: 'reading' },
      ],
    );

    expect(merged).toEqual({
      collections: [
        { ...c2, sortOrder: 0 },
        { ...c3, sortOrder: 1 },
      ],
      membershipsByManga: { m3: ['c3'] },
      readingStatusByManga: { m3: 'completed' },
    });
    expect(written).toMatchObject(merged!);

    expect(applyCollectionOps(
      { collections: [c1, c2, c3], membershipsByManga: {}, readingStatusByManga: {} },
      [{ type: 'reorderCollections', ids: ['c2', 'c1'] }],
    ).collections.map(c => c.id)).toEqual(['c2', 'c1', 'c3']);
  });
});
