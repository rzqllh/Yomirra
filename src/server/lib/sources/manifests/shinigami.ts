import type { SourceManifestInput } from "@/shared/sources/source-manifest";

export const shinigamiManifest = {
  id: "shinigami",
  name: "Shinigami",
  description: "Indonesian translation source for manga and manhwa.",
  language: "id",
  baseUrl: "https://s1.shinigami.mx",
  apiBaseUrl: "https://api.shinigami.io",
  upstreamDomain: "api.shinigami.io",
  allowedHosts: ["api.shinigami.io"],
  rateLimitRpm: 60,
  transport: "rest-json",
  healthCheckUrl: "https://api.shinigami.io/v1/manga/list?offset=0&limit=1&sort=popularity",
  headers: {
    Accept: "application/json",
    "Sec-GPC": "1",
    DNT: "1",
  },
  urlPatterns: {
    popular: "/v1/manga/list",
    latest: "/v1/manga/list",
    search: "/v1/manga/list",
    detail: "/v1/manga/detail/{id}",
    chapters: "/v1/chapter/{id}/list",
    pages: "/v1/chapter/detail/{id}",
  },
  selectors: {},
  quirks: [],
} satisfies SourceManifestInput;
