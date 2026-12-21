export type ChapterPosition = [volume: number | null, chapter: number];

export interface MangaUpdateItem {
  savedTitleId?: string;
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  sourceName?: string;

  lastKnownChapterId?: string;
  lastKnownChapterNumber?: number;
  lastKnownChapterTitle?: string;

  latestChapterId?: string;
  latestChapterNumber?: number;
  /** Explicit volume-local numbering; absent on legacy/global cursors. */
  latestChapterVolume?: number;
  latestChapterTitle?: string;

  detectedSourceId?: string;
  detectedMangaId?: string;
  detectedSourceName?: string;
  isAlternateSource?: boolean;

  detectedAt?: string;
  lastCheckedAt?: string;
  seenAt?: string;
  manualUnread?: boolean;
  /** Separate chapter backlog from whether the notification has been seen. */
  unreadChapters?: ChapterPosition[];
  /** Source, title and chapter bindings with a resolved 1–2 page manifest. */
  shortChapterKeys?: string[];
  readThrough?: ChapterPosition;
  error?: string;
}
