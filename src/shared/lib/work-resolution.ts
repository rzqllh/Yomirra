import type { NsfwClassificationStatus } from "@/shared/hooks/use-nsfw-source-ids";
import {
  classifyContent,
  isPreferenceContentVisible,
  isNonExplicitSuggestive,
  isSourceContentVisible,
} from "@/shared/sources/content-policy";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import {
  getSourceDisplayName,
  getSourceMetadata,
} from "@/shared/sources/source-registry";
import type { MangaItem, SourceMetadata } from "@/shared/sources/source-types";
import type { HistoryItem } from "@/shared/store/history-store";
import type { LibraryItem } from "@/shared/store/library-store";
import type { SourceHealth } from "@/shared/store/source-health-store";
import type { MangaKey, ReadingStatus } from "@/shared/types/collection";
import type { MangaUpdateItem } from "@/shared/types/update";
import { isOnHold } from "./library/reading-queue";
import {
  canonicalGroupPreferenceAliases,
  canonicalSourceKey,
  groupVerifiedCatalogEntries,
  indexVerifiedGroups,
  resolveCanonicalGroupPreference,
  type CanonicalEvidenceEntry,
  type CanonicalSourceIdentity,
  type GroupVerifiedCatalogOptions,
  type LibraryIdentityOverlayView,
  type VerifiedCatalogGroup,
} from "./canonical-identity";
import {
  resolveCanonicalResume,
  type CanonicalResumeDecision,
  type CanonicalResumePosition,
} from "./canonical-resume";
import type { SourceBinding } from "./canonical-search";
import { getObservedCatalogHref } from "./observed-catalog";
import { getReviewedWorkHref } from "./reviewed-catalog";
import {
  getCanonicalSavedDetailHref,
  getCatalogWorkHref,
  getMangaDetailHref,
  getReaderHref,
} from "./routes";

export type ObservedSourceHealth = Pick<
  SourceHealth,
  "status" | "lastSuccessAt" | "lastErrorAt"
>;

export interface WorkContentRef {
  sourceId: string;
  mangaId: string;
  isNsfw?: boolean;
  contentRating?: MangaItem["contentRating"];
  genres?: string[];
}

export interface WorkContentVisibilityOptions {
  sourceId: string;
  mangaId?: string;
  item?: Pick<MangaItem, "contentRating" | "isNsfw" | "genres">;
  hideNsfw: boolean;
  showNonExplicit?: boolean;
  nsfwStatus?: NsfwClassificationStatus;
  nsfwSourceIds?: ReadonlySet<string>;
  explicitNsfwRefs?: ReadonlySet<string>;
  extraSourceIds?: ReadonlyArray<string | undefined>;
}

/**
 * Resolve source metadata, matching sourceRegistry-first precedence over dynamic registry entries.
 */
export function resolveSourceMetadata(sourceId: string): SourceMetadata | undefined {
  if (!sourceId) return undefined;
  return getSourceMetadata(sourceId) ?? dynamicSourceRegistry.get(sourceId);
}

/**
 * Rule 1a: Collect exact canonical source keys explicitly marked as NSFW across library/history records.
 */
export function collectExplicitNsfwRefs(
  records: Iterable<WorkContentRef>,
  showNonExplicit = false,
): Set<string> {
  const refs = new Set<string>();
  for (const record of records) {
    if ((record.isNsfw === true || classifyContent(record) === "NSFW") &&
        !(showNonExplicit && isNonExplicitSuggestive(record))) {
      refs.add(canonicalSourceKey(record.sourceId, record.mangaId));
    }
  }
  return refs;
}

/**
 * Rule 1b: Fail-closed NSFW visibility gate for a work, its provider, and any explicit refs.
 */
export function isWorkContentVisible({
  sourceId,
  mangaId,
  item,
  hideNsfw,
  showNonExplicit = false,
  nsfwStatus,
  nsfwSourceIds,
  explicitNsfwRefs,
  extraSourceIds,
}: WorkContentVisibilityOptions): boolean {
  if (!hideNsfw) return true;
  if (nsfwStatus !== undefined && nsfwStatus !== "KNOWN") return false;
  if (item && !isPreferenceContentVisible(item, { hideNsfw, showNonExplicit })) return false;

  const sourceIdsToCheck = [sourceId, ...(extraSourceIds ?? [])].filter(
    (id): id is string => Boolean(id)
  );
  for (const id of sourceIdsToCheck) {
    if (nsfwSourceIds?.has(id)) return false;
    const source = resolveSourceMetadata(id);
    if (source && !isSourceContentVisible(source, true)) return false;
  }

  if (
    mangaId &&
    explicitNsfwRefs?.has(canonicalSourceKey(sourceId, mangaId))
  ) {
    return false;
  }

  return true;
}

/**
 * Rule 2a: Check whether a canonical source binding is enabled, installed, healthy enough to open, and detail-capable.
 */
export function isCanonicalBindingAvailable(
  binding: Pick<SourceBinding, "sourceId" | "mangaId">,
  disabledSources: readonly string[] = []
): boolean {
  const source = resolveSourceMetadata(binding.sourceId);
  if (
    !binding.sourceId?.trim() ||
    !binding.mangaId?.trim() ||
    !source ||
    disabledSources.includes(binding.sourceId)
  ) {
    return false;
  }
  return (
    isDiscoverySourceSystemEligible(source) &&
    source.capabilities?.detail === true
  );
}

export interface CanonicalBindingVisibilityContext {
  nsfwStatus?: NsfwClassificationStatus;
  nsfwSourceIds?: ReadonlySet<string>;
  explicitNsfwRefs?: ReadonlySet<string>;
}

/**
 * Rule 2b: Count eligible distinct providers, rejecting conflicting editions on the same provider.
 */
export function eligibleCanonicalBindings<T extends SourceBinding>(
  bindings: readonly T[],
  disabledSources: readonly string[] = [],
  hideNsfw = true,
  visibilityContext?: CanonicalBindingVisibilityContext
): T[] {
  const byProvider = new Map<string, T>();
  const conflicts = new Set<string>();

  for (const binding of bindings) {
    if (!isCanonicalBindingAvailable(binding, disabledSources)) continue;
    if (
      !isWorkContentVisible({
        sourceId: binding.sourceId,
        mangaId: binding.mangaId,
        item: binding,
        hideNsfw,
        nsfwStatus: visibilityContext?.nsfwStatus,
        nsfwSourceIds: visibilityContext?.nsfwSourceIds,
        explicitNsfwRefs: visibilityContext?.explicitNsfwRefs,
      })
    ) {
      continue;
    }

    const previous = byProvider.get(binding.sourceId);
    if (previous && previous.mangaId !== binding.mangaId) {
      conflicts.add(binding.sourceId);
    } else if (!previous) {
      byProvider.set(binding.sourceId, binding);
    }
  }

  return [...byProvider.values()].filter(
    (binding) => !conflicts.has(binding.sourceId)
  );
}

const HEALTH_EVIDENCE_TTL_MS = 5 * 60 * 1000;

export function getObservedHealthRank(
  health: ObservedSourceHealth | undefined,
  now: number
): number {
  const checkedAt = Math.max(
    health?.lastSuccessAt ?? 0,
    health?.lastErrorAt ?? 0
  );
  if (
    !Number.isFinite(checkedAt) ||
    checkedAt <= 0 ||
    checkedAt > now ||
    now - checkedAt > HEALTH_EVIDENCE_TTL_MS
  ) {
    return 3;
  }
  switch (health?.status) {
    case "online":
      return 0;
    case "slow":
      return 1;
    case "degraded":
      return 2;
    case "offline":
      return 4;
    default:
      return 3;
  }
}

export function getObservedHealthLabel(
  health: ObservedSourceHealth | undefined,
  now: number
): string {
  const rank = getObservedHealthRank(health, now);
  if (rank === 0) return "Respons terakhir berhasil";
  if (rank === 1) return "Respons lambat";
  if (rank === 2) return "Sebagian permintaan gagal";
  if (rank === 4) return "Sedang bermasalah";
  return "Belum diperiksa";
}

/**
 * Pin a last-used source first only when it has recent successful-request evidence.
 */
export function prioritizeCanonicalBindings<T extends SourceBinding>(
  bindings: readonly T[],
  lastUsedSourceId: string | null,
  healthBySource: Readonly<Record<string, ObservedSourceHealth>>,
  now = Date.now()
): T[] {
  return [...bindings].sort((a, b) => {
    const aRank = getObservedHealthRank(healthBySource[a.sourceId], now);
    const bRank = getObservedHealthRank(healthBySource[b.sourceId], now);
    const aPinned = a.sourceId === lastUsedSourceId && aRank === 0;
    const bPinned = b.sourceId === lastUsedSourceId && bRank === 0;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    return aRank - bRank;
  });
}

export interface SavedWorkCatalogEntry extends CanonicalEvidenceEntry {
  title: string;
  author?: string;
  coverUrl?: string;
  isNsfw?: boolean;
  readAt?: number;
}

export function indexKomikuIIHistoryAliases(refs: Iterable<CanonicalSourceIdentity>) {
  const aliases = new Map<string, string | null>();
  for (const { sourceId, mangaId } of refs) {
    if (sourceId !== "komiku-ii") continue;
    const compound = /^([1-9]\d*)::([a-z0-9][a-z0-9_-]*)$/i.exec(mangaId);
    if (!compound) continue;
    for (const alias of compound.slice(1)) {
      aliases.set(alias, aliases.has(alias) && aliases.get(alias) !== mangaId ? null : mangaId);
    }
  }
  return aliases;
}

export function historyDisplayKey(
  ref: CanonicalSourceIdentity,
  aliases: ReadonlyMap<string, string | null>,
  groupKeyByRef: ReadonlyMap<string, string>,
) {
  const anchorId = (ref.sourceId === "komiku-ii" ? aliases.get(ref.mangaId) : null) ?? ref.mangaId;
  const anchorRef = canonicalSourceKey(ref.sourceId, anchorId);
  return groupKeyByRef.get(canonicalSourceKey(ref.sourceId, ref.mangaId)) ?? groupKeyByRef.get(anchorRef) ?? anchorRef;
}

/**
 * Rule 3a: Deduplicate history items by canonical source key, keeping the newest read timestamp.
 */
export function buildHistoryCatalogEntries(
  historyItems: Readonly<Record<string, HistoryItem>>
): SavedWorkCatalogEntry[] {
  const latestHistory = new Map<string, SavedWorkCatalogEntry & { readAt: number }>();

  for (const item of Object.values(historyItems)) {
    const key = canonicalSourceKey(item.sourceId, item.mangaId);
    const previous = latestHistory.get(key);
    const readAt =
      typeof item.readAt === "number"
        ? item.readAt
        : new Date(String(item.readAt)).getTime() || 0;

    if (!previous || readAt > previous.readAt) {
      latestHistory.set(key, {
        sourceId: item.sourceId,
        mangaId: item.mangaId,
        title: item.mangaTitle,
        coverUrl: item.coverUrl,
        isNsfw: item.isNsfw,
        readAt,
      });
    }
  }

  return Array.from(latestHistory.values());
}

/**
 * Rule 3b: Build verified canonical work groups and lookup indices from library + optional history items.
 */
export function buildVerifiedSavedWorkGroups<T extends CanonicalEvidenceEntry>(
  entries: readonly T[],
  options?: GroupVerifiedCatalogOptions<T>,
): {
  groups: VerifiedCatalogGroup<T>[];
  groupByKey: Map<string, VerifiedCatalogGroup<T>>;
  groupKeyByRef: ReadonlyMap<string, string>;
} {
  const groups = groupVerifiedCatalogEntries(entries, options);
  const groupKeyByRef = indexVerifiedGroups(groups);
  const groupByKey = new Map(
    groups.map((group) => [group.displayKey, group])
  );
  return { groups, groupByKey, groupKeyByRef };
}

/**
 * Rule 3c: Locate a verified saved-work group by savedTitleId, exact ref key, or stored member reference.
 */
export function findSavedWorkGroup<T extends CanonicalEvidenceEntry>(
  groups: readonly VerifiedCatalogGroup<T>[],
  savedTitleId: string,
  storedItem?: T
): VerifiedCatalogGroup<T> | undefined {
  const exactGroup = groups.find((candidate) =>
    candidate.members.some(
      (member) =>
        member.id === savedTitleId ||
        `${member.sourceId}::${member.mangaId}` === savedTitleId
    )
  );
  if (exactGroup) return exactGroup;

  return groups.find(
    (candidate) =>
      (storedItem !== undefined &&
        candidate.members.some((member) => member === storedItem)) ||
      candidate.sourceBindings.some(
        (ref) => `${ref.sourceId}::${ref.mangaId}` === savedTitleId
      )
  );
}

export interface VerifiedWorkResumePosition extends CanonicalResumePosition {
  chapterTitle?: string;
}

export type VerifiedWorkResumeDecision =
  | CanonicalResumeDecision
  | { action: "pick-source"; reason: "preference-conflict" };

export interface ResolveVerifiedWorkResumeOptions<T extends CanonicalEvidenceEntry> {
  group: VerifiedCatalogGroup<T>;
  perTitlePrefs: Readonly<Record<string, string>>;
  historyItems: Readonly<Record<string, HistoryItem>>;
  disabledSources: readonly string[];
  hideNsfw: boolean;
  nsfwStatus?: NsfwClassificationStatus;
  nsfwSourceIds?: ReadonlySet<string>;
  explicitNsfwRefs?: ReadonlySet<string>;
  deviceOffline?: boolean;
  cachedSourceRefs?: ReadonlyArray<CanonicalSourceIdentity & { chapterId?: string }>;
  selectedMember?: CanonicalSourceIdentity;
  requireKnownSource?: boolean;
  historyAliasBinding?: (item: HistoryItem) => CanonicalSourceIdentity | undefined;
}

export interface VerifiedWorkResumeResult {
  safeBindings: CanonicalSourceIdentity[];
  availableBindings: CanonicalSourceIdentity[];
  preferenceKey: string;
  preferredSourceId?: string;
  preferenceConflict: boolean;
  lastRead: VerifiedWorkResumePosition[];
  decision: VerifiedWorkResumeDecision;
  canResume: boolean;
}

/**
 * Rule 3d: Resolve safe bindings, per-title source preferences, conflicts, and resume routing for a verified work group.
 */
export function resolveVerifiedWorkResume<T extends CanonicalEvidenceEntry>({
  group,
  perTitlePrefs,
  historyItems,
  disabledSources,
  hideNsfw,
  nsfwStatus,
  nsfwSourceIds,
  explicitNsfwRefs,
  deviceOffline = false,
  cachedSourceRefs = [],
  selectedMember,
  requireKnownSource = true,
  historyAliasBinding,
}: ResolveVerifiedWorkResumeOptions<T>): VerifiedWorkResumeResult {
  const safeBindings = group.sourceBindings.filter((ref) =>
    isWorkContentVisible({
      sourceId: ref.sourceId,
      mangaId: ref.mangaId,
      hideNsfw,
      nsfwStatus,
      nsfwSourceIds,
      explicitNsfwRefs,
    })
  );

  const availableBindings = safeBindings.filter((ref) => {
    if (disabledSources.includes(ref.sourceId)) return false;
    const source = resolveSourceMetadata(ref.sourceId);
    if (!source) return !requireKnownSource;
    return (
      isDiscoverySourceSystemEligible(source) &&
      source.status !== "unavailable"
    );
  });

  const unavailableSourceIds = safeBindings
    .filter(
      (ref) =>
        !availableBindings.some(
          (ok) => ok.sourceId === ref.sourceId && ok.mangaId === ref.mangaId
        )
    )
    .map((ref) => ref.sourceId);

  const preference = resolveCanonicalGroupPreference(group, perTitlePrefs);
  if (group.preferredPrimary) {
    preference.sourceId = group.preferredPrimary.sourceId;
    preference.conflict = false;
  }
  const referenceSet = new Set(
    safeBindings.map((ref) => canonicalSourceKey(ref.sourceId, ref.mangaId))
  );

  const positions = Object.values(historyItems).flatMap((item) => {
    const exact = referenceSet.has(canonicalSourceKey(item.sourceId, item.mangaId));
    const alias = exact ? undefined : historyAliasBinding?.(item);
    if (!exact && (!alias || !referenceSet.has(canonicalSourceKey(alias.sourceId, alias.mangaId)))) return [];
    const cursor: VerifiedWorkResumePosition = {
      sourceId: item.sourceId,
      mangaId: item.mangaId,
      chapterId: item.chapterId,
      chapterTitle: item.chapterTitle,
      readAt:
        typeof item.readAt === "number"
          ? item.readAt
          : new Date(String(item.readAt)).getTime() || 0,
    };
    return [{ cursor, position: alias ? { ...cursor, ...alias } : cursor }];
  });

  const decision: VerifiedWorkResumeDecision = preference.conflict && !positions.some(({ position }) => position.chapterId)
    ? { action: "pick-source", reason: "preference-conflict" }
    : resolveCanonicalResume({
        bindings: safeBindings,
        preferredSourceId: preference.sourceId,
        lastRead: positions.map(({ position }) => position),
        disabledSourceIds: disabledSources,
        unavailableSourceIds,
        deviceOffline,
        cachedSourceRefs,
      });

  const selectedAvailable = selectedMember
    ? availableBindings.some(
        (ref) =>
          ref.sourceId === selectedMember.sourceId &&
          ref.mangaId === selectedMember.mangaId
      )
    : false;

  const canResume =
    decision.action === "resume" &&
    (deviceOffline
      ? cachedSourceRefs.some(
          (item) =>
            item.sourceId === decision.source.sourceId &&
            item.mangaId === decision.source.mangaId &&
            item.chapterId === decision.chapterId
        )
      : decision.reason === "last-read" || preference.sourceId === decision.source.sourceId ||
        (selectedAvailable &&
          decision.source.sourceId === selectedMember?.sourceId &&
          decision.source.mangaId === selectedMember?.mangaId) ||
        (!selectedMember && availableBindings.some(
          (ref) =>
            ref.sourceId === decision.source.sourceId &&
            ref.mangaId === decision.source.mangaId
        )));

  const chosen = decision.action === "resume" && historyAliasBinding
    ? positions.filter(({ position }) => position.sourceId === decision.source.sourceId && position.mangaId === decision.source.mangaId && position.chapterId === decision.chapterId)
        .sort((a, b) => b.position.readAt - a.position.readAt)[0]
    : undefined;

  return {
    safeBindings,
    availableBindings,
    preferenceKey: preference.key,
    preferredSourceId: preference.sourceId,
    preferenceConflict: preference.conflict,
    lastRead: positions.map(({ cursor }) => cursor),
    decision: decision.action === "resume" && chosen && chosen.position !== chosen.cursor
      ? { ...decision, source: { sourceId: chosen.cursor.sourceId, mangaId: chosen.cursor.mangaId } }
      : decision,
    canResume,
  };
}

export function resolveCanonicalResumeHref(
  decision: VerifiedWorkResumeDecision,
  canonicalDetailHref: string,
  returnTo?: string
): string {
  if (decision.action !== "resume") return canonicalDetailHref;
  return decision.chapterId
    ? getReaderHref(
        decision.source.sourceId,
        decision.source.mangaId,
        decision.chapterId,
        returnTo
      )
    : getMangaDetailHref(
        decision.source.sourceId,
        decision.source.mangaId,
        returnTo
      );
}

export interface ResolveMangaCardWorkOptions {
  sourceId: string;
  manga: MangaItem & { sourceBindings?: SourceBinding[] };
  sourceBindings?: SourceBinding[];
  canonicalDetailHref?: string;
  savedLibraryCard?: boolean;
  savedChapterUpdates?: MangaUpdateItem[];
  disabledSources: readonly string[];
  explicitSearchSourceIds?: readonly string[];
  hideNsfw: boolean;
  showNonExplicit?: boolean;
  fullPath: string;
  showSourceBadge?: boolean;
}

export interface ResolvedMangaCardWork {
  sourceDisplayName: string;
  availableBindings: SourceBinding[];
  isMultiSource: boolean;
  noEligibleSource: boolean;
  cardSourceId: string;
  cardMangaId: string;
  cardManga: MangaItem;
  shownRefIsPrimary: boolean;
  gridLatestChapter: string | undefined;
  sourceName: string | null;
  workHref: string | undefined;
  cardDetailHref: string;
  allowCatalogNavigation: boolean;
  opensSourcePicker: boolean;
  isContentAllowed: boolean;
}

/**
 * Rule 4: Resolve a card's active source target, alternate picker state, saved chapter update, and NSFW mount eligibility.
 */
export function resolveMangaCardWork({
  sourceId,
  manga,
  sourceBindings,
  canonicalDetailHref,
  savedLibraryCard = false,
  savedChapterUpdates,
  disabledSources,
  explicitSearchSourceIds,
  hideNsfw,
  showNonExplicit = false,
  fullPath,
  showSourceBadge = false,
}: ResolveMangaCardWorkOptions): ResolvedMangaCardWork {
  const sourceObj = resolveSourceMetadata(sourceId);
  const sourceDisplayName = sourceObj?.name || sourceId;
  const isUnavailable =
    Boolean(sourceObj?.maintenance) ||
    sourceObj?.status === "in-dev" ||
    sourceObj?.status === "in-fix";

  const effectiveBindings = (sourceBindings ||
    manga.sourceBindings ||
    []) as SourceBinding[];
  const searchBindings = explicitSearchSourceIds
    ? effectiveBindings.filter((binding) => explicitSearchSourceIds.includes(binding.sourceId))
    : effectiveBindings;
  const availableBindings = eligibleCanonicalBindings(
    searchBindings,
    explicitSearchSourceIds ? [] : disabledSources,
    hideNsfw
  );
  const isMultiSource = availableBindings.length > 1;
  const noEligibleSource =
    (effectiveBindings.length > 0 && availableBindings.length === 0) ||
    (effectiveBindings.length === 0 &&
      (explicitSearchSourceIds
        ? !explicitSearchSourceIds.includes(sourceId) ||
          !isCanonicalBindingAvailable({ sourceId, mangaId: manga.id })
        : isUnavailable ||
        disabledSources.includes(sourceId) ||
        sourceObj?.isEnabled === false ||
        sourceObj?.isInstalled === false));

  const onlyBinding =
    availableBindings.length === 1 ? availableBindings[0] : null;
  const cardSourceId = onlyBinding?.sourceId ?? sourceId;
  const cardMangaId = onlyBinding?.mangaId ?? manga.id;
  const cardManga = onlyBinding ? { ...manga, id: cardMangaId } : manga;
  const shownRefIsPrimary =
    cardSourceId === sourceId && cardMangaId === manga.id;

  const shownChapter = savedChapterUpdates?.find((update) =>
    update.detectedMangaId
      ? update.detectedSourceId === cardSourceId &&
        update.detectedMangaId === cardMangaId
      : shownRefIsPrimary &&
        !update.isAlternateSource &&
        (!update.detectedSourceId || update.detectedSourceId === sourceId)
  );
  const savedLatestChapter =
    shownChapter?.latestChapterTitle?.trim() ||
    (Number.isFinite(shownChapter?.latestChapterNumber)
      ? `Ch. ${shownChapter?.latestChapterNumber}`
      : undefined);
  const primaryEligible = !effectiveBindings.length || availableBindings.some((binding) => binding.sourceId === sourceId && binding.mangaId === manga.id);
  const listingChapter = shownRefIsPrimary ? (primaryEligible ? manga.latestChapter : undefined) : onlyBinding?.latestChapter;
  const gridLatestChapter = savedLibraryCard ? savedLatestChapter || listingChapter : listingChapter;

  const cardSource = resolveSourceMetadata(cardSourceId);
  const sourceName = showSourceBadge
    ? cardSource?.name || getSourceDisplayName(cardSourceId)
    : null;

  const workHref = explicitSearchSourceIds && noEligibleSource ? undefined : (
    getCatalogWorkHref(manga.catalogWorkId) ??
    canonicalDetailHref ??
    getReviewedWorkHref(sourceId, manga.id) ??
    getObservedCatalogHref(availableBindings, fullPath));
  const cardDetailHref =
    workHref ?? getMangaDetailHref(cardSourceId, cardMangaId, fullPath);
  const allowCatalogNavigation = Boolean(workHref);
  const opensSourcePicker = isMultiSource && !allowCatalogNavigation;

  const isContentAllowed = isWorkContentVisible({
    sourceId,
    mangaId: manga.id,
    item: manga,
    hideNsfw,
    showNonExplicit,
    extraSourceIds: [cardSourceId],
  });

  return {
    sourceDisplayName,
    availableBindings,
    isMultiSource,
    noEligibleSource,
    cardSourceId,
    cardMangaId,
    cardManga,
    shownRefIsPrimary,
    gridLatestChapter,
    sourceName,
    workHref,
    cardDetailHref,
    allowCatalogNavigation,
    opensSourcePicker,
    isContentAllowed,
  };
}

export interface CoverEligibilityOptions extends WorkContentVisibilityOptions {
  coverUrl?: string;
  title?: string;
  requireCoverAndTitle?: boolean;
}

/**
 * Rule 5a: Determine whether a work's cover/metadata may be surfaced in discovery, spotlight, hero, or cards.
 */
export function isCoverEligibleWork({
  coverUrl,
  title,
  requireCoverAndTitle = false,
  ...visibility
}: CoverEligibilityOptions): boolean {
  if (requireCoverAndTitle && (!coverUrl?.trim() || !title?.trim())) {
    return false;
  }
  return isWorkContentVisible(visibility);
}

/**
 * Rule 5b: Filter discovery feed items by disabled source preferences and NSFW content visibility.
 */
export function filterVisibleDiscoveryItems<
  T extends Pick<MangaItem, "id" | "title" | "coverUrl" | "contentRating" | "isNsfw"> & {
    sourceId: string;
  },
>(
  items: readonly T[],
  options: {
    disabledSourceIds: readonly string[];
    hideNsfw: boolean;
    showNonExplicit?: boolean;
    nsfwSourceIds?: ReadonlySet<string>;
    requireCoverAndTitle?: boolean;
  }
): T[] {
  const {
    disabledSourceIds,
    hideNsfw,
    showNonExplicit = false,
    nsfwSourceIds,
    requireCoverAndTitle = false,
  } = options;

  return items.filter((manga) => {
    if (disabledSourceIds.includes(manga.sourceId)) return false;
    return isCoverEligibleWork({
      sourceId: manga.sourceId,
      mangaId: manga.id,
      item: manga,
      coverUrl: manga.coverUrl,
      title: manga.title,
      requireCoverAndTitle,
      hideNsfw,
      showNonExplicit,
      nsfwSourceIds,
    });
  });
}

export type ContinueReadingWorkCard = HistoryItem & {
  canonicalDetailHref?: string;
  resumeHref?: string;
  readingSources?: { sourceId: string; mangaId: string; title: string }[];
};

export interface ResolveContinueReadingWorksOptions {
  rawHistoryItems: readonly HistoryItem[];
  historyItemsMap: Readonly<Record<string, HistoryItem>>;
  savedLibraryMap: Readonly<Record<string, LibraryItem>>;
  perTitlePrefs: Readonly<Record<string, string>>;
  readingStatusByManga: Readonly<Record<MangaKey, ReadingStatus>>;
  disabledSourceIds: readonly string[];
  hideNsfw: boolean;
  showNonExplicit?: boolean;
  nsfwStatus: NsfwClassificationStatus;
  nsfwSourceIds: ReadonlySet<string>;
  limit?: number;
  identityOverlay?: LibraryIdentityOverlayView;
  deviceOffline?: boolean;
  cachedSourceRefs?: ReadonlyArray<CanonicalSourceIdentity & { chapterId?: string }>;
}

/**
 * Rule 5c: Project continue-reading cards from history with verified canonical grouping, NSFW gating, and resume routing.
 */
export function resolveContinueReadingWorks({
  rawHistoryItems,
  historyItemsMap,
  savedLibraryMap,
  perTitlePrefs,
  readingStatusByManga,
  disabledSourceIds,
  hideNsfw,
  nsfwStatus,
  nsfwSourceIds,
  showNonExplicit = false,
  limit = 10,
  identityOverlay,
  deviceOffline = false,
  cachedSourceRefs = [],
}: ResolveContinueReadingWorksOptions): ContinueReadingWorkCard[] {
  const explicitNsfwRefs = collectExplicitNsfwRefs([
    ...Object.values(savedLibraryMap),
    ...Object.values(historyItemsMap),
  ], showNonExplicit);

  const isEligible = (item: HistoryItem) => {
    const mangaKey = `${item.sourceId}::${item.mangaId}` as MangaKey;
    if (readingStatusByManga[mangaKey] === "completed") return false;
    return isWorkContentVisible({
      sourceId: item.sourceId,
      mangaId: item.mangaId,
      item,
      hideNsfw,
      showNonExplicit,
      nsfwStatus,
      nsfwSourceIds,
      explicitNsfwRefs,
    });
  };

  const { groups, groupByKey, groupKeyByRef } = buildVerifiedSavedWorkGroups(
    Object.values(savedLibraryMap).filter((item) => item.isBookmarked !== false),
    {
      historyEntries: rawHistoryItems.map((item) => ({
        sourceId: item.sourceId,
        mangaId: item.mangaId,
        ...(item.savedTitleId ? { savedTitleAliases: [item.savedTitleId] } : {}),
      })) as unknown as LibraryItem[],
      overlay: identityOverlay,
    }
  );
  const aliases = indexKomikuIIHistoryAliases([
    ...Object.values(historyItemsMap), ...rawHistoryItems, ...groups.flatMap(group => group.sourceBindings),
  ]);
  const eligibleAlias = (item: HistoryItem) => {
    if (item.sourceId !== "komiku-ii" || groupKeyByRef.has(canonicalSourceKey(item.sourceId, item.mangaId))) return;
    const mangaId = aliases.get(item.mangaId);
    if (mangaId) return { sourceId: item.sourceId, mangaId };
  };
  const cursorBySource = new Map<string, HistoryItem>();
  for (const entry of rawHistoryItems) {
    const key = canonicalSourceKey(entry.sourceId, entry.mangaId);
    if (!cursorBySource.has(key)) {
      cursorBySource.set(key, entry);
    }
  }
  for (const entry of Object.values(historyItemsMap)) {
    if (!entry.chapterId) continue;
    const key = canonicalSourceKey(entry.sourceId, entry.mangaId);
    const existing = cursorBySource.get(key);
    const entryReadAt = typeof entry.readAt === "number" ? entry.readAt : new Date(String(entry.readAt)).getTime() || 0;
    const existingReadAt = existing ? (typeof existing.readAt === "number" ? existing.readAt : new Date(String(existing.readAt)).getTime() || 0) : -1;
    if (!existing || entryReadAt > existingReadAt || (entryReadAt === existingReadAt && entry.chapterId < existing.chapterId)) {
      cursorBySource.set(key, {
        ...entry,
        mangaTitle: entry.mangaTitle || existing?.mangaTitle || "",
        coverUrl: entry.coverUrl || existing?.coverUrl,
      });
    }
  }
  const resolvedHistoryMap: Record<string, HistoryItem> = Object.fromEntries(
    Array.from(cursorBySource.values()).map((entry) => [
      `${entry.sourceId}::${entry.mangaId}::${entry.chapterId}`,
      entry,
    ])
  );

  const seen = new Set<string>();
  const cards: ContinueReadingWorkCard[] = [];

  for (const raw of rawHistoryItems) {
    const item = cursorBySource.get(canonicalSourceKey(raw.sourceId, raw.mangaId)) ?? raw;
    if (cards.length >= limit) break;
    const alias = eligibleAlias(item);
    if (!isEligible(item) || (alias && !isEligible({ ...item, ...alias }))) continue;
    const catalogKey = historyDisplayKey(item, aliases, groupKeyByRef);
    if (seen.has(catalogKey)) continue;
    const group = groupByKey.get(catalogKey);
    const statusKeys = group ? canonicalGroupPreferenceAliases(group) : [`${item.sourceId}::${item.mangaId}`];
    if (isOnHold(statusKeys, readingStatusByManga)) continue;
    if (group?.members.some(({ id, savedTitleAliases }) =>
      [id, ...(savedTitleAliases ?? [])].some((key) => key && readingStatusByManga[key as MangaKey] === "completed")
    )) continue;
    seen.add(catalogKey);

    if (!group) {
      if (disabledSourceIds.includes(item.sourceId)) continue;
      const canonicalDetailHref = getCanonicalSavedDetailHref(`${item.sourceId}::${item.mangaId}`);
      const decision = resolveCanonicalResume({
        bindings: [item], lastRead: [item], disabledSourceIds, deviceOffline, cachedSourceRefs,
        unavailableSourceIds: isCanonicalBindingAvailable(item, disabledSourceIds) ? [] : [item.sourceId],
      });
      cards.push({...item, canonicalDetailHref, resumeHref: resolveCanonicalResumeHref(decision, canonicalDetailHref, "/")});
      continue;
    }

    const resume = resolveVerifiedWorkResume({
      group,
      perTitlePrefs,
      historyItems: resolvedHistoryMap,
      disabledSources: disabledSourceIds,
      hideNsfw,
      nsfwStatus,
      nsfwSourceIds,
      explicitNsfwRefs,
      requireKnownSource: false,
      deviceOffline,
      cachedSourceRefs,
      historyAliasBinding: (cursor) => {
        const alias = eligibleAlias(cursor);
        if (alias && isEligible(cursor) && isEligible({ ...cursor, ...alias })) return alias;
      },
    });
    if (!resume.safeBindings.some(ref => !disabledSourceIds.includes(ref.sourceId))) continue;

    const linkId =
      group.members[0].id ??
      `${group.members[0].sourceId}::${group.members[0].mangaId}`;
    const canonicalDetailHref = getCanonicalSavedDetailHref(linkId);
    const resumeHref = resolveCanonicalResumeHref(
      resume.decision,
      canonicalDetailHref,
      "/"
    );

    const decision = resume.decision;
    const selected = decision.action === "resume" ? decision.source : undefined;
    const cursor = selected && cursorBySource.get(canonicalSourceKey(selected.sourceId, selected.mangaId));
    const display = cursor && isEligible(cursor) ? cursor : selected && selected.sourceId !== item.sourceId
      ? { sourceId: selected.sourceId, mangaId: selected.mangaId, chapterId: "", readAt: item.readAt,
          mangaTitle: item.mangaTitle, sourceName: resolveSourceMetadata(selected.sourceId)?.name }
      : item;
    const readingSources = resume.safeBindings.filter(ref => !disabledSourceIds.includes(ref.sourceId)).map(ref => ({ sourceId: ref.sourceId, mangaId: ref.mangaId, title: display.mangaTitle }));
    cards.push({ ...display, canonicalDetailHref, resumeHref, ...(readingSources.length > 1 ? { readingSources } : {}) });
  }

  return cards.slice(0, limit);
}
