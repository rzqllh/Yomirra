"use client";

import type { ReactNode } from "react";
import { ReadingUnavailable } from "./reading-unavailable";
import type { MangaItem } from "@/shared/sources/source-types";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { useSettingsStore } from "@/shared/store/settings-store";

/** Gate mounted content as well as requests: cached/SSR data may predate opt-out. */
export function ContentAccessBoundary({ sourceId, item, children }: {
  sourceId: string;
  item: Pick<MangaItem, "contentRating" | "isNsfw" | "genres"> & Partial<Pick<MangaItem, "id">>;
  children: ReactNode;
}) {
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const source = getSourceMetadata(sourceId);
  if (hideNsfw && (source?.isNsfw || !isPreferenceContentVisible(item, { hideNsfw, showNonExplicit }, sourceId))) {
    return <ReadingUnavailable />;
  }
  return children;
}
