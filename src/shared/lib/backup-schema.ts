import { z } from "@/shared/lib/browser-safe-zod";

// ISO timestamp validator helper
const isIsoDate = (val: string) => !isNaN(Date.parse(val));

// SourceRef used inside linkedSources
const sourceRefBackupSchema = z.object({
  sourceId: z.string().min(1),
  mangaId: z.string().min(1),
  addedAt: z.number().nonnegative().finite(),
  matchConfidence: z.enum(["CONFIRMED", "HIGH_CONFIDENCE", "AMBIGUOUS", "NO_MATCH"]),
});

export const libraryItemBackupSchema = z.object({
  sourceId: z.string().min(1),
  mangaId: z.string().min(1),
  title: z.string().min(1),
  coverUrl: z.string().optional(),
  author: z.string().optional(),
  status: z.string().optional(),
  format: z.string().optional(),
  sourceName: z.string().optional(),
  addedAt: z.string().refine(isIsoDate, { message: "addedAt harus berupa ISO date string yang valid" }),
  updatedAt: z.string().refine(isIsoDate, { message: "updatedAt harus berupa ISO date string yang valid" }),
  lastReadChapterId: z.string().optional(),
  lastReadChapterTitle: z.string().optional(),
  lastReadAt: z.string().optional(),
  highestMilestoneChapterId: z.string().optional(),
  highestMilestoneChapterTitle: z.string().optional(),
  highestMilestoneIndex: z.number().int().min(0).optional(),
  isBookmarked: z.boolean().optional(),
  releaseDay: z.number().int().min(0).max(6).optional(),
  userRating: z.number().min(1).max(10).optional(),
  isNsfw: z.boolean().optional(),
});

export const historyItemBackupSchema = z.object({
  sourceId: z.string().min(1),
  mangaId: z.string().min(1),
  chapterId: z.string().min(1),
  mangaTitle: z.string().min(1),
  chapterTitle: z.string().optional(),
  coverUrl: z.string().optional(),
  sourceName: z.string().optional(),
  pageIndex: z.number().min(0).optional(),
  pageOffset: z.number().optional(),
  offsetRatio: z.number().min(0).max(1).optional(),
  totalPages: z.number().min(0).optional(),
  progressPercent: z.number().min(0).max(100).optional(),
  seriesProgressPercent: z.number().min(0).max(100).optional(),
  chapterIndex: z.number().min(0).optional(),
  totalChapters: z.number().min(0).optional(),
  scrollPercent: z.number().min(0).max(100).optional(),
  readAt: z.number().positive().finite(),
  savedTitleId: z.string().min(1).optional(),
  chapterNumber: z.number().finite().optional(),
  status: z.string().optional(),
  isCompact: z.boolean().optional(),
  isNsfw: z.boolean().optional(),
});

export const whitelistedSettingsSchema = z.object({
  dataSaver: z.boolean(),
  hideNsfw: z.boolean(),
  keepScreenAwakeDuringDownloads: z.boolean(),
  theme: z.enum(["light", "dark", "system"]),
});

export const readerPreferencesBackupSchema = z.object({
  imageFit: z.enum(["width", "contained"]),
  pageGap: z.enum(["none", "small", "comfortable"]),
  background: z.enum(["black", "deepLagoon", "mist", "system"]),
  toolbarBehavior: z.enum(["auto-hide", "always-visible"]),
  preloadIntensity: z.enum(["light", "balanced", "aggressive"]),
  showPageProgress: z.boolean(),
  disableDoubleTapZoom: z.boolean().optional(),
  readingDirection: z.enum(["ltr", "rtl"]),
  readingMode: z.enum(["auto", "vertical", "paged"]),
  keepScreenAwakeWhileReading: z.boolean(),
});

export const sourcePreferencesBackupSchema = z.object({
  disabledSources: z.array(z.string()),
  hiddenFromHomeSources: z.array(z.string()),
});

export const statsBackupSchema = z.object({
  totalReadingTimeMs: z.number().min(0).finite(),
});

const chapterPosition = z.tuple([z.number().int().nonnegative().nullable(), z.number().nonnegative()]);

export const updateItemBackupSchema = z.object({
  sourceId: z.string().min(1),
  mangaId: z.string().min(1),
  mangaTitle: z.string().min(1),
  coverUrl: z.string().optional(),
  sourceName: z.string().optional(),
  lastKnownChapterId: z.string().optional(),
  lastKnownChapterNumber: z.number().optional(),
  lastKnownChapterTitle: z.string().optional(),
  latestChapterId: z.string().optional(),
  latestChapterNumber: z.number().optional(),
  latestChapterVolume: z.number().int().nonnegative().optional(),
  unreadChapters: z.array(chapterPosition).optional(),
  shortChapterKeys: z.array(z.string()).optional(),
  readThrough: chapterPosition.optional(),
  latestChapterTitle: z.string().optional(),
  detectedAt: z.string().optional(),
  lastCheckedAt: z.string().optional(),
  seenAt: z.string().optional(),
  manualUnread: z.boolean().optional(),
  error: z.string().optional(),
});

export const collectionBackupSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sortOrder: z.number().optional(),
  pinned: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const yomirraBackupSchemaV1 = z.object({
  schemaVersion: z.literal(1),
  appVersion: z.string().min(1),
  exportedAt: z.string().refine(isIsoDate, { message: "exportedAt harus berupa ISO date string yang valid" }),
  data: z.object({
    library: z.array(libraryItemBackupSchema),
    history: z.array(historyItemBackupSchema),
    updates: z.array(updateItemBackupSchema).max(1000, "Updates tidak boleh melebihi 1000 item").optional(),
    settings: whitelistedSettingsSchema,
    readerPreferences: readerPreferencesBackupSchema,
    sourcePreferences: sourcePreferencesBackupSchema,
    stats: statsBackupSchema,
  }),
});

export const yomirraBackupSchemaV2 = z.object({
  schemaVersion: z.literal(2),
  appVersion: z.string().min(1),
  exportedAt: z.string().refine(isIsoDate, { message: "exportedAt harus berupa ISO date string yang valid" }),
  data: z.object({
    library: z.array(libraryItemBackupSchema),
    history: z.array(historyItemBackupSchema),
    updates: z.array(updateItemBackupSchema).max(1000, "Updates tidak boleh melebihi 1000 item").optional(),
    collections: z.array(collectionBackupSchema).max(100, "Koleksi tidak boleh melebihi 100 item").optional(),
    membershipsByManga: z.record(z.string(), z.array(z.string())).optional(),
    readingStatusByManga: z.record(z.string(), z.enum(["reading", "completed", "on-hold", "dropped", "plan-to-read"])).optional(),
    settings: whitelistedSettingsSchema,
    readerPreferences: readerPreferencesBackupSchema,
    sourcePreferences: sourcePreferencesBackupSchema,
    stats: statsBackupSchema,
  }),
});

// V3 library item schema — includes Phase 1 identity fields
export const libraryItemV2BackupSchema = libraryItemBackupSchema.extend({
  canonicalId: z.string().trim().min(1).max(160).optional(),
  lastReadChapter: z.number().finite().nonnegative().optional(),
  canonicalWorkId: z.string().optional(),
  savedTitleAliases: z.array(z.string()).optional(),
  progressBySource: z.record(z.string(), libraryItemBackupSchema.pick({
    lastReadChapterId: true, lastReadChapterTitle: true, lastReadAt: true,
    highestMilestoneChapterId: true, highestMilestoneChapterTitle: true, highestMilestoneIndex: true,
  })).optional(),
  id: z.string().min(1).optional(), // SavedTitleId
  schemaVersion: z.literal(2).optional(),
  primarySourceId: z.string().min(1).optional(),
  primaryMangaId: z.string().min(1).optional(),
  linkedSources: z.array(sourceRefBackupSchema).optional(),
});

export const yomirraBackupSchemaV3 = z.object({
  schemaVersion: z.literal(3),
  appVersion: z.string().min(1),
  exportedAt: z.string().refine(isIsoDate, { message: "exportedAt harus berupa ISO date string yang valid" }),
  data: z.object({
    library: z.array(libraryItemV2BackupSchema),
    history: z.array(historyItemBackupSchema),
    updates: z.array(updateItemBackupSchema).max(1000, "Updates tidak boleh melebihi 1000 item").optional(),
    collections: z.array(collectionBackupSchema).max(100, "Koleksi tidak boleh melebihi 100 item").optional(),
    membershipsByManga: z.record(z.string(), z.array(z.string())).optional(),
    readingStatusByManga: z.record(z.string(), z.enum(["reading", "completed", "on-hold", "dropped", "plan-to-read"])).optional(),
    settings: whitelistedSettingsSchema,
    readerPreferences: readerPreferencesBackupSchema,
    sourcePreferences: sourcePreferencesBackupSchema,
    stats: statsBackupSchema,
  }),
});

export type YomirraBackupV1 = z.infer<typeof yomirraBackupSchemaV1>;
export type YomirraBackupV2 = z.infer<typeof yomirraBackupSchemaV2>;
export type YomirraBackupV3 = z.infer<typeof yomirraBackupSchemaV3>;
export type LibraryItemBackup = z.infer<typeof libraryItemBackupSchema>;
export type LibraryItemV2Backup = z.infer<typeof libraryItemV2BackupSchema>;
export type HistoryItemBackup = z.infer<typeof historyItemBackupSchema>;
export type UpdateItemBackup = z.infer<typeof updateItemBackupSchema>;
export type CollectionBackup = z.infer<typeof collectionBackupSchema>;

export type AnyYomirraBackup = YomirraBackupV1 | YomirraBackupV2 | YomirraBackupV3;

export type ImportMode = "merge" | "replace";

export interface DryRunPathError {
  path: string;
  message: string;
}

export interface DryRunPreview {
  validLibraryCount: number;
  validHistoryCount: number;
  invalidItemCount: number;
  duplicateInPayloadCount: number;
  existingConflictCount: number;
  addedCount: number;
  replacedCount: number;
  retainedCount: number;
  excludedNsfwCount: number;
  warnings: string[];
  errors: DryRunPathError[];
  isVersionSupported: boolean;
  backupPayload?: AnyYomirraBackup;
}
