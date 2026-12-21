import { apiClient } from "@/shared/api-client";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useUpdateStore, getUpdateKey } from "@/shared/store/update-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourceHealthStore } from "@/shared/store/source-health-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { parseChapterNumber } from "@/shared/lib/chapter-parser";
import { chapterNavigationLabel, readChapterNumberEvidence } from "@/shared/lib/alternate-chapter-mapping";
import { groupVerifiedCatalogEntries, resolveCanonicalGroupPreference } from "@/shared/lib/canonical-identity";
import { getReadingOwnerRevision, readBoundLocalOwner } from "@/shared/lib/local-data-owner";
import type { Chapter } from "@/shared/sources/source-types";
import type { ChapterPosition } from "@/shared/types/update";
import { useHistoryStore } from "@/shared/store/history-store";
import { CONCURRENCY_LIMIT, updateQueue } from "./update-queue";
import { chapterBacklog } from "./unread-chapters";
import { chapterBindingKey } from "./canonical-chapters";
import { isNoticeChapter, isShortForm, validateChapter } from "./sources/chapter-validator";

export const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
export { CONCURRENCY_LIMIT };

export interface ScanOptions {
  forceRefresh?: boolean;
  cooldownMs?: number;
  signal?: AbortSignal;
  maxItems?: number;
  prioritizeRecent?: boolean;
  onlyKeys?: readonly string[];
}

export interface ScanError {
  sourceId: string;
  mangaId: string;
  error: string;
}

export interface ScanResult {
  totalScanned: number;
  updatesDetected: number;
  skippedCooldown: number;
  errors: ScanError[];
  deferred?: { keys: string[]; retryAt: number; ownerRevision: number };
}

function retryTimeForLimit(error: unknown): number | null {
  const failure = error as { status?: number; code?: string; retryAfterSeconds?: number } | null;
  if (failure?.status !== 429 && failure?.code !== "RATE_LIMITED") return null;
  return Date.now() + (failure.retryAfterSeconds ?? 60) * 1000;
}

export async function scanLibraryUpdates(options: ScanOptions = {}): Promise<ScanResult> {
  const result: ScanResult = { totalScanned: 0, updatesDetected: 0, skippedCooldown: 0, errors: [] };
  let owner: string | null;
  try { owner = readBoundLocalOwner(); } catch { return result; }
  const revision = getReadingOwnerRevision();
  const cancelled = () => {
    if (options.signal?.aborted || getReadingOwnerRevision() !== revision) return true;
    try { return readBoundLocalOwner() !== owner; } catch { return true; }
  };
  const requested = options.onlyKeys && new Set(options.onlyKeys);
  let libraryItems = Object.values(useLibraryStore.getState().items || {})
    .filter((item) => item?.sourceId && item.mangaId && item.isBookmarked !== false &&
      (!requested || requested.has(getUpdateKey(item.sourceId, item.mangaId))));
  const getExistingUpdate = (item: LibraryItem) => {
    const updateItems = useUpdateStore.getState().items;
    return [
      item.id ? updateItems[item.id] : undefined,
      updateItems[getUpdateKey(item.sourceId, item.mangaId)],
    ].find((update) => update?.sourceId === item.sourceId && update.mangaId === item.mangaId);
  };
  const cooldown = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const now = Date.now();

  if (libraryItems.length === 0) {
    return result;
  }

  // Prioritize recently read or updated items if requested
  if (options.prioritizeRecent) {
    libraryItems = [...libraryItems].sort((a, b) => {
      const timeA = Date.parse(a.lastReadAt || a.updatedAt || a.addedAt || "0");
      const timeB = Date.parse(b.lastReadAt || b.updatedAt || b.addedAt || "0");
      return (isNaN(timeB) ? 0 : timeB) - (isNaN(timeA) ? 0 : timeA);
    });
  }

  // Filter items needing scan
  const itemsToScan: LibraryItem[] = [];

  for (const item of libraryItems) {
    if (cancelled()) break;

    // Check cooldown unless forceRefresh is true
    if (!options.forceRefresh) {
      const existingUpdate = getExistingUpdate(item);
      if (existingUpdate?.lastCheckedAt) {
        const lastCheckedTime = Date.parse(existingUpdate.lastCheckedAt);
        if (!isNaN(lastCheckedTime) && now - lastCheckedTime < cooldown) {
          result.skippedCooldown++;
          result.totalScanned++;
          continue;
        }
      }
    }

    itemsToScan.push(item);
    if (options.maxItems && options.maxItems > 0 && itemsToScan.length >= options.maxItems) break;
  }

  // One shared request budget covers all workers. Leave interrupted titles
  // untouched so a temporary limit cannot become a saved error per comic.
  let retryAt = 0;
  const pending = new Set(itemsToScan);
  const poll = <T>(source: string, load: () => Promise<T>) => updateQueue.run(source, () => {
    if (cancelled() || retryAt) throw new DOMException("Scan interrupted", "AbortError");
    return load();
  }, options.signal);

  // Helper for bounded concurrency pool
  async function poolWorker(items: LibraryItem[]) {
    for (const item of items) {
      if (cancelled() || retryAt) break;

      const settings = useSettingsStore.getState();
      const [group] = groupVerifiedCatalogEntries([item]);
      const explicitPref = resolveCanonicalGroupPreference(group, settings.perTitleSourcePreferences ?? {}).sourceId;
      const primary = item.primarySourceId && item.primaryMangaId
        ? { sourceId: item.primarySourceId, mangaId: item.primaryMangaId }
        : item;

      const healthState = useSourceHealthStore.getState().healthBySource || {};
      const isSourceHealthy = (srcId: string) => {
        const h = healthState[srcId]?.status;
        return h !== "offline" && h !== "degraded";
      };

      interface CandidateTarget {
        sourceId: string;
        mangaId: string;
        sourceName?: string;
        priority: number;
        isPrimary: boolean;
      }

      const candidates: CandidateTarget[] = group.sourceBindings.map(ref => {
        const isPrimary = ref.sourceId === primary.sourceId && ref.mangaId === primary.mangaId;
        const sourceName = ref.sourceId === item.sourceId ? item.sourceName : getSourceMetadata(ref.sourceId)?.name;
        return { ...ref, sourceName, isPrimary, priority: isPrimary ? 10 : 8 };
      });

      // Apply explicit user choice & health adjustments
      candidates.forEach((c) => {
        if (explicitPref && c.sourceId === explicitPref) {
          c.priority += 100;
        }
        if (!isSourceHealthy(c.sourceId)) {
          c.priority -= 50;
        }
      });

      // A confirmed link does not resolve conflicting editions on one
      // provider. Preserve the exact primary identity; skip ambiguous alternates.
      const workIdsBySource=new Map<string,Set<string>>();
      for(const c of candidates){
        const ids=workIdsBySource.get(c.sourceId)??new Set<string>();
        ids.add(c.mangaId);workIdsBySource.set(c.sourceId,ids);
      }
      const candidateMap = new Map<string, CandidateTarget>();
      for (const c of candidates) {
        if(!c.isPrimary&&(c.sourceId===primary.sourceId||workIdsBySource.get(c.sourceId)?.size!==1))continue;
        const existing = candidateMap.get(c.sourceId);
        if (!existing || c.priority > existing.priority) candidateMap.set(c.sourceId, c);
      }

      // Sort candidates by priority descending
      const sortedCandidates = Array.from(candidateMap.values()).sort(
        (a, b) => b.priority - a.priority
      );

      // Bounded fan-out: Poll at most top 2 candidates per item
      const targetsToPoll = sortedCandidates.slice(0, 2);

      type DiscoveredChapter = {
        chapter: Chapter;
        normalizedNumber: number;
        volume?: number;
        isPrimary: boolean;
        sourceId: string;
        mangaId: string;
        sourceName?: string;
      };

      const discoveredChapters: DiscoveredChapter[] = [];
      const baseline = getExistingUpdate(item);
      const shortKeys = new Set(baseline?.shortChapterKeys);
      const history = useHistoryStore.getState().items;
      const pollErrors: Array<{ sourceId: string; mangaId: string; error: string }> = [];

      for (const target of targetsToPoll) {
        if (cancelled() || retryAt) return;
        try {
          const chapters = await poll(target.sourceId, () => apiClient.getChapters(target.sourceId, target.mangaId, {
            signal: options.signal,
          }));
          if (chapters && chapters.length > 0) {
            for (const ch of chapters) {
              if (!ch || !ch.id || ch.isLocked === true || (ch.mangaId && ch.mangaId !== target.mangaId)) continue;
              const explicit = readChapterNumberEvidence(chapterNavigationLabel(ch));
              // Cross-source notifications require explicit comparable numbering.
              // Legacy source-local updates retain the older title parser.
              if (!target.isPrimary && (!explicit || ch.mangaId !== target.mangaId || ch.isLocked !== false)) continue;
              if (!explicit && (ch.chapterNumber !== undefined || ch.volume !== undefined)) continue;
              const parsedNum = explicit?.number ?? parseChapterNumber(ch.title);
              const normNum = parsedNum ?? (typeof ch.number === "number" ? ch.number : NaN);
              if (!Number.isFinite(normNum) || normNum < 0) continue;
              const key = chapterBindingKey({ ...target, chapterId: ch.id });
              const count = ch.pageCount || history[`${target.sourceId}::${target.mangaId}::${ch.id}`]?.totalPages;
              if (count && count > 2) shortKeys.delete(key);
              discoveredChapters.push({
                chapter: validateChapter(count ? { ...ch, pageCount: count } : ch, item, shortKeys.has(key)),
                normalizedNumber: normNum,
                volume: explicit?.volume,
                isPrimary: target.isPrimary,
                sourceId: target.sourceId,
                mangaId: target.mangaId,
                sourceName: target.sourceName,
              });
            }
          }
        } catch (err) {
          if (cancelled() || (err instanceof Error && err.name === "AbortError")) return;
          const retryTime = retryTimeForLimit(err);
          if (retryTime) {
            retryAt = Math.max(retryAt, retryTime);
            return;
          }
          const msg = err instanceof Error ? err.message : "Gagal memuat chapter";
          pollErrors.push({
            sourceId: target.sourceId,
            mangaId: target.mangaId,
            error: msg,
          });
        }
      }

      if (cancelled()) break;

      // Only inspect advancing releases, never fan out over an entire archive.
      // Fetch page references through the same queue without downloading images.
      if (baseline?.latestChapterId && settings.suppressNoticeUpdates !== false) {
        const volume = baseline.latestChapterVolume ?? readChapterNumberEvidence(baseline.latestChapterTitle)?.volume;
        const advancing = discoveredChapters.filter(c =>
          !c.chapter.isNotice && !c.chapter.pageCount && !isShortForm(c.chapter.title, item) &&
          (c.volume === undefined) === (volume === undefined) &&
          ((c.volume ?? 0) - (volume ?? 0) || c.normalizedNumber - (baseline.latestChapterNumber ?? 0)) > 0
        ).sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0) || b.normalizedNumber - a.normalizedNumber);
        for (const candidate of advancing.slice(0, 2)) {
          const { chapter, sourceId, mangaId } = candidate;
          try {
            const result = await poll(sourceId, () => apiClient.pagesQuery(sourceId, mangaId, chapter.id)
              .queryFn(options.signal ? { signal: options.signal } : undefined));
            if (result.chapterId !== chapter.id || !result.pages?.length) continue;
            candidate.chapter = validateChapter({ ...chapter, pageCount: result.pages.length }, item);
            if (candidate.chapter.isNotice) shortKeys.add(chapterBindingKey({ sourceId, mangaId, chapterId: chapter.id }));
          } catch (error) {
            if (cancelled() || (error instanceof Error && error.name === "AbortError")) return;
            const retry = retryTimeForLimit(error);
            if (retry) {
              retryAt = Math.max(retryAt, retry);
              return;
            }
            // An unavailable manifest supplies no evidence of a notice.
          }
        }
      }
      if (cancelled()) break;

      // The saved title and cover belong to the original reference even after relinking.
      let resolvedTitle = item.title;
      let resolvedCoverUrl = item.coverUrl;
      const isCorruptedTitle = !resolvedTitle || /^chapter\s*\d+/i.test(resolvedTitle.trim());
      const needsHealing = isCorruptedTitle || !resolvedCoverUrl;
      if (needsHealing && !retryAt) {
        try {
          const detail = await poll(item.sourceId, () => apiClient.getDetail(item.sourceId, item.mangaId, {
            signal: options.signal,
          }));
          const saved = useLibraryStore.getState().getLibraryItem(item.sourceId, item.mangaId);
          if (detail?.title && !cancelled() && saved && saved.isBookmarked !== false && saved.id === item.id) {
            resolvedTitle = detail.title;
            resolvedCoverUrl = detail.coverUrl || resolvedCoverUrl;
            useLibraryStore.getState().updateLibraryItem(item.sourceId, item.mangaId, {
              title: resolvedTitle,
              coverUrl: resolvedCoverUrl,
            });
          }
        } catch (error) {
          // The optional cover lookup must not discard a completed chapter check.
          retryAt = Math.max(retryAt, retryTimeForLimit(error) ?? 0);
        }
      }

      if (cancelled()) break;

      pending.delete(item);
      const current = useLibraryStore.getState().getLibraryItem(item.sourceId, item.mangaId);
      if (!current || current.isBookmarked === false || current.id !== item.id) continue;
      const savedUpdate = getExistingUpdate(item);
      const suppress = useSettingsStore.getState().suppressNoticeUpdates !== false;
      const shortChapterKeys = Array.from(shortKeys);
      const previousIsNotice = suppress && savedUpdate?.latestChapterId && (
        isNoticeChapter({ title: savedUpdate.latestChapterTitle ?? "" }) ||
        discoveredChapters.some(c => c.chapter.isNotice && c.chapter.id === savedUpdate.latestChapterId &&
          c.sourceId === (savedUpdate.detectedSourceId ?? item.sourceId) &&
          c.mangaId === (savedUpdate.detectedMangaId ?? item.mangaId))
      );
      const existingUpdate = previousIsNotice ? undefined : savedUpdate;
      const releases = suppress ? discoveredChapters.filter(c => !c.chapter.isNotice) : discoveredChapters;
      result.totalScanned++;
      // Preserve the cursor's numbering convention. A volume-local and a
      // global chapter number are not directly comparable. For a new cursor,
      // use the primary source's convention (or the only observed convention).
      // Backfill an old cursor only from the exact same source/chapter/number.
      // A different chapter with the same number cannot establish its volume.
      const previousObservation=existingUpdate?.latestChapterId ? releases.find(c=>
        c.sourceId===(existingUpdate.detectedSourceId??item.sourceId) &&
        (!existingUpdate.detectedMangaId || c.mangaId===existingUpdate.detectedMangaId) &&
        c.chapter.id===existingUpdate.latestChapterId &&
        c.normalizedNumber===existingUpdate.latestChapterNumber):undefined;
      const previousVolume = existingUpdate?.latestChapterVolume ??
        readChapterNumberEvidence(existingUpdate?.latestChapterTitle)?.volume ??
        previousObservation?.volume;
      const anchor = releases.find(c=>c.isPrimary) ?? releases[0];
      const volumeMode = existingUpdate?.latestChapterId ? previousVolume !== undefined : anchor?.volume !== undefined;
      const comparable = releases.filter(c=>(c.volume!==undefined)===volumeMode);
      if (comparable.length > 0) {
        // Compare explicitly numbered volumes before the chapter within them.
        const latest = comparable.reduce((prev, curr) => {
          const order=(curr.volume??0)-(prev.volume??0)||curr.normalizedNumber-prev.normalizedNumber;
          if (order>0) return curr;
          if (order===0) {
            if (explicitPref && curr.sourceId === explicitPref && prev.sourceId !== explicitPref) return curr;
            if (explicitPref && prev.sourceId === explicitPref) return prev;
            if (curr.isPrimary && !prev.isPrimary) return curr;
          }
          return prev;
        }, comparable[0]);

        const isFirstScan = !existingUpdate?.latestChapterId;
        const cursorOrder=(latest.volume??0)-(previousVolume??0) ||
          latest.normalizedNumber-(existingUpdate?.latestChapterNumber??0);
        const isNewChapter = !isFirstScan && cursorOrder>0;
        // A new provider/scanlation ID for the same observed chapter is
        // not another chapter release. Do not regress a previous cursor
        // when a preferred source temporarily has fewer chapters.
        const keepPrevious = Boolean(existingUpdate?.latestChapterId &&
          cursorOrder<=0);

        const checkTimeIso = new Date().toISOString();
        const resolvedSeenAt = isNewChapter ? undefined : isFirstScan ? checkTimeIso : existingUpdate?.seenAt;
        const resolvedDetectedAt = isNewChapter
          ? checkTimeIso
          : (existingUpdate?.detectedAt || checkTimeIso);
        const observed = comparable.map<ChapterPosition>(c => [c.volume ?? null, c.normalizedNumber]);
        // A stale mirror must not silently clear a newer unread release.
        const missing = keepPrevious && cursorOrder < 0 ? existingUpdate?.unreadChapters ?? [] : [];
        const backlog = chapterBacklog(
          [...observed, ...missing],
          group.sourceBindings, Object.values(useHistoryStore.getState().items), savedUpdate, item, suppress,
        );
        if (isNewChapter && backlog.unreadChapters.length) result.updatesDetected++;

        useUpdateStore.getState().upsertUpdate({
          ...backlog,
          shortChapterKeys,
          savedTitleId: item.id,
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          mangaTitle: resolvedTitle,
          coverUrl: resolvedCoverUrl,
          sourceName: item.sourceName,
          lastKnownChapterId: item.lastReadChapterId,
          lastKnownChapterTitle: item.lastReadChapterTitle,
          latestChapterId: keepPrevious ? existingUpdate?.latestChapterId : latest.chapter.id,
          latestChapterNumber: keepPrevious ? existingUpdate?.latestChapterNumber : latest.normalizedNumber,
          latestChapterVolume: keepPrevious ? previousVolume : latest.volume,
          latestChapterTitle: keepPrevious ? existingUpdate?.latestChapterTitle : latest.chapter.title,
          detectedSourceId: keepPrevious ? existingUpdate?.detectedSourceId : latest.sourceId,
          detectedMangaId: keepPrevious ? existingUpdate?.detectedMangaId : latest.mangaId,
          detectedSourceName: keepPrevious ? existingUpdate?.detectedSourceName : (latest.sourceName || latest.sourceId),
          isAlternateSource: keepPrevious ? existingUpdate?.isAlternateSource : !latest.isPrimary,
          lastCheckedAt: checkTimeIso,
          detectedAt: resolvedDetectedAt,
          seenAt: backlog.unreadChapters.length ? resolvedSeenAt : resolvedSeenAt ?? checkTimeIso,
        });
      } else if (pollErrors.length > 0 && pollErrors.length === targetsToPoll.length) {
        // All candidate polls errored -> record isolated error
        const primaryError =
          pollErrors.find((e) => e.sourceId === primary.sourceId && e.mangaId === primary.mangaId)?.error || pollErrors[0].error;
        result.errors.push({
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          error: primaryError,
        });

        useUpdateStore.getState().upsertUpdate({
          savedTitleId: item.id,
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          mangaTitle: item.title,
          coverUrl: item.coverUrl,
          sourceName: item.sourceName,
          lastCheckedAt: new Date().toISOString(),
          error: primaryError,
        });
      } else {
        // A scan containing only notices must not erase a legitimate previous cursor.
        useUpdateStore.getState().upsertUpdate({
          shortChapterKeys,
          ...(previousIsNotice && {
            latestChapterId: undefined, latestChapterNumber: undefined, latestChapterVolume: undefined,
            latestChapterTitle: undefined, detectedSourceId: undefined, detectedSourceName: undefined,
            detectedMangaId: undefined, isAlternateSource: undefined, unreadChapters: [], seenAt: new Date().toISOString(),
          }),
          savedTitleId: item.id,
          sourceId: item.sourceId,
          mangaId: item.mangaId,
          mangaTitle: resolvedTitle,
          coverUrl: resolvedCoverUrl,
          sourceName: item.sourceName,
          lastCheckedAt: new Date().toISOString(),
        });
      }
    }
  }

  // Divide work into CONCURRENCY_LIMIT chunks
  const chunks: LibraryItem[][] = Array.from({ length: CONCURRENCY_LIMIT }, () => []);
  itemsToScan.forEach((item, index) => {
    chunks[index % CONCURRENCY_LIMIT].push(item);
  });

  await Promise.all(chunks.map((chunk) => poolWorker(chunk)));

  if (retryAt && pending.size && !cancelled()) {
    result.deferred = {
      keys: Array.from(pending, (item) => getUpdateKey(item.sourceId, item.mangaId)),
      retryAt,
      ownerRevision: revision,
    };
  }
  return result;
}
