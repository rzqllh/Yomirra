import type { MangaItem } from "@/shared/sources/source-types";

export interface HomeFeedManga extends MangaItem {
  sourceId: string;
  sourceName: string;
}
