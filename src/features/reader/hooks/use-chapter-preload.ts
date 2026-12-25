import { useCallback, useEffect, useRef } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { sourceReadScope } from "@/shared/sources/content-policy";
import { useSettingsStore } from "@/shared/store/settings-store";

/** One manifest per reading session. Never cancel another consumer's page request. */
export function useChapterPreload(
  client: QueryClient, sourceId: string, mangaId: string, chapterId: string, nextId?: string,
) {
  const scope = useSettingsStore(sourceReadScope);
  const start = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !nextId || chapterId === nextId) return;
    let ownedKey: readonly string[] | undefined;
    const stop = () => {
      start.current = null;
      if (!ownedKey) return;
      void client.cancelQueries({
        queryKey: ownedKey, exact: true, predicate: query => query.getObserversCount() === 0,
      });
      ownedKey = undefined;
    };

    start.current = () => {
      if (!navigator.onLine || useSettingsStore.getState().dataSaver) return;
      start.current = null;
      const query = apiClient.pagesQuery(sourceId, mangaId, nextId);
      if (client.getQueryState(query.queryKey)?.fetchStatus === "fetching") return;
      ownedKey = query.queryKey;
      void client.prefetchQuery({ ...query, staleTime: 60_000, retry: false })
        .finally(() => { ownedKey = undefined; });
    };
    window.addEventListener(NAVIGATION_INTENT_EVENT, stop);
    window.addEventListener("popstate", stop);
    window.addEventListener("pagehide", stop);
    return () => {
      stop();
      window.removeEventListener(NAVIGATION_INTENT_EVENT, stop);
      window.removeEventListener("popstate", stop);
      window.removeEventListener("pagehide", stop);
    };
  }, [client, sourceId, mangaId, chapterId, nextId, scope]);

  return useCallback((fraction: number) => {
    if (fraction >= 0.8) start.current?.();
  }, []);
}
