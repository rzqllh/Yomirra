import { WESTMANGA_ORIGIN } from "@/shared/sources/source-origins";
import type { SourceManifestInput } from "@/shared/sources/source-manifest";

const westmangaHost = new URL(WESTMANGA_ORIGIN).hostname;

export const westmangaManifest = {
  id: "westmanga",
  name: "WestManga",
  description: "Baca manga, manhwa & manhua online terlengkap bahasa Indonesia",
  language: "id",
  baseUrl: WESTMANGA_ORIGIN,
  apiBaseUrl: WESTMANGA_ORIGIN,
  upstreamDomain: westmangaHost,
  allowedHosts: [westmangaHost],
  rateLimitRpm: 30,
  transport: "rest-json",
  healthCheckUrl: `${WESTMANGA_ORIGIN}/api/visit-token`,
  headers: {
    Accept: "application/json, text/plain, */*",
  },
  urlPatterns: {
    popular: "/api/contents",
    latest: "/api/contents",
    search: "/api/contents",
    detail: "/api/comic/{id}",
    chapters: "/api/comic/{id}",
    pages: "/api/v/{id}",
  },
  selectors: {},
  quirks: ["referer-required"],
} satisfies SourceManifestInput;
