import { canonicalGroupPreferenceAliases, canonicalSourceKey, provenReferences, type CanonicalEvidenceEntry } from "./canonical-identity";

export interface CanonicalChapterBinding {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  language?: string;
  label: string;
  date: string;
  isNotice?: boolean;
  pageCount?: number;
}

export interface ReviewedChapterGroup {
  workId: string;
  id: string;
  language: string;
  evidence: string;
  bindings: readonly Pick<CanonicalChapterBinding, "sourceId" | "mangaId" | "chapterId">[];
}

export interface CanonicalChapter {
  id: string;
  language?: string;
  label: string;
  bindings: CanonicalChapterBinding[];
  verifiedEquivalent: boolean;
}

export function chapterBindingKey(binding: Pick<CanonicalChapterBinding, "sourceId" | "mangaId" | "chapterId">): string {
  return JSON.stringify([canonicalSourceKey(binding.sourceId, binding.mangaId), binding.chapterId]);
}

export function groupCanonicalChapters(
  workId: string,
  bindings: readonly CanonicalChapterBinding[],
  reviewed: readonly ReviewedChapterGroup[] = [],
): CanonicalChapter[] {
  const groupOf = new Map<string, ReviewedChapterGroup | null>();
  const groupIdCounts = new Map<string, number>();
  for (const group of reviewed) {
    if (group.workId === workId) groupIdCounts.set(group.id, (groupIdCounts.get(group.id) ?? 0) + 1);
  }
  for (const group of reviewed) {
    if (group.workId !== workId || !group.id || groupIdCounts.get(group.id) !== 1 || !group.evidence.trim() || !group.language || group.bindings.length < 2) continue;
    const keys = group.bindings.map(chapterBindingKey);
    if (new Set(keys).size !== keys.length) continue;
    for (const key of keys) groupOf.set(key, groupOf.has(key) ? null : group);
  }

  const chapters = new Map<string, CanonicalChapter>();
  const seen = new Set<string>();
  for (const binding of bindings) {
    const key = chapterBindingKey(binding);
    if (seen.has(key)) continue;
    seen.add(key);
    const evidence = groupOf.get(key);
    const confirmed = evidence && evidence.language === binding.language;
    const id = confirmed ? "reviewed:" + evidence.id : "binding:" + key;
    const chapter = chapters.get(id);
    if (chapter) chapter.bindings.push(binding);
    else chapters.set(id, { id, language: binding.language, label: binding.label, bindings: [binding], verifiedEquivalent: false });
  }
  return Array.from(chapters.values(), (chapter) => ({
    ...chapter,
    verifiedEquivalent: chapter.id.startsWith("reviewed:") && chapter.bindings.length > 1,
  }));
}

export function orderChapterBindings<T extends Pick<CanonicalChapterBinding, "sourceId" | "language">>(
  bindings: readonly T[],
  options: { explicit?: string; preferred?: string; sourceOrder: readonly string[]; languages: readonly string[] },
): T[] {
  const rank = (value: string | undefined, order: readonly string[]) => {
    const position = value ? order.indexOf(value) : -1;
    return position < 0 ? order.length : position;
  };
  const preferredSources = [options.explicit, options.preferred].filter((source): source is string => Boolean(source));
  return [...bindings].sort((left, right) =>
    rank(left.sourceId, preferredSources) - rank(right.sourceId, preferredSources) ||
    rank(left.language, options.languages) - rank(right.language, options.languages) ||
    rank(left.sourceId, options.sourceOrder) - rank(right.sourceId, options.sourceOrder)
  );
}

export async function resolveChapterReadingBinding(
  chapter: CanonicalChapter,
  selected: CanonicalChapterBinding,
  alternatives: readonly CanonicalChapterBinding[],
  fallbackEnabled: boolean,
  isReadable: (binding: CanonicalChapterBinding) => Promise<boolean>,
): Promise<CanonicalChapterBinding | null> {
  if (!fallbackEnabled || !chapter.verifiedEquivalent || !selected.language) return selected;
  const eligible = new Set(chapter.bindings.map(chapterBindingKey));
  for (const binding of [selected, ...alternatives]) {
    if (binding.language === selected.language && eligible.has(chapterBindingKey(binding)) && await isReadable(binding)) {
      return binding;
    }
  }
  return null;
}

export function resolveWorkChapterPreference(
  workId: string,
  sources: readonly Pick<CanonicalChapterBinding, "sourceId" | "mangaId">[],
  items: readonly CanonicalEvidenceEntry[],
  preferences: Readonly<Record<string, string>>,
) {
  const eligible = new Set(sources.map(source => source.sourceId));
  if (preferences[workId]) {
    return eligible.has(preferences[workId]) ? preferences[workId] : undefined;
  }
  const verified = new Set(sources.map(source => canonicalSourceKey(source.sourceId, source.mangaId)));
  const members = items.filter(item =>
    (!item.canonicalWorkId || item.canonicalWorkId === workId) &&
    provenReferences(item).some(ref => verified.has(canonicalSourceKey(ref.sourceId, ref.mangaId))),
  );
  const representative = members[0] ?? sources[0];
  if (!representative) return undefined;
  const aliases = canonicalGroupPreferenceAliases({ displayKey: workId, representative, members, sourceBindings: sources });
  const choices = new Set(aliases.map(key => preferences[key]).filter(Boolean));
  const choice = choices.values().next().value;
  return choices.size === 1 && choice && eligible.has(choice) ? choice : undefined;
}
