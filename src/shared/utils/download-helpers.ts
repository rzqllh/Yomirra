import { forbidsOfflineMedia } from "@/shared/lib/pwa-cache-policy";

export const MANGADEX_DOWNLOAD_UNAVAILABLE = "Chapter MangaDex tidak bisa diunduh.";

export const OFFLINE_PAGE_DOWNLOAD_UNAVAILABLE = "Halaman ini tidak tersedia untuk unduhan offline";

export function isLiveOnlyImageProxyUrl(url: string): boolean {
  if (typeof window === "undefined") return false;
  const origin = window.location.origin;
  const endpoint = new URL(url, origin);
  return endpoint.origin === origin && endpoint.pathname === "/api/proxy/image" &&
    (endpoint.searchParams.has("ticket") || endpoint.searchParams.has("scope"));
}

export function isPrivateDownloadResponse(response: Response): boolean {
  return forbidsOfflineMedia(response);
}

export function supportsChapterDownloads(sourceId: string): boolean {
  return sourceId.trim().toLowerCase() !== "mangadex";
}

export function getDownloadChapterId(sourceId: string, mangaId: string, chapterId: string): string {
  // Safe encoding to prevent characters like / ? # from breaking the URL or key
  return `${encodeURIComponent(sourceId)}::${encodeURIComponent(mangaId)}::${encodeURIComponent(chapterId)}`;
}

export function getOfflineImageUrl(params: {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  pageIndex: number;
}): string {
  const chapterKey = getDownloadChapterId(params.sourceId, params.mangaId, params.chapterId);
  return `/offline-images/${chapterKey}/${params.pageIndex}`;
}
