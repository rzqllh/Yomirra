import { withCache } from "@/server/lib/cache/redis-cache";
import { withSourceCapacity } from "@/server/lib/sources/source-capacity";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { UpstreamHttpError } from "@/server/lib/sources/adapters/base/http-client";
import { SourceError } from "@/server/lib/sources/error";
import { isExactNormalizedTitleMatch } from "@/shared/lib/title-matcher";
import { readBoundedResponseJson } from "@/server/lib/security/read-bounded-json";

const MAX_UPSTREAM_RESPONSE_BYTES = 512 * 1024;

function fetchRatingProvider(provider: "mangadex" | "anilist", url: string, options: RequestInit) {
  return loadSourceUpstream(provider, "detail", null, async () => {
    const response = await fetch(url, { ...options, redirect: "error" });
    if (response.status === 403 || response.status === 429) {
      void response.body?.cancel().catch(() => {});
      throw new UpstreamHttpError(response.status, response.statusText, response.headers.get("retry-after"));
    }
    return response;
  }, 'metadata-rating:' + provider);
}

export function lookupCachedRating(normalizedTitle: string, signal: AbortSignal) {
  const cacheKey = `rating:score:v3:${normalizedTitle.toLowerCase()}`;
  return withCache(
    cacheKey,
    () => withSourceCapacity("metadata-rating", async () => {
      signal.throwIfAborted();
      try {
        // Find manga by title
        const searchRes = await fetchRatingProvider("mangadex", `https://api.mangadex.org/manga?title=${encodeURIComponent(normalizedTitle)}&limit=1`, {
          signal,
        });

        if (searchRes.ok) {
          const searchJson = await readBoundedResponseJson<{
            data?: Array<{
              id?: string;
              attributes?: {
                title?: Record<string, unknown>;
                altTitles?: Array<Record<string, unknown>>;
              };
            }>;
          }>(searchRes, MAX_UPSTREAM_RESPONSE_BYTES);
          if (searchJson.data && searchJson.data.length > 0) {
            const candidate = searchJson.data[0];
            const mangaId = typeof candidate.id === "string" ? candidate.id : "";
            const attributes = candidate.attributes ?? {};
            const primaryTitles = Object.values(attributes.title ?? {}).filter(
              (value): value is string => typeof value === "string"
            );
            const alternateTitles = Array.isArray(attributes.altTitles)
              ? attributes.altTitles.flatMap((entry: Record<string, unknown>) =>
                  Object.values(entry).filter(
                    (value): value is string => typeof value === "string"
                  )
                )
              : [];
            const [candidateTitle = "", ...otherPrimaryTitles] = primaryTitles;

            if (
              mangaId &&
              isExactNormalizedTitleMatch(normalizedTitle, candidateTitle, [
                ...otherPrimaryTitles,
                ...alternateTitles,
              ])
            ) {
              // Fetch statistics only after strict title identity validation.
              const statRes = await fetchRatingProvider("mangadex", `https://api.mangadex.org/statistics/manga/${mangaId}`, {
                signal,
              });

              if (statRes.ok) {
                const statJson = await readBoundedResponseJson<{
                  statistics?: Record<string, { rating?: { bayesian?: number; average?: number } }>;
                }>(statRes, MAX_UPSTREAM_RESPONSE_BYTES);
                const stats = statJson.statistics?.[mangaId];
                const rating = stats?.rating?.bayesian || stats?.rating?.average;

                if (typeof rating === "number") {
                  // MangaDex rating is already out of 10
                  return { score: Number(rating.toFixed(1)) };
                }
              }
            }
          }
        }
      } catch (e) {
        signal.throwIfAborted();
        if (!SourceError.isSourceError(e)) console.error("MangaDex rating lookup failed");
      }

      signal.throwIfAborted();
      try {
        const query = `
          query ($search: String) {
            Media (search: $search, type: MANGA) {
              averageScore
              title {
                romaji
                english
                native
                userPreferred
              }
              synonyms
            }
          }
        `;

        const res = await fetchRatingProvider("anilist", "https://graphql.anilist.co", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "Yomirra/1.0"
          },
          body: JSON.stringify({ query, variables: { search: normalizedTitle } }),
          signal,
        });

        if (res.ok) {
          const json = await readBoundedResponseJson<{
            data?: {
              Media?: {
                averageScore?: unknown;
                title?: {
                  userPreferred?: unknown;
                  romaji?: unknown;
                  english?: unknown;
                  native?: unknown;
                };
                synonyms?: unknown;
              };
            };
          }>(res, MAX_UPSTREAM_RESPONSE_BYTES);
          const media = json?.data?.Media;
          const averageScore = media?.averageScore;
          const candidateTitles = [
            media?.title?.userPreferred,
            media?.title?.romaji,
            media?.title?.english,
            media?.title?.native,
            ...(Array.isArray(media?.synonyms) ? media.synonyms : []),
          ].filter((value): value is string => typeof value === "string");
          const [candidateTitle = "", ...alternateTitles] = candidateTitles;

          if (
            typeof averageScore === "number" &&
            isExactNormalizedTitleMatch(
              normalizedTitle,
              candidateTitle,
              alternateTitles
            )
          ) {
            return { score: Number((averageScore / 10).toFixed(1)) };
          }
        }
      } catch (e) {
        signal.throwIfAborted();
        if (!SourceError.isSourceError(e)) console.error("AniList rating lookup failed");
      }

      return { score: undefined };
    }),
    60 * 60 * 24 * 7,
    { shouldPersist: ({ score }) => score !== undefined }
  );
}
