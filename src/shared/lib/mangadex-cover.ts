export const MANGADEX_COVER_BASE = "https://uploads.mangadex.org/covers";

const mangaDexCover = /^https:\/\/uploads\.mangadex\.org\/covers\/([a-z\d-]+)\/([a-z\d_-]+\.(?:jpe?g|png|webp|gif))(?:\.512\.jpg)?$/i;

export function getMangaDexOriginalCoverUrl(url: string | undefined, mangaId?: string): string | undefined {
  if (!url) return undefined;
  const match = mangaDexCover.exec(url);
  if (!match || (mangaId !== undefined && match[1] !== mangaId)) return undefined;
  return `${MANGADEX_COVER_BASE}/${match[1]}/${match[2]}`;
}
