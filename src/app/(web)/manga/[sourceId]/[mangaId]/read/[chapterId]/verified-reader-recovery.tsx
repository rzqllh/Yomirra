"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiClient } from "@/shared/api-client";
import { consumeChapterFallbackConsent } from "@/shared/lib/chapter-fallback-consent";
import { beginNavigationIntent, NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { getReaderHref } from "@/shared/lib/routes";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { sourceReadScope } from "@/shared/sources/content-policy";
import type { getVerifiedReaderFallback } from "@/server/lib/catalog/verified-reader-fallback";

type VerifiedFallback = NonNullable<Awaited<ReturnType<typeof getVerifiedReaderFallback>>>;

export function VerifiedReaderRecovery({ current, fallback, readScope, returnTo }: {
  current: VerifiedFallback["alternatives"][number];
  fallback: VerifiedFallback;
  readScope: string;
  returnTo?: string;
}) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const href = window.location.href;
    const request = new AbortController();
    const abort = () => request.abort();
    const canUse = (sourceId: string) => !request.signal.aborted && window.location.href === href &&
      window.navigator.onLine && sourceReadScope(useSettingsStore.getState()) === readScope &&
      !useSourcePreferencesStore.getState().disabledSources.some(id => id === sourceId || id === current.sourceId);

    const timer = setTimeout(async () => {
      if (!canUse(current.sourceId) || !consumeChapterFallbackConsent(fallback.workId, current)) return;
      setChecking(true);
      for (const { sourceId, mangaId, chapterId } of fallback.alternatives) {
        if (!canUse(sourceId)) continue;
        try {
          const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
          const chapters = await apiClient.getChapters(sourceId, mangaId, { signal });
          const matches = chapters.filter(chapter => chapter.id === chapterId);
          const chapter = matches[0];
          if (matches.length !== 1 || chapter.mangaId !== mangaId || chapter.isLocked ||
              (chapter.language && chapter.language.toLowerCase() !== fallback.language) || !canUse(sourceId)) continue;
          const pages = await apiClient.pagesQuery(sourceId, mangaId, chapterId).queryFn();
          if (pages.chapterId !== chapterId || !pages.pages.length || !canUse(sourceId)) continue;
          const target = getReaderHref(sourceId, mangaId, chapterId, returnTo);
          if (beginNavigationIntent(target, "replace")) router.replace(target);
          break;
        } catch {
          if (request.signal.aborted) return;
        }
      }
      if (!request.signal.aborted) setChecking(false);
    }, 0);

    const events = [NAVIGATION_INTENT_EVENT, "popstate", "pagehide", "offline"];
    events.forEach(event => window.addEventListener(event, abort));
    return () => {
      clearTimeout(timer);
      abort();
      events.forEach(event => window.removeEventListener(event, abort));
    };
  }, [current, fallback, readScope, returnTo, router]);

  return <p role="status">{checking ? "Memeriksa sumber alternatif terverifikasi..." : ""}</p>;
}
