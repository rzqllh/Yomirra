import { CACHE_NAME, useDownloadStore } from "@/shared/store/download-store";
import { getDownloadChapterId } from "@/shared/utils/download-helpers";

// Cache Storage has no multi-delete transaction. Keep the original Responses
// until undo expires, and compensate any completed operations on failure.
export async function clearOfflineTitles(keys: Set<string>, sameOwner: () => boolean) {
  const state = useDownloadStore.getState();
  const chapters = Object.values(state.downloads).filter((entry) =>
    keys.has(JSON.stringify([entry.sourceId, entry.mangaId])) && entry.status === "downloaded");
  if (!chapters.length) throw new Error("Tidak ada unduhan yang sudah selesai.");
  const ids = new Set(chapters.map((entry) => entry.id));
  const cache = await caches.open(CACHE_NAME);
  const pages = new Map<Request, Response>();
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    const id = /^\/offline-images\/([^/]+)\/\d+$/.exec(path)?.[1];
    if (!id || !ids.has(id)) continue;
    const response = await cache.match(request);
    if (response) pages.set(request, response);
  }
  function check(restoring: boolean) {
    const current = useDownloadStore.getState();
    if (!sameOwner() || chapters.some((entry) =>
      getDownloadChapterId(entry.sourceId, entry.mangaId, entry.chapterId) !== entry.id ||
      current.activeDownloads.includes(entry.id) || current.queue.includes(entry.id) ||
      current.downloads[entry.id] !== (restoring ? undefined : entry))) {
      throw new Error("Unduhan berubah. Periksa lagi.");
    }
  }

  async function commit(restoring: boolean) {
    const changed: Request[] = [];
    try {
      check(restoring);
      for (const [request, response] of pages) {
        if (restoring) {
          if (await cache.match(request)) throw new Error("Halaman sudah diunduh kembali.");
          await cache.put(request, response.clone());
        } else if (!await cache.delete(request)) {
          throw new Error("Halaman tidak bisa dihapus.");
        }
        changed.push(request);
      }
      check(restoring);
      const downloads = { ...useDownloadStore.getState().downloads };
      for (const chapter of chapters) {
        if (restoring) downloads[chapter.id] = chapter;
        else delete downloads[chapter.id];
      }
      useDownloadStore.setState({ downloads });
    } catch (error) {
      for (const request of changed) {
        if (restoring) await cache.delete(request);
        else await cache.put(request, pages.get(request)!.clone());
      }
      throw error;
    }
  }
  await commit(false);
  return () => commit(true);
}
