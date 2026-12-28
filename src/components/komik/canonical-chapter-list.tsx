"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { NoticeBadge } from "./notice-badge";
import { useShortChapters } from "@/shared/hooks/use-short-chapters";
import { isNoticeChapter } from "@/shared/lib/sources/chapter-validator";
import { apiClient } from "@/shared/api-client";
import {
  chapterBindingKey,
  groupCanonicalChapters,
  orderChapterBindings,
  resolveChapterReadingBinding,
  resolveWorkChapterPreference,
  type ReviewedChapterGroup,
  type CanonicalChapter,
  type CanonicalChapterBinding,
} from "@/shared/lib/canonical-chapters";
import { canonicalGroupPreferenceAliases, canonicalSourceKey, provenReferences } from "@/shared/lib/canonical-identity";
import { clearChapterFallbackConsent, withChapterFallbackConsent } from "@/shared/lib/chapter-fallback-consent";
import { NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { getReaderHref } from "@/shared/lib/routes";
import { sourceReadScope } from "@/shared/sources/content-policy";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

interface ReadingSource {
  sourceId: string;
  mangaId: string;
  name: string;
  language?: string;
}

const PAGE_SIZE = 30;

export function CanonicalChapterList({ workId, sources, returnTo, reviewed }: {
  workId: string;
  sources: ReadingSource[];
  returnTo: string;
  reviewed: readonly ReviewedChapterGroup[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const scope = useSettingsStore(sourceReadScope);
  const clearPreference = useSettingsStore(state => state.clearPerTitleSourcePreference);
  const preferences = useSettingsStore(state => state.perTitleSourcePreferences);
  const saved = useLibraryStore(state => state.items);
  const short = useShortChapters();
  const sourceOrder = useSettingsStore(state => state.globalSourceOrder);
  const languages = useSettingsStore(state => state.preferredLanguages);
  const disabled = useSourcePreferencesStore(state => state.disabledSources);
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [pending, setPending] = useState<string | null>(null);
  const pendingLaunch = useRef<AbortController | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const cancelLaunch = useCallback(() => {
    pendingLaunch.current?.abort();
    pendingLaunch.current = null;
    setPending(null);
    clearChapterFallbackConsent();
  }, []);
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.addEventListener(NAVIGATION_INTENT_EVENT, cancelLaunch);
    window.addEventListener("popstate", cancelLaunch);
    return () => {
      window.removeEventListener(NAVIGATION_INTENT_EVENT, cancelLaunch);
      window.removeEventListener("popstate", cancelLaunch);
    };
  }, [cancelLaunch]);
  const eligible = sources.filter(source => !disabled.includes(source.sourceId));
  const names = new Map(eligible.map(source => [source.sourceId, source.name]));
  const query = useQuery({
    queryKey: ["canonical-chapters", workId, eligible, scope],
    enabled: eligible.length > 0,
    queryFn: async ({ signal }) => {
      const batches = await Promise.allSettled(eligible.map(async ref => {
        const chapters = await apiClient.getChapters(ref.sourceId, ref.mangaId, { signal });
        return chapters.flatMap((chapter): CanonicalChapterBinding[] => {
          if (!chapter.id || chapter.mangaId !== ref.mangaId || chapter.isLocked) return [];
          return [{
            sourceId: ref.sourceId,
            mangaId: ref.mangaId,
            chapterId: chapter.id,
            language: (chapter.language ?? ref.language)?.toLowerCase(),
            label: chapter.title,
            date: chapter.date,
            isNotice: chapter.isNotice,
            pageCount: chapter.pageCount,
          }];
        });
      }));
      return {
        bindings: batches.flatMap(batch => batch.status === "fulfilled" ? batch.value : []),
        incomplete: batches.some(batch => batch.status === "rejected"),
      };
    },
    staleTime: 3 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
  const preferred = resolveWorkChapterPreference(workId, sources, Object.values(saved), preferences);
  useEffect(() => () => pendingLaunch.current?.abort(),
    [workId, sources, returnTo, reviewed, scope, disabled, fallbackEnabled, preferred, sourceOrder, languages]);
  const lastPreferred = useRef(preferred);
  useEffect(() => {
    if (lastPreferred.current !== preferred) cancelLaunch();
    lastPreferred.current = preferred;
  }, [preferred, cancelLaunch]);
  const options = { explicit: "", preferred, sourceOrder, languages };
  const chronological = [...(query.data?.bindings ?? [])].sort((left, right) =>
    (Date.parse(right.date) || 0) - (Date.parse(left.date) || 0)
  );
  const chapters = groupCanonicalChapters(workId, chronological, reviewed);
  const canFallback = chapters.some(chapter => chapter.verifiedEquivalent);

  function clearWorkPreference() {
    cancelLaunch();
    const references = new Set(sources.map(source => canonicalSourceKey(source.sourceId, source.mangaId)));
    const members = Object.values(saved).filter(item =>
      (!item.canonicalWorkId || item.canonicalWorkId === workId) &&
      provenReferences(item).some(ref => references.has(canonicalSourceKey(ref.sourceId, ref.mangaId))),
    );
    const aliases = canonicalGroupPreferenceAliases({ displayKey: workId, representative: members[0] ?? sources[0], members, sourceBindings: sources });
    for (const key of new Set([workId, ...aliases])) {
      if (Object.hasOwn(preferences, key)) clearPreference(key);
    }
  }

  async function openChapter(chapter: CanonicalChapter, bindings: CanonicalChapterBinding[]) {
    if (typeof window === "undefined") return;
    cancelLaunch();
    const launch = new AbortController();
    pendingLaunch.current = launch;
    const from = window.location.href;
    const isCurrent = () => !launch.signal.aborted && window.location.href === from;
    setPending(chapter.id);
    setUnavailable(null);
    try {
      const target = await resolveChapterReadingBinding(chapter, bindings[0], bindings.slice(1), fallbackEnabled,
        async (binding) => {
          if (!isCurrent()) return false;
          try {
            const pages = await queryClient.fetchQuery({ ...apiClient.pagesQuery(binding.sourceId, binding.mangaId, binding.chapterId), retry: false });
            return pages.chapterId === binding.chapterId && pages.pages.length > 0;
          } catch {
            return false;
          }
        });
      if (!isCurrent()) return;
      if (!target) {
        setUnavailable(chapter.id);
        return;
      }
      const href = getReaderHref(target.sourceId, target.mangaId, target.chapterId, returnTo);
      const optedIn = fallbackEnabled && chapter.verifiedEquivalent && chapterBindingKey(target) === chapterBindingKey(bindings[0]);
      router.push(optedIn ? withChapterFallbackConsent(href, workId, target) : href);
    } finally {
      if (pendingLaunch.current === launch) {
        pendingLaunch.current = null;
        setPending(null);
      }
    }
  }

  if (sources.length === 0) return null;

  return (
    <section aria-label="Daftar chapter" className="space-y-4">
      <h2 className="text-lg font-semibold">Chapter</h2>
      {(preferences[workId] || preferred) && (
        <details>
          <summary className="cursor-pointer py-3 text-sm">Kelola pilihan sumber</summary>
          <Button variant="ghost" onClick={clearWorkPreference}>Hapus pilihan tersimpan</Button>
        </details>
      )}
      {canFallback && (
        <label className="flex min-h-11 items-center gap-2 text-sm text-text-secondary">
          <input type="checkbox" checked={fallbackEnabled} onChange={event => { cancelLaunch(); setFallbackEnabled(event.target.checked); }} />
          Coba sumber lain untuk chapter dan bahasa yang sama
        </label>
      )}
      {eligible.length === 0 && <p className="text-sm text-text-secondary">Aktifkan sumber bacaan untuk melihat chapter.</p>}
      {query.isLoading && <p role="status" className="text-sm text-text-secondary">Memuat chapter…</p>}
      {query.data?.incomplete && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-text-secondary">Chapter dari sebagian sumber belum dapat dimuat.</p>
          <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}>Coba lagi</Button>
        </div>
      )}
      {query.data && chapters.length === 0 && <p className="text-sm text-text-secondary">Belum ada chapter yang dapat dibuka.</p>}
      <ul className="divide-y divide-border-subtle">
        {chapters.slice(0, visibleCount).map(chapter => {
          const bindings = orderChapterBindings(chapter.bindings, options);
          const selected = bindings[0];
          const series = Object.values(saved).find(item => item.sourceId === selected.sourceId && item.mangaId === selected.mangaId);
          const notice = isNoticeChapter({ ...selected, title: selected.label }, series, short.has(chapterBindingKey(selected)));
          return (
            <li key={chapter.id} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm font-medium text-text-primary">
                  {chapter.label} <span className="text-text-muted">· {chapter.language?.toUpperCase() ?? "Bahasa belum diketahui"}</span>
                  {notice && <> <NoticeBadge /></>}
                </p>
                {fallbackEnabled && chapter.verifiedEquivalent ? (
                  <Button variant="outline" disabled={pending !== null} onClick={() => void openChapter(chapter, bindings)}>
                    {pending === chapter.id ? "Memeriksa sumber…" : `Baca di ${names.get(selected.sourceId)}`}
                  </Button>
                ) : (
                  <Button asChild variant="outline">
                    <Link prefetch={false} onClick={cancelLaunch} href={getReaderHref(selected.sourceId, selected.mangaId, selected.chapterId, returnTo)}>
                      Baca di {names.get(selected.sourceId)}
                    </Link>
                  </Button>
                )}
              </div>
              {unavailable === chapter.id && <p role="status" className="text-sm text-text-secondary">Chapter ini belum dapat dimuat dari sumber pilihan.</p>}
            </li>
          );
        })}
      </ul>
      {visibleCount < chapters.length && <Button variant="outline" onClick={() => setVisibleCount(count => count + PAGE_SIZE)}>Tampilkan chapter lainnya</Button>}
    </section>
  );
}
