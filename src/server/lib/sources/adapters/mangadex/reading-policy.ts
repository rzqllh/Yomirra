import { ensureRedisReady, isRedisConfigured, redis } from "@/server/lib/cache/redis";
import { SourceError } from "../../error";

export const MANGADEX_REMOVALS_KEY = "mangadex:reader-removals:v1";
const REFRESH_MS = 30_000;
const MAX_REMOVALS = 4096;
const MAX_GROUPS_PER_CHAPTER = 16;
const idPattern = /^[a-z\d-]{1,64}$/i;

export interface MangaDexReadingScope {
  mangaId: string;
  chapterId: string;
  groupIds: string[];
}

type RemovalRegistry = Record<"works" | "chapters" | "groups", Set<string>>;

function readIds(values: unknown, max: number): string[] {
  if (!Array.isArray(values) || values.length > max ||
      values.some(id => typeof id !== "string" || !idPattern.test(id))) throw new Error("Invalid MangaDex policy IDs");
  return values.map(id => id.toLowerCase());
}

function parseRegistry(raw: string | null): RemovalRegistry {
  if (raw === null) throw new Error("MangaDex removal registry missing");
  if (Buffer.byteLength(raw) > 850_000) throw new Error("MangaDex removal registry too large");
  const json = JSON.parse(raw);
  return {
    works: new Set(readIds(json.works, MAX_REMOVALS)),
    chapters: new Set(readIds(json.chapters, MAX_REMOVALS)),
    groups: new Set(readIds(json.groups, MAX_REMOVALS)),
  };
}

let registry: { value: RemovalRegistry; expiresAt: number } | undefined;
let pending: Promise<RemovalRegistry> | undefined;

export async function getMangaDexRemovalRegistry(): Promise<RemovalRegistry> {
  if (registry && Date.now() < registry.expiresAt) return registry.value;
  return pending ??= (async (): Promise<RemovalRegistry> => {
    try {
      if (!isRedisConfigured && process.env.NODE_ENV !== "production") {
        return { works: new Set(), chapters: new Set(), groups: new Set() };
      }
      await ensureRedisReady();
      const value = parseRegistry(await redis.get(MANGADEX_REMOVALS_KEY));
      registry = { value, expiresAt: Date.now() + REFRESH_MS };
      return value;
    } catch (cause) {
      throw new SourceError("Kebijakan akses MangaDex belum tersedia", {
        code: "NOT_CONFIGURED", sourceId: "mangadex", stage: "pages", statusCode: 503, cause,
      });
    }
  })().finally(() => { pending = undefined; });
}

export function mangaDexReadingScope(mangaId: string, chapterId: string, groupIds: unknown): MangaDexReadingScope {
  const [work, chapter] = readIds([mangaId, chapterId], 2);
  return { mangaId: work, chapterId: chapter, groupIds: readIds(groupIds, MAX_GROUPS_PER_CHAPTER) };
}

export function encodeMangaDexReadingScope(scope: MangaDexReadingScope): string {
  return Buffer.from(JSON.stringify([scope.mangaId, scope.chapterId, scope.groupIds])).toString("base64url");
}

export function decodeMangaDexReadingScope(raw: string): MangaDexReadingScope {
  if (raw.length > 1700 || !/^[\w-]+$/.test(raw)) throw new Error("Invalid MangaDex reading scope");
  const tuple: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  if (!Array.isArray(tuple) || tuple.length !== 3) throw new Error("Invalid MangaDex reading scope");
  return mangaDexReadingScope(tuple[0], tuple[1], tuple[2]);
}

export function isMangaDexReadingRemoved(policy: RemovalRegistry, scope: MangaDexReadingScope): boolean {
  return policy.works.has(scope.mangaId) || policy.chapters.has(scope.chapterId) ||
    scope.groupIds.some(id => policy.groups.has(id));
}

export async function assertMangaDexReadingAllowed(scope: MangaDexReadingScope): Promise<void> {
  if (isMangaDexReadingRemoved(await getMangaDexRemovalRegistry(), scope)) {
    throw new SourceError("Chapter MangaDex telah ditarik", {
      code: "CHAPTER_UNAVAILABLE", sourceId: "mangadex", stage: "pages", statusCode: 404,
    });
  }
}
