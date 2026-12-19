import type { SearchHit } from "@/shared/types/search";

export interface DealbreakerBlacklist {
  tags: string[];
  mode: "hide" | "blur";
}

export function normalizeDealbreakerTag(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/[\s_-]+/g, " ").trim();
}

export function normalizeBlacklist(input?: Partial<DealbreakerBlacklist>): DealbreakerBlacklist {
  const tags = Array.isArray(input?.tags) ? input.tags : [];
  return {
    tags: [...new Set(tags.filter((tag) => typeof tag === "string").map(normalizeDealbreakerTag)
      .filter((tag) => tag.trim() && tag.length <= 64))],
    mode: input?.mode === "blur" ? "blur" : "hide",
  };
}

export type DiscoveryMetadata = Pick<SearchHit["manga"], "genres" | "vibeTags" | "readerRadar" | "status">;

export function matchesDealbreaker(manga: DiscoveryMetadata | undefined, tags: readonly string[]) {
  if (!manga || !tags.length) return false;
  const radar = manga.readerRadar;
  const values = [
    ...(manga.genres ?? []), ...(manga.vibeTags ?? []), manga.status,
    ...(radar?.flags ?? []), ...(radar?.tone ?? []), radar?.mcArchetype, radar?.pacing,
  ];
  return values.some((value) => typeof value === "string" && tags.includes(normalizeDealbreakerTag(value)));
}
