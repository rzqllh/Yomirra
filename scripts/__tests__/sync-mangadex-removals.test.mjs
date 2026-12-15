import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PAYLOAD_BYTES,
  MAX_REMOVALS,
  MANGADEX_REMOVALS_KEY,
  applyRemovalMutations,
  assertSafeSyncEnvironment,
  parseExistingRemovalPayload,
  resolvePhysicalRemovalsKey,
  syncMangaDexRemovals,
  validateRedisUrl,
  validateRemovalPayload,
} from "../sync-mangadex-removals.mjs";

const SAMPLE_UUID_A = "A1B2C3D4-E5F6-4789-ABCD-0123456789AB";
const SAMPLE_UUID_B = "11111111-2222-4333-8444-555555555555";
const SAMPLE_UUID_C = "deadbeef-0000-4000-8000-000000000001";

function createFakeRedis({ initialValue = null, ttlValue = -1 } = {}) {
  const store = new Map();
  if (initialValue !== null) {
    store.set(MANGADEX_REMOVALS_KEY, initialValue);
  }
  const setCalls = [];
  const getCalls = [];
  const ttlCalls = [];
  let overrideTtl = ttlValue;

  return {
    setCalls,
    getCalls,
    ttlCalls,
    client: {
      async get(key) {
        getCalls.push(key);
        return store.has(key) ? store.get(key) : null;
      },
      async set(...args) {
        setCalls.push(args);
        const [key, value] = args;
        store.set(key, value);
        return "OK";
      },
      async ttl(key) {
        ttlCalls.push(key);
        if (!store.has(key)) return -2;
        return overrideTtl;
      },
    },
    setOverrideTtl(nextTtl) {
      overrideTtl = nextTtl;
    },
  };
}

test("resolvePhysicalRemovalsKey mirrors redis-key-scope production, development, and preview namespaces", () => {
  assert.equal(resolvePhysicalRemovalsKey({ vercelEnv: "production" }), "mangadex:reader-removals:v1");
  assert.equal(
    resolvePhysicalRemovalsKey({ vercelEnv: "development" }),
    "yomirra:development:mangadex:reader-removals:v1",
  );
  const expectedPreviewHash = createHash("sha256")
    .update("feat/test-branch")
    .digest("hex")
    .slice(0, 16);
  assert.equal(
    resolvePhysicalRemovalsKey({ vercelEnv: "preview", branch: "feat/test-branch" }),
    `yomirra:preview:${expectedPreviewHash}:mangadex:reader-removals:v1`,
  );
  assert.throws(() => resolvePhysicalRemovalsKey({ vercelEnv: "preview", branch: "   " }), /--branch/);
  assert.throws(() => resolvePhysicalRemovalsKey({ vercelEnv: "staging" }), /Unsupported vercelEnv/);
});

test("validateRemovalPayload normalizes, deduplicates, sorts, and enforces schema bounds", () => {
  const empty = validateRemovalPayload({ works: [], chapters: [], groups: [] });
  assert.equal(empty.json, '{"works":[],"chapters":[],"groups":[]}');
  assert.deepEqual(empty.counts, { works: 0, chapters: 0, groups: 0 });

  const normalized = validateRemovalPayload({
    works: [SAMPLE_UUID_A, SAMPLE_UUID_A.toLowerCase(), SAMPLE_UUID_B],
    chapters: [SAMPLE_UUID_C.toUpperCase()],
    groups: [],
  });
  assert.deepEqual(normalized.payload, {
    works: [SAMPLE_UUID_B, SAMPLE_UUID_A.toLowerCase()],
    chapters: [SAMPLE_UUID_C],
    groups: [],
  });

  // Missing required lists or unknown keys fail closed.
  assert.throws(() => validateRemovalPayload(null), /expected JSON object/);
  assert.throws(() => validateRemovalPayload([]), /expected JSON object/);
  assert.throws(() => validateRemovalPayload({ works: [], chapters: [] }), /groups/);
  assert.throws(() => validateRemovalPayload({ works: "abc", chapters: [], groups: [] }), /works/);
  assert.throws(
    () => validateRemovalPayload({ works: [], chapters: [], groups: [], extra: [] }),
    /Invalid MangaDex removal payload key/,
  );

  // Rejects invalid characters, whitespace, and >64 char IDs.
  for (const badId of ["", "has space", "bad/slash", "bad:colon", "a".repeat(65)]) {
    assert.throws(
      () => validateRemovalPayload({ works: [badId], chapters: [], groups: [] }),
      /Invalid MangaDex policy IDs/,
    );
  }

  // Rejects >4096 entries in a list.
  const tooMany = Array.from({ length: MAX_REMOVALS + 1 }, (_, i) => `work-${i}`);
  assert.throws(
    () => validateRemovalPayload({ works: tooMany, chapters: [], groups: [] }),
    /exceeds max 4096/,
  );

  // Rejects raw JSON payloads larger than 850,000 bytes (matching reading-policy.ts).
  const hugeRaw = `${" ".repeat(MAX_PAYLOAD_BYTES)}{"works":[],"chapters":[],"groups":[]}`;
  assert.ok(Buffer.byteLength(hugeRaw, "utf8") > MAX_PAYLOAD_BYTES);
  assert.throws(() => parseExistingRemovalPayload(hugeRaw), /too large/);
});

test("dry-run makes zero Redis read or write calls", async () => {
  const redis = {
    async get() {
      assert.fail("Unexpected redis.get during offline --empty --dry-run");
    },
    async set() {
      assert.fail("Unexpected redis.set during --dry-run");
    },
  };
  const result = await syncMangaDexRemovals({
    env: {},
    options: { empty: true, apply: false, vercelEnv: "production" },
    redis,
  });
  assert.equal(result.status, "DRY_RUN");
  assert.equal(result.applied, false);
  assert.equal(result.key, MANGADEX_REMOVALS_KEY);
  assert.deepEqual(result.counts, { works: 0, chapters: 0, groups: 0 });
  assert.equal(result.persistedVerified, false);
  assert.equal(result.deploymentTriggered, false);
});

test("apply writes persistent key without TTL arguments and verifies read-after-write", async () => {
  const fake = createFakeRedis();
  const result = await syncMangaDexRemovals({
    env: {},
    options: {
      empty: true,
      apply: true,
      confirmProductionWrite: true,
      vercelEnv: "production",
    },
    redis: fake.client,
  });

  assert.equal(result.status, "WRITTEN_AND_VERIFIED");
  assert.equal(result.applied, true);
  assert.equal(result.ttl, -1);
  assert.equal(result.persistedVerified, true);
  assert.equal(result.deploymentTriggered, false);
  assert.equal(result.maximumNormalObservationDelaySeconds, 30);

  // Strict 2-argument SET(key, json) ensures no EX/PX TTL is ever attached.
  assert.equal(fake.setCalls.length, 1);
  assert.equal(fake.setCalls[0].length, 2);
  assert.deepEqual(fake.setCalls[0], [MANGADEX_REMOVALS_KEY, '{"works":[],"chapters":[],"groups":[]}']);
  assert.deepEqual(fake.getCalls, [MANGADEX_REMOVALS_KEY]);
  assert.deepEqual(fake.ttlCalls, [MANGADEX_REMOVALS_KEY]);
});

test("safety gates block CI writes, unconfirmed production writes, TTL drift, and readback mismatch", async () => {
  assert.throws(
    () =>
      assertSafeSyncEnvironment(
        { CI: "true" },
        { apply: true, confirmProductionWrite: true, vercelEnv: "production" },
      ),
    /CI/,
  );
  assert.throws(
    () =>
      assertSafeSyncEnvironment(
        { GITHUB_ACTIONS: "true" },
        { apply: true, confirmProductionWrite: true, vercelEnv: "development" },
      ),
    /CI/,
  );
  assert.throws(
    () =>
      assertSafeSyncEnvironment(
        {},
        { apply: true, confirmProductionWrite: false, vercelEnv: "production" },
      ),
    /--confirm-production-write/,
  );

  // Read-after-write fails if a TTL was attached unexpectedly.
  const expiringFake = createFakeRedis({ ttlValue: 3600 });
  await assert.rejects(
    syncMangaDexRemovals({
      env: {},
      options: { empty: true, apply: true, confirmProductionWrite: true, vercelEnv: "production" },
      redis: expiringFake.client,
    }),
    /Expected persistent key/,
  );

  // Read-after-write fails if another writer overwrote or dropped the key.
  const mismatchRedis = {
    async set() {
      return "OK";
    },
    async get() {
      return '{"works":["other-id"],"chapters":[],"groups":[]}';
    },
  };
  await assert.rejects(
    syncMangaDexRemovals({
      env: {},
      options: { empty: true, apply: true, confirmProductionWrite: true, vercelEnv: "production" },
      redis: mismatchRedis,
    }),
    /payload mismatch/,
  );
});

test("merge reads existing Redis policy, preserves untouched entries, and fails closed on corrupt JSON", async () => {
  const initialJson = validateRemovalPayload({
    works: [SAMPLE_UUID_B],
    chapters: [SAMPLE_UUID_C],
    groups: [],
  }).json;

  const fake = createFakeRedis({ initialValue: initialJson });
  const merged = await syncMangaDexRemovals({
    env: {},
    options: {
      merge: true,
      apply: true,
      confirmProductionWrite: true,
      vercelEnv: "production",
      mutations: {
        addWorks: [SAMPLE_UUID_A],
        removeChapters: [SAMPLE_UUID_C],
        addGroups: ["group-1"],
      },
    },
    redis: fake.client,
  });

  assert.equal(merged.status, "WRITTEN_AND_VERIFIED");
  assert.equal(merged.existedBefore, true);
  assert.deepEqual(merged.counts, { works: 2, chapters: 0, groups: 1 });

  const corruptFake = createFakeRedis({ initialValue: "{not-json" });
  await assert.rejects(
    syncMangaDexRemovals({
      env: {},
      options: { merge: true, apply: false, vercelEnv: "production" },
      redis: corruptFake.client,
    }),
    /Invalid MangaDex removal registry JSON/,
  );
});

test("inspect reads without modifying Redis and reports MISSING vs VALID", async () => {
  const missingFake = createFakeRedis();
  const missing = await syncMangaDexRemovals({
    env: {},
    options: { inspect: true, vercelEnv: "production" },
    redis: missingFake.client,
  });
  assert.equal(missing.status, "MISSING");
  assert.equal(missing.exists, false);
  assert.equal(missingFake.setCalls.length, 0);

  const validPayload = applyRemovalMutations(
    { works: [], chapters: [], groups: [] },
    { addWorks: [SAMPLE_UUID_B] },
  );
  const validFake = createFakeRedis({ initialValue: validPayload.json });
  const valid = await syncMangaDexRemovals({
    env: {},
    options: { inspect: true, vercelEnv: "production" },
    redis: validFake.client,
  });
  assert.equal(valid.status, "VALID");
  assert.equal(valid.exists, true);
  assert.equal(valid.ttl, -1);
  assert.equal(valid.sha256, validPayload.sha256);
  assert.deepEqual(valid.counts, { works: 1, chapters: 0, groups: 0 });
  assert.equal(validFake.setCalls.length, 0);
});

test("validateRedisUrl requires TLS with password for production and rejects invalid URLs", () => {
  assert.equal(
    validateRedisUrl("rediss://default:secret@example.upstash.io:6379", "production"),
    "rediss://default:secret@example.upstash.io:6379",
  );
  assert.throws(
    () => validateRedisUrl("redis://localhost:6379", "production"),
    /TLS Redis credential/,
  );
  assert.equal(
    validateRedisUrl("redis://localhost:6379", "development"),
    "redis://localhost:6379",
  );
});

test("CLI runs offline --input dry-run without requiring REDIS_URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "yomirra-md-removals-"));
  try {
    const inputPath = join(dir, "policy.json");
    await writeFile(
      inputPath,
      JSON.stringify({ works: [SAMPLE_UUID_A], chapters: [], groups: [] }),
      "utf8",
    );
    const scriptPath = fileURLToPath(new URL("../sync-mangadex-removals.mjs", import.meta.url));
    const res = spawnSync(process.execPath, [scriptPath, "--input", inputPath, "--dry-run"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    assert.equal(res.status, 0, res.stderr);
    const parsed = JSON.parse(res.stdout.trim());
    assert.equal(parsed.status, "DRY_RUN");
    assert.equal(parsed.applied, false);
    assert.equal(parsed.key, MANGADEX_REMOVALS_KEY);
    assert.deepEqual(parsed.counts, { works: 1, chapters: 0, groups: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
