// Explicit operator CLI for mangadex:reader-removals:v1 in Redis.
// Enforces the schema, limits, key namespace, and persistent storage contract
// required by src/server/lib/sources/adapters/mangadex/reading-policy.ts.
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const MANGADEX_REMOVALS_KEY = "mangadex:reader-removals:v1";
export const MAX_REMOVALS = 4096;
export const MAX_PAYLOAD_BYTES = 850_000;
export const ID_PATTERN = /^[a-z\d-]{1,64}$/i;

const APP_KEY_PREFIX = "yomirra:";
const SUPPORTED_VERCEL_ENVS = new Set(["production", "preview", "development"]);
const ALLOWED_PAYLOAD_KEYS = new Set(["works", "chapters", "groups"]);

export function resolvePhysicalRemovalsKey({ vercelEnv = "production", branch } = {}) {
  if (!SUPPORTED_VERCEL_ENVS.has(vercelEnv)) {
    throw new Error("Unsupported vercelEnv; expected production, preview, or development");
  }
  if (vercelEnv === "production") {
    return MANGADEX_REMOVALS_KEY;
  }
  if (vercelEnv === "development") {
    return `${APP_KEY_PREFIX}development:${MANGADEX_REMOVALS_KEY}`;
  }
  if (typeof branch !== "string" || !branch.trim()) {
    throw new Error("A non-empty --branch is required when --vercel-env=preview");
  }
  const digest = createHash("sha256")
    .update(branch.trim())
    .digest("hex")
    .slice(0, 16);
  return `${APP_KEY_PREFIX}preview:${digest}:${MANGADEX_REMOVALS_KEY}`;
}

export function normalizeRemovalIds(values, label = "ids") {
  if (!Array.isArray(values)) {
    throw new Error(`Invalid MangaDex policy ${label}: expected array`);
  }
  if (values.length > MAX_REMOVALS * 4) {
    throw new Error(`Invalid MangaDex policy ${label}: input exceeds safe limit`);
  }
  const deduped = new Set();
  for (const id of values) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      throw new Error(`Invalid MangaDex policy IDs in ${label}`);
    }
    deduped.add(id.toLowerCase());
  }
  const normalized = Array.from(deduped).sort();
  if (normalized.length > MAX_REMOVALS) {
    throw new Error(`MangaDex policy ${label} exceeds max ${MAX_REMOVALS} entries`);
  }
  return normalized;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateRemovalPayload(input) {
  if (!isPlainObject(input)) {
    throw new Error("Invalid MangaDex removal payload: expected JSON object");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_PAYLOAD_KEYS.has(key)) {
      throw new Error(`Invalid MangaDex removal payload key: ${key}`);
    }
  }
  const works = normalizeRemovalIds(input.works, "works");
  const chapters = normalizeRemovalIds(input.chapters, "chapters");
  const groups = normalizeRemovalIds(input.groups, "groups");

  const payload = { works, chapters, groups };
  const json = JSON.stringify(payload);
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new Error("MangaDex removal registry too large");
  }
  const sha256 = createHash("sha256").update(json, "utf8").digest("hex");
  return {
    payload,
    json,
    bytes,
    sha256,
    counts: {
      works: works.length,
      chapters: chapters.length,
      groups: groups.length,
    },
  };
}

export function parseExistingRemovalPayload(raw) {
  if (typeof raw !== "string") {
    throw new Error("MangaDex removal registry missing or non-string");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new Error("MangaDex removal registry too large");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid MangaDex removal registry JSON");
  }
  return validateRemovalPayload(parsed);
}

function mergeCategory(existingIds, addsRaw, removesRaw, label) {
  const adds = addsRaw === undefined ? [] : normalizeRemovalIds(addsRaw, `add-${label}`);
  const removes = removesRaw === undefined ? [] : normalizeRemovalIds(removesRaw, `remove-${label}`);
  const next = new Set(existingIds);
  for (const id of adds) next.add(id);
  for (const id of removes) next.delete(id);
  return Array.from(next);
}

export function applyRemovalMutations(basePayload, mutations = {}) {
  const validatedBase = validateRemovalPayload(basePayload).payload;
  const works = mergeCategory(validatedBase.works, mutations.addWorks, mutations.removeWorks, "works");
  const chapters = mergeCategory(
    validatedBase.chapters,
    mutations.addChapters,
    mutations.removeChapters,
    "chapters",
  );
  const groups = mergeCategory(validatedBase.groups, mutations.addGroups, mutations.removeGroups, "groups");
  return validateRemovalPayload({ works, chapters, groups });
}

export function assertSafeSyncEnvironment(env, { apply, confirmProductionWrite, vercelEnv }) {
  if (!apply) return;
  if (env?.CI === "true" || env?.GITHUB_ACTIONS === "true") {
    throw new Error("Refusing to write MangaDex removal registry from CI");
  }
  if (vercelEnv === "production" && !confirmProductionWrite) {
    throw new Error("Explicit --confirm-production-write flag required for production writes");
  }
}

export function validateRedisUrl(rawUrl, vercelEnv = "production") {
  let url;
  try {
    url = new URL(rawUrl ?? "");
  } catch {
    throw new Error("Valid REDIS_URL is required");
  }
  if (vercelEnv === "production") {
    if (
      url.protocol !== "rediss:" ||
      !url.password ||
      !url.hostname ||
      url.search ||
      url.hash
    ) {
      throw new Error("TLS Redis credential (rediss://) required for production");
    }
    return url.toString();
  }
  if ((url.protocol !== "rediss:" && url.protocol !== "redis:") || !url.hostname || url.search || url.hash) {
    throw new Error("Valid Redis URL required");
  }
  return url.toString();
}

export async function syncMangaDexRemovals({ env = process.env, options = {}, redis } = {}) {
  const vercelEnv = options.vercelEnv ?? "production";
  const physicalKey = resolvePhysicalRemovalsKey({ vercelEnv, branch: options.branch });

  if (options.dryRun && options.apply) {
    throw new Error("Cannot combine --dry-run and --apply");
  }

  if (options.inspect) {
    if (options.empty || options.inputData !== undefined || options.merge || options.apply) {
      throw new Error("--inspect cannot be combined with write or source flags");
    }
    if (typeof redis?.get !== "function") {
      throw new Error("Redis client with get() is required for --inspect");
    }
    const raw = await redis.get(physicalKey);
    const ttl = typeof redis.ttl === "function" ? await redis.ttl(physicalKey) : null;
    if (raw === null) {
      return {
        status: "MISSING",
        exists: false,
        key: physicalKey,
        vercelEnv,
        ttl,
      };
    }
    const parsed = parseExistingRemovalPayload(raw);
    return {
      status: "VALID",
      exists: true,
      key: physicalKey,
      vercelEnv,
      ttl,
      counts: parsed.counts,
      bytes: parsed.bytes,
      sha256: parsed.sha256,
    };
  }

  const sourceModes = [
    Boolean(options.empty),
    options.inputData !== undefined,
    Boolean(options.merge),
  ].filter(Boolean).length;
  if (sourceModes !== 1) {
    throw new Error("Specify exactly one source mode: --empty, --input <file>, or --merge");
  }

  let existedBefore;
  let basePayload;
  if (options.merge) {
    if (typeof redis?.get !== "function") {
      throw new Error("Redis client with get() is required for --merge");
    }
    const existingRaw = await redis.get(physicalKey);
    if (existingRaw === null) {
      existedBefore = false;
      basePayload = { works: [], chapters: [], groups: [] };
    } else {
      existedBefore = true;
      basePayload = parseExistingRemovalPayload(existingRaw).payload;
    }
  } else if (options.empty) {
    basePayload = { works: [], chapters: [], groups: [] };
  } else {
    basePayload = options.inputData;
  }

  const validated = applyRemovalMutations(basePayload, options.mutations);

  if (!options.apply) {
    return {
      status: "DRY_RUN",
      applied: false,
      key: physicalKey,
      vercelEnv,
      ...(options.merge ? { existedBefore } : {}),
      counts: validated.counts,
      bytes: validated.bytes,
      sha256: validated.sha256,
      ttlMode: "persistent (no TTL)",
      persistedVerified: false,
      deploymentTriggered: false,
    };
  }

  assertSafeSyncEnvironment(env, {
    apply: true,
    confirmProductionWrite: Boolean(options.confirmProductionWrite),
    vercelEnv,
  });
  if (typeof redis?.set !== "function" || typeof redis?.get !== "function") {
    throw new Error("Redis client with set() and get() is required for --apply");
  }

  // Persistent key without EX/PX TTL: expiration returns null and fails MangaDex closed (503).
  await redis.set(physicalKey, validated.json);

  const readBack = await redis.get(physicalKey);
  if (readBack === null) {
    throw new Error("Read-after-write verification failed: key missing after SET");
  }
  const verified = parseExistingRemovalPayload(readBack);
  if (readBack !== validated.json || verified.sha256 !== validated.sha256) {
    throw new Error("Read-after-write verification failed: payload mismatch");
  }

  let ttl = -1;
  if (typeof redis.ttl === "function") {
    ttl = await redis.ttl(physicalKey);
    if (ttl !== -1) {
      throw new Error(`Expected persistent key without TTL (ttl -1), got ${ttl}`);
    }
  }

  return {
    status: "WRITTEN_AND_VERIFIED",
    applied: true,
    key: physicalKey,
    vercelEnv,
    ...(options.merge ? { existedBefore } : {}),
    counts: validated.counts,
    bytes: validated.bytes,
    sha256: validated.sha256,
    ttl,
    persistedVerified: true,
    deploymentTriggered: false,
    maximumNormalObservationDelaySeconds: 30,
  };
}

async function readInputJsonFile(filePath) {
  const resolved = resolve(filePath);
  const stat = await lstat(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error("Input path must be a regular non-symlink file");
  }
  if (stat.size > MAX_PAYLOAD_BYTES) {
    throw new Error("Input file exceeds 850000 byte limit");
  }
  const raw = await readFile(resolved, "utf8");
  return JSON.parse(raw);
}

async function main() {
  const { values } = parseArgs({
    options: {
      empty: { type: "boolean" },
      input: { type: "string" },
      merge: { type: "boolean" },
      inspect: { type: "boolean" },
      "dry-run": { type: "boolean" },
      apply: { type: "boolean" },
      "confirm-production-write": { type: "boolean" },
      "vercel-env": { type: "string", default: "production" },
      branch: { type: "string" },
      "add-work": { type: "string", multiple: true },
      "add-chapter": { type: "string", multiple: true },
      "add-group": { type: "string", multiple: true },
      "remove-work": { type: "string", multiple: true },
      "remove-chapter": { type: "string", multiple: true },
      "remove-group": { type: "string", multiple: true },
    },
    strict: true,
    allowPositionals: false,
  });

  const vercelEnv = values["vercel-env"] ?? "production";
  const apply = Boolean(values.apply);
  const dryRun = Boolean(values["dry-run"]);
  const merge = Boolean(values.merge);
  const inspect = Boolean(values.inspect);
  const empty = Boolean(values.empty);

  const inputData = values.input !== undefined ? await readInputJsonFile(values.input) : undefined;
  const options = {
    empty,
    inputData,
    merge,
    inspect,
    dryRun,
    apply,
    confirmProductionWrite: Boolean(values["confirm-production-write"]),
    vercelEnv,
    branch: values.branch,
    mutations: {
      addWorks: values["add-work"],
      addChapters: values["add-chapter"],
      addGroups: values["add-group"],
      removeWorks: values["remove-work"],
      removeChapters: values["remove-chapter"],
      removeGroups: values["remove-group"],
    },
  };

  // Validate environment and payload offline before opening any Redis socket.
  assertSafeSyncEnvironment(process.env, {
    apply,
    confirmProductionWrite: options.confirmProductionWrite,
    vercelEnv,
  });

  const needsRedis = apply || merge || inspect;
  if (!needsRedis) {
    const result = await syncMangaDexRemovals({ env: process.env, options });
    console.log(JSON.stringify(result));
    return;
  }

  const redisUrl = validateRedisUrl(process.env.REDIS_URL, vercelEnv);
  const { default: Redis } = await import("ioredis");
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    connectTimeout: 3000,
    commandTimeout: 3000,
    retryStrategy: () => null,
  });
  redis.on("error", () => {});

  try {
    await redis.connect();
    const result = await syncMangaDexRemovals({ env: process.env, options, redis });
    console.log(JSON.stringify(result));
  } finally {
    redis.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to sync MangaDex removal registry";
    // Never risk printing connection strings or secrets attached to Redis errors.
    const sanitized = /rediss?:\/\/|password|token|auth/i.test(message)
      ? "Redis connection or credential validation failed"
      : message;
    console.error(sanitized);
    process.exitCode = 1;
  }
}
