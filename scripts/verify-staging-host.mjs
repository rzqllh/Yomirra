#!/usr/bin/env node
/**
 * Integrated staging rehearsal verifier for Yomirra native Node deployments.
 * Exercises health, consumer routes, SSRF rejection, Caddy trusted-proxy IP
 * hardening, hosted Turso v3 queries, local E5 semantic discovery, Q5 fallback,
 * and zero-restart dual-slot atomic swap + rollback (Slot A -> Slot B -> Slot A).
 *
 * Strictly isolates to yomirra:staging:catalog:active-snapshot:v1 and refuses
 * to touch production catalog pointers or log any credential strings.
 */

import { createHmac } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import Redis from "ioredis";
import {
  CATALOG_POINTER_KEY,
  CATALOG_STAGING_POINTER_KEY,
  SWITCH_CATALOG_LUA,
  isReadOnlyTursoJwt,
  isSnapshot,
} from "../src/server/lib/metadata/catalog-slots.mjs";

const DEFAULT_SLOT_A = "76aa8abcf1d9c4754a724bb1296974268a40775a89fa95d839711caf02e01881";
const DEFAULT_SLOT_B = "ba21df28115c7544a6492595362caab99ac9d69616b2933e765a697f996649da";
const VALID_SEMANTIC_MODES = new Set(["local-e5", "workers-ai", "disabled"]);

function signImageProxyRequest(baseUrl, secret, targetUrl) {
  const sig = createHmac("sha256", secret)
    .update(JSON.stringify(["yomirra-image-v2", targetUrl, null]))
    .digest("hex");
  const params = new URLSearchParams({ v: "2", url: targetUrl, sig });
  return `${baseUrl}/api/proxy/image?${params.toString()}`;
}

function parseArgs(argv) {
  const out = {
    baseUrl: "http://127.0.0.1:3097",
    redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6397",
    outPath: "artifacts/assessment-2026-12-01/evidence/final-staging-rehearsal.json",
    slotA: process.env.YOMIRRA_TURSO_SNAPSHOT || DEFAULT_SLOT_A,
    slotB: process.env.YOMIRRA_TURSO_STANDBY_SNAPSHOT || DEFAULT_SLOT_B,
    proxySecret: process.env.TRUSTED_PROXY_SECRET || "",
    imageProxySecret: process.env.IMAGE_PROXY_SECRET || "",
    pointerKey: process.env.YOMIRRA_CATALOG_POINTER_KEY || CATALOG_STAGING_POINTER_KEY,
    environmentLabel: `${process.platform.toUpperCase()}_${process.arch.toUpperCase()}_NATIVE_NODE_INTEGRATED_REHEARSAL`,
    semanticMode: "local-e5",
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--base-url" && next) {
      out.baseUrl = next.replace(/\/+$/, "");
      i += 1;
    } else if (arg === "--redis-url" && next) {
      out.redisUrl = next;
      i += 1;
    } else if (arg === "--out" && next) {
      out.outPath = next;
      i += 1;
    } else if (arg === "--slot-a" && next) {
      out.slotA = next;
      i += 1;
    } else if (arg === "--slot-b" && next) {
      out.slotB = next;
      i += 1;
    } else if (arg === "--proxy-secret" && next) {
      out.proxySecret = next;
      i += 1;
    } else if (arg === "--image-proxy-secret" && next) {
      out.imageProxySecret = next;
      i += 1;
    } else if (arg === "--pointer-key" && next) {
      out.pointerKey = next;
      i += 1;
    } else if (arg === "--environment-label" && next) {
      out.environmentLabel = next;
      i += 1;
    } else if (arg === "--semantic-mode" && next) {
      out.semanticMode = next;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!VALID_SEMANTIC_MODES.has(out.semanticMode)) {
    throw new Error(
      `Unknown --semantic-mode "${out.semanticMode}" (expected: local-e5, workers-ai, or disabled)`,
    );
  }
  if (!out.environmentLabel.trim()) {
    throw new Error("--environment-label must be non-empty");
  }
  return out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function timedFetch(url, init = {}) {
  const t0 = performance.now();
  const res = await fetch(url, init);
  const text = await res.text();
  const durationMs = Number((performance.now() - t0).toFixed(2));
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json, durationMs };
}

async function pollUntilSnapshot({
  baseUrl,
  expectedSnapshot,
  proxyHeaders,
  maxWaitMs = 45000,
  intervalMs = 2000,
}) {
  const started = performance.now();
  let attempts = 0;
  let lastObservedSnapshot = null;
  let lastStatus = null;
  while (performance.now() - started <= maxWaitMs) {
    attempts += 1;
    const res = await timedFetch(
      `${baseUrl}/api/catalog/query?page=1&pageSize=4&sort=popular`,
      { headers: proxyHeaders },
    );
    lastStatus = res.status;
    lastObservedSnapshot = res.json?.snapshotId ?? null;
    if (res.status === 200 && res.json?.available === true && lastObservedSnapshot === expectedSnapshot) {
      return {
        matched: true,
        elapsedMs: Number((performance.now() - started).toFixed(2)),
        attempts,
        snapshotId: lastObservedSnapshot,
        itemCount: Array.isArray(res.json?.items) ? res.json.items.length : 0,
      };
    }
    await sleep(intervalMs);
  }
  return {
    matched: false,
    elapsedMs: Number((performance.now() - started).toFixed(2)),
    attempts,
    lastStatus,
    lastObservedSnapshot,
  };
}

async function verifyReadableSlot({ baseUrl, expectedSnapshot, proxyHeaders }) {
  const res = await timedFetch(
    `${baseUrl}/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true`,
    { headers: proxyHeaders },
  );
  const items = res.json?.items;
  const readableItemsOk =
    Array.isArray(items) &&
    items.length > 0 &&
    items.every(
      (it) =>
        it &&
        typeof it === "object" &&
        it.isAvailable === true &&
        it.isNsfw === false &&
        Array.isArray(it.bindings) &&
        it.bindings.length > 0 &&
        it.primaryBinding !== null &&
        it.primaryBinding !== undefined,
    );
  const ok =
    res.status === 200 &&
    res.json?.mode === "active" &&
    res.json?.available === true &&
    res.json?.source === "turso-v3" &&
    res.json?.snapshotId === expectedSnapshot &&
    readableItemsOk;

  return {
    ok,
    status: res.status,
    durationMs: res.durationMs,
    mode: res.json?.mode ?? null,
    available: res.json?.available ?? null,
    source: res.json?.source ?? null,
    snapshotId: res.json?.snapshotId ?? null,
    expectedSnapshot,
    itemCount: Array.isArray(items) ? items.length : 0,
    allItemsReadable: readableItemsOk,
  };
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.pointerKey !== CATALOG_STAGING_POINTER_KEY) {
    throw new Error(
      `Refusing to run against non-staging pointer key "${args.pointerKey}" (must equal "${CATALOG_STAGING_POINTER_KEY}")`,
    );
  }
  if (!isSnapshot(args.slotA) || !isSnapshot(args.slotB) || args.slotA === args.slotB) {
    throw new Error("slotA and slotB must be distinct 64-hex SHA-256 snapshot IDs");
  }
  if (!args.proxySecret) {
    throw new Error("TRUSTED_PROXY_SECRET or --proxy-secret is required to test proxy hardening");
  }
  if (!args.imageProxySecret) {
    throw new Error("IMAGE_PROXY_SECRET or --image-proxy-secret is required to sign SSRF probes");
  }

  const normalizeOrigin = (raw) => {
    try {
      const u = new URL(String(raw ?? "").replace(/^(?:libsql|turso):\/\//, "https://"));
      return u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.port &&
        !u.search &&
        !u.hash &&
        u.pathname === "/" &&
        /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.turso\.io$/.test(u.hostname)
        ? u.origin
        : null;
    } catch {
      return null;
    }
  };
  const primaryUrl = (process.env.YOMIRRA_TURSO_URL || "").trim();
  const standbyUrl = (process.env.YOMIRRA_TURSO_STANDBY_URL || "").trim();
  const primaryOrigin = primaryUrl ? normalizeOrigin(primaryUrl) : null;
  const standbyOrigin = standbyUrl ? normalizeOrigin(standbyUrl) : null;
  const primaryToken = (process.env.YOMIRRA_TURSO_READ_TOKEN || "").trim();
  const standbyToken = (process.env.YOMIRRA_TURSO_STANDBY_READ_TOKEN || "").trim();
  const tokenChecks = {
    primaryPresent: Boolean(primaryUrl && primaryToken),
    standbyPresent: Boolean(standbyUrl && standbyToken),
    primaryReadOnlyJwt: isReadOnlyTursoJwt(primaryToken),
    standbyReadOnlyJwt: isReadOnlyTursoJwt(standbyToken),
    tokensDistinct: Boolean(primaryToken && standbyToken && primaryToken !== standbyToken),
    originsDistinct: Boolean(primaryOrigin && standbyOrigin && primaryOrigin !== standbyOrigin),
    primaryHost: primaryOrigin ? new URL(primaryOrigin).hostname : null,
    standbyHost: standbyOrigin ? new URL(standbyOrigin).hostname : null,
  };

  const trustedHeaders = (ip = "203.0.113.10") => ({
    "x-real-ip": ip,
    "x-forwarded-for": ip,
    "x-yomirra-proxy-secret": args.proxySecret,
  });

  const redis = new Redis(args.redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 3000,
  });

  try {
    const prodPointerBefore = await redis.get(CATALOG_POINTER_KEY);

    // Initialize staging pointer on Slot A so active mode resolves Slot A initially.
    await redis.set(args.pointerKey, args.slotA);
    const seededPointer = await redis.get(args.pointerKey);

    // 1. Health & readiness
    const healthLive = await timedFetch(`${args.baseUrl}/api/health/live`);
    const healthReady = await timedFetch(`${args.baseUrl}/api/health`);

    // 2. App routes & static PWA assets
    const routesToCheck = ["/", "/popular", "/library", "/search", "/sources", "/manifest.webmanifest", "/sw.js"];
    const routeChecks = {};
    for (const path of routesToCheck) {
      const res = await timedFetch(`${args.baseUrl}${path}`, {
        headers: trustedHeaders("203.0.113.20"),
      });
      const isHtml = !path.endsWith(".webmanifest") && !path.endsWith(".js");
      const hasNextErrorMarker =
        isHtml &&
        (res.text.includes("Application error: a server-side exception") ||
          res.text.includes("NEXT_HTTP_ERROR_FALLBACK;500") ||
          res.text.includes("NEXT_HTTP_ERROR_FALLBACK;404"));
      routeChecks[path] = {
        status: res.status,
        durationMs: res.durationMs,
        bytes: Buffer.byteLength(res.text, "utf8"),
        ok: res.status === 200 && res.text.length > 0 && !hasNextErrorMarker,
      };
    }

    const browseRedirect = await timedFetch(`${args.baseUrl}/browse`, {
      redirect: "manual",
      headers: trustedHeaders("203.0.113.20"),
    });
    const browseRedirectOk =
      (browseRedirect.status === 307 || browseRedirect.status === 308) &&
      (browseRedirect.headers.get("location") || "").endsWith("/sources");

    // 3. HMAC + SSRF boundary on /api/proxy/image (including live loopback canary listener)
    const ssrfUnsigned = await timedFetch(
      `${args.baseUrl}/api/proxy/image?url=${encodeURIComponent("http://127.0.0.1:8080/secret.png")}`,
      { headers: trustedHeaders("203.0.113.21") },
    );
    const ssrfInvalidSig = await timedFetch(
      `${args.baseUrl}/api/proxy/image?v=2&url=${encodeURIComponent("http://127.0.0.1:8080/secret.png")}&sig=${"0".repeat(64)}`,
      { headers: trustedHeaders("203.0.113.21") },
    );
    let ssrfCanaryHits = 0;
    const canaryServer = createServer((_req, res) => {
      ssrfCanaryHits += 1;
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end("canary");
    });
    let ssrfSignedLoopback;
    let ssrfSignedMetadata;
    try {
      await new Promise((resolve) => canaryServer.listen(0, "127.0.0.1", resolve));
      const canaryAddr = canaryServer.address();
      const canaryPort = typeof canaryAddr === "object" && canaryAddr ? canaryAddr.port : 8080;
      const loopbackCanaryUrl = `http://127.0.0.1:${canaryPort}/ssrf-canary.png`;
      ssrfSignedLoopback = await timedFetch(
        signImageProxyRequest(args.baseUrl, args.imageProxySecret, loopbackCanaryUrl),
        { headers: trustedHeaders("203.0.113.21") },
      );
      ssrfSignedMetadata = await timedFetch(
        signImageProxyRequest(args.baseUrl, args.imageProxySecret, "http://169.254.169.254/latest/meta-data/"),
        { headers: trustedHeaders("203.0.113.21") },
      );
    } finally {
      await new Promise((resolve) => canaryServer.close(resolve));
    }

    // 4. Trusted proxy IP hardening & spoofed-secret rejection
    // Pass hideNsfw=false (safe-enforced without adult cookie) so applySourceCacheHeaders emits private rate-limit headers.
    const rateLimitProbeUrl = `${args.baseUrl}/api/catalog/query?page=1&pageSize=2&sort=popular&hideNsfw=false`;
    let spoofProbe1 = await timedFetch(rateLimitProbeUrl, {
      headers: {
        "x-real-ip": "198.51.100.10",
        "x-yomirra-proxy-secret": "invalid-spoofed-secret",
      },
    });
    const reset1 = Number(spoofProbe1.headers.get("x-ratelimit-reset") || "60");
    if (reset1 <= 2) {
      await sleep(2500);
      spoofProbe1 = await timedFetch(rateLimitProbeUrl, {
        headers: {
          "x-real-ip": "198.51.100.10",
          "x-yomirra-proxy-secret": "invalid-spoofed-secret",
        },
      });
    }
    const spoofProbe2 = await timedFetch(rateLimitProbeUrl, {
      headers: {
        "x-real-ip": "198.51.100.11",
        "x-yomirra-proxy-secret": "invalid-spoofed-secret",
      },
    });
    const spoofRem1Raw = spoofProbe1.headers.get("x-ratelimit-remaining");
    const spoofRem2Raw = spoofProbe2.headers.get("x-ratelimit-remaining");
    const spoofRem1 = spoofRem1Raw !== null ? Number(spoofRem1Raw) : Number.NaN;
    const spoofRem2 = spoofRem2Raw !== null ? Number(spoofRem2Raw) : Number.NaN;
    const spoofCollapsedToUntrustedBucket =
      spoofProbe1.status === 200 &&
      spoofProbe2.status === 200 &&
      Number.isFinite(spoofRem1) &&
      Number.isFinite(spoofRem2) &&
      spoofRem2 === spoofRem1 - 1;

    const trustedA = await timedFetch(rateLimitProbeUrl, {
      headers: trustedHeaders("203.0.113.101"),
    });
    const trustedB = await timedFetch(rateLimitProbeUrl, {
      headers: trustedHeaders("203.0.113.102"),
    });
    const trustedLimitRaw = trustedB.headers.get("x-ratelimit-limit");
    const trustedRemBRaw = trustedB.headers.get("x-ratelimit-remaining");
    const trustedLimit = trustedLimitRaw !== null ? Number(trustedLimitRaw) : Number.NaN;
    const trustedRemB = trustedRemBRaw !== null ? Number(trustedRemBRaw) : Number.NaN;
    const trustedIpsIsolated =
      trustedA.status === 200 &&
      trustedB.status === 200 &&
      Number.isFinite(trustedLimit) &&
      Number.isFinite(trustedRemB) &&
      trustedRemB === trustedLimit - 1;

    // 5. Hosted Turso v3 + live local E5 semantic retrieval on Slot A
    // Exercise cold-start boundary once (safe fallback if model load > 1500ms) then measure warm retrieval.
    const coldSemanticProbe = await timedFetch(
      `${args.baseUrl}/api/catalog/query?q=${encodeURIComponent("fantasy academy magic")}&pageSize=5`,
      { headers: trustedHeaders("203.0.113.29") },
    );
    if (coldSemanticProbe.json?.semantic?.reason === "timeout") {
      await sleep(1000);
    }
    const semanticPositive = await timedFetch(
      `${args.baseUrl}/api/catalog/query?q=${encodeURIComponent(
        "story where weak hunter gets rpg system level up",
      )}&pageSize=10`,
      { headers: trustedHeaders("203.0.113.30") },
    );
    const semanticAbstain = await timedFetch(
      `${args.baseUrl}/api/catalog/query?q=${encodeURIComponent("cuaca jakarta besok pagi")}&pageSize=10`,
      { headers: trustedHeaders("203.0.113.31") },
    );
    const popularPage1 = await timedFetch(
      `${args.baseUrl}/api/catalog/query?page=1&pageSize=6&sort=popular`,
      { headers: trustedHeaders("203.0.113.32") },
    );
    const popularPage2 = await timedFetch(
      `${args.baseUrl}/api/catalog/query?page=2&pageSize=6&sort=popular`,
      { headers: trustedHeaders("203.0.113.33") },
    );
    const p1Ids = new Set((popularPage1.json?.items || []).map((i) => i.workId));
    const p2Ids = (popularPage2.json?.items || []).map((i) => i.workId);
    const paginationDisjoint = p1Ids.size === 6 && p2Ids.length === 6 && p2Ids.every((id) => !p1Ids.has(id));

    // 6. Q5 graceful fallback checks
    const catalogUnknownSource = await timedFetch(
      `${args.baseUrl}/api/catalog/query?sources=nonexistent-source&pageSize=5`,
      { headers: trustedHeaders("203.0.113.34") },
    );
    const liveSourcesInvalidFallback = await timedFetch(
      `${args.baseUrl}/api/sources/search?q=solo&sources=invalid-source&page=1`,
      { headers: trustedHeaders("203.0.113.35") },
    );

    // 6b. Live Workers AI quota admission & budget-exceeded graceful fallback checks
    let quotaAdmission = null;
    let semanticQuotaAdmissionOk = false;
    let semanticQuotaFallbackOk = false;
    if (args.semanticMode === "workers-ai") {
      const utcDay = new Date().toISOString().slice(0, 10);
      const neuronsKey = `yomirra:semantic:ai:neurons:${utcDay}`;
      const savedNeuronsRaw = await redis.get(neuronsKey);
      const observedNeuronsMicro = savedNeuronsRaw !== null ? Number(savedNeuronsRaw) : 0;
      semanticQuotaAdmissionOk = Number.isFinite(observedNeuronsMicro) && observedNeuronsMicro > 0;

      let quotaFallbackProbe = null;
      try {
        await redis.set(neuronsKey, "9000000000", "EX", 60);
        quotaFallbackProbe = await timedFetch(
          `${args.baseUrl}/api/catalog/query?q=${encodeURIComponent("dark dungeon regressor revenge")}&pageSize=5`,
          { headers: trustedHeaders("203.0.113.36") },
        );
        semanticQuotaFallbackOk =
          quotaFallbackProbe.status === 200 &&
          quotaFallbackProbe.json?.available === true &&
          quotaFallbackProbe.json?.semantic?.enabled === true &&
          quotaFallbackProbe.json?.semantic?.applied === false &&
          quotaFallbackProbe.json?.semantic?.degraded === true &&
          quotaFallbackProbe.json?.semantic?.reason === "budget-exceeded";
      } finally {
        if (savedNeuronsRaw !== null) {
          await redis.set(neuronsKey, String(savedNeuronsRaw), "EX", 3600);
        } else {
          await redis.del(neuronsKey);
        }
      }
      quotaAdmission = {
        neuronsKey,
        observedNeuronsMicro,
        fallbackProbe: quotaFallbackProbe
          ? {
              status: quotaFallbackProbe.status,
              durationMs: quotaFallbackProbe.durationMs,
              available: quotaFallbackProbe.json?.available ?? null,
              semantic: quotaFallbackProbe.json?.semantic ?? null,
            }
          : null,
      };
    }

    // 7. Atomic CAS dual-slot swap + rollback (Slot A -> Slot B -> Slot A)
    const staleCasRejected =
      Number(
        await redis.eval(SWITCH_CATALOG_LUA, 1, args.pointerKey, "0".repeat(64), args.slotB, args.slotA),
      ) === 0;
    const swapToBResult = Number(
      await redis.eval(SWITCH_CATALOG_LUA, 1, args.pointerKey, args.slotA, args.slotB, args.slotA),
    );
    const slotBActivation = await pollUntilSnapshot({
      baseUrl: args.baseUrl,
      expectedSnapshot: args.slotB,
      proxyHeaders: trustedHeaders("203.0.113.40"),
    });
    const slotBReadable = await verifyReadableSlot({
      baseUrl: args.baseUrl,
      expectedSnapshot: args.slotB,
      proxyHeaders: trustedHeaders("203.0.113.40"),
    });

    const rollbackToAResult = Number(
      await redis.eval(SWITCH_CATALOG_LUA, 1, args.pointerKey, args.slotB, args.slotA, args.slotA),
    );
    const slotARollback = await pollUntilSnapshot({
      baseUrl: args.baseUrl,
      expectedSnapshot: args.slotA,
      proxyHeaders: trustedHeaders("203.0.113.41"),
    });
    const slotARollbackReadable = await verifyReadableSlot({
      baseUrl: args.baseUrl,
      expectedSnapshot: args.slotA,
      proxyHeaders: trustedHeaders("203.0.113.41"),
    });

    const prodPointerAfter = await redis.get(CATALOG_POINTER_KEY);
    const stagingPointerFinal = await redis.get(args.pointerKey);

    let semanticGates;
    let semanticCheckStatus;
    let semanticCheckReason = null;
    if (args.semanticMode === "disabled") {
      const semanticDisabledGracefully =
        semanticPositive.status === 200 &&
        semanticPositive.json?.mode === "active" &&
        semanticPositive.json?.source === "turso-v3" &&
        semanticPositive.json?.snapshotId === args.slotA &&
        semanticPositive.json?.semantic?.enabled === false &&
        semanticPositive.json?.semantic?.reason === "disabled" &&
        Array.isArray(semanticPositive.json?.items) &&
        semanticPositive.json.items.every((it) => it.isNsfw === false);
      semanticGates = { semanticDisabledGracefully };
      semanticCheckStatus = semanticDisabledGracefully ? "BLOCKED_BY_CAPABILITY" : "FAIL";
      semanticCheckReason =
        "No scoped CF Workers AI staging secret provisioned; local ONNX E5 exceeds 512 MiB cgroup memory ceiling.";
    } else {
      const expectedModelId =
        args.semanticMode === "workers-ai" ? "@cf/baai/bge-m3" : "Xenova/multilingual-e5-small";
      const providerMatches =
        args.semanticMode === "workers-ai"
          ? semanticPositive.json?.semantic?.provider === "workers-ai"
          : true;
      const semanticLiveAppliedOnTurso =
        semanticPositive.status === 200 &&
        semanticPositive.json?.mode === "active" &&
        semanticPositive.json?.source === "turso-v3" &&
        semanticPositive.json?.snapshotId === args.slotA &&
        semanticPositive.json?.semantic?.enabled === true &&
        providerMatches &&
        semanticPositive.json?.semantic?.applied === true &&
        semanticPositive.json?.semantic?.abstained === false &&
        semanticPositive.json?.semantic?.modelId === expectedModelId &&
        Array.isArray(semanticPositive.json?.items) &&
        semanticPositive.json.items.length > 0 &&
        semanticPositive.json.items.every((it) => it.isNsfw === false);
      const semanticOffTopicAbstained =
        semanticAbstain.status === 200 &&
        semanticAbstain.json?.semantic?.enabled === true &&
        semanticAbstain.json?.semantic?.abstained === true &&
        semanticAbstain.json?.semantic?.applied === false;
      semanticGates =
        args.semanticMode === "workers-ai"
          ? {
              semanticLiveAppliedOnTurso,
              semanticOffTopicAbstained,
              semanticQuotaAdmissionOk,
              semanticQuotaFallbackOk,
            }
          : { semanticLiveAppliedOnTurso, semanticOffTopicAbstained };
      semanticCheckStatus = Object.values(semanticGates).every(Boolean) ? "PASS" : "FAIL";
    }

    const gates = {
      stagingPointerIsolated: args.pointerKey === CATALOG_STAGING_POINTER_KEY && seededPointer === args.slotA,
      prodPointerUntouched: prodPointerBefore === prodPointerAfter,
      tursoTokensReadOnly: tokenChecks.primaryReadOnlyJwt && tokenChecks.standbyReadOnlyJwt,
      tursoSeparateOriginIsolation: tokenChecks.originsDistinct && tokenChecks.tokensDistinct,
      healthLiveOk: healthLive.status === 200 && healthLive.json?.status === "ok",
      healthReadyOk:
        healthReady.status === 200 &&
        healthReady.json?.status === "ok" &&
        healthReady.json?.redis === "ok",
      routesAllOk: Object.values(routeChecks).every((r) => r.ok) && browseRedirectOk,
      ssrfRejected:
        ssrfUnsigned.status === 400 &&
        ssrfInvalidSig.status === 403 &&
        ssrfSignedLoopback?.status === 403 &&
        ssrfSignedLoopback.text === "Forbidden: Unsafe image URL" &&
        ssrfSignedMetadata?.status === 403 &&
        ssrfSignedMetadata.text === "Forbidden: Unsafe image URL" &&
        ssrfCanaryHits === 0,
      trustedProxyHardeningOk: spoofCollapsedToUntrustedBucket && trustedIpsIsolated,
      ...semanticGates,
      catalogPaginationOk: paginationDisjoint,
      q5GracefulFallbackOk:
        catalogUnknownSource.status === 200 &&
        catalogUnknownSource.json?.available === true &&
        Array.isArray(catalogUnknownSource.json?.items) &&
        catalogUnknownSource.json.items.length === 0 &&
        liveSourcesInvalidFallback.status < 500 &&
        liveSourcesInvalidFallback.json !== null,
      atomicSlotSwapAndRollbackOk:
        staleCasRejected &&
        swapToBResult === 1 &&
        slotBActivation.matched &&
        rollbackToAResult === 1 &&
        slotARollback.matched &&
        stagingPointerFinal === args.slotA,
      functionalSlotBReadableOk: slotBReadable.ok,
      functionalSlotARollbackReadableOk: slotARollbackReadable.ok,
    };

    const allChecksPassed = Object.values(gates).every(Boolean);

    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      rehearsalEnvironment: args.environmentLabel,
      semanticMode: args.semanticMode,
      semanticCheckStatus,
      ...(semanticCheckReason ? { semanticCheckReason } : {}),
      remoteHostDeploymentStatus: {
        status: "BLOCKED_BY_EXTERNAL_PREREQUISITE",
        target: "OCI_ALWAYS_FREE_LINUX_ARM64",
        reason:
          "No remote Linux/ARM64 OCI host SSH credentials or provisioned DNS endpoint available in local workspace; turnkey systemd/Caddy/deploy/rollback artifacts shipped in deploy/native-node/.",
      },
      baseUrl: args.baseUrl,
      pointerKey: args.pointerKey,
      slots: { slotA: args.slotA, slotB: args.slotB },
      allChecksPassed,
      gates,
      tokenChecks,
      health: {
        live: { status: healthLive.status, durationMs: healthLive.durationMs, body: healthLive.json },
        ready: { status: healthReady.status, durationMs: healthReady.durationMs, body: healthReady.json },
      },
      routes: { ...routeChecks, "/browse": { status: browseRedirect.status, ok: browseRedirectOk } },
      security: {
        ssrfUnsignedStatus: ssrfUnsigned.status,
        ssrfInvalidSigStatus: ssrfInvalidSig.status,
        ssrfSignedLoopbackStatus: ssrfSignedLoopback?.status ?? null,
        ssrfSignedMetadataStatus: ssrfSignedMetadata?.status ?? null,
        ssrfCanaryHits,
        spoofProbeRemaining: [spoofRem1, spoofRem2],
        trustedIpsIsolated: { limit: trustedLimit, secondIpRemaining: trustedRemB },
      },
      catalogAndSemantic: {
        coldSemanticProbe: {
          status: coldSemanticProbe.status,
          durationMs: coldSemanticProbe.durationMs,
          semantic: coldSemanticProbe.json?.semantic ?? null,
        },
        positiveQuery: {
          status: semanticPositive.status,
          durationMs: semanticPositive.durationMs,
          mode: semanticPositive.json?.mode,
          source: semanticPositive.json?.source,
          snapshotId: semanticPositive.json?.snapshotId,
          itemCount: semanticPositive.json?.items?.length ?? 0,
          topTitle: semanticPositive.json?.items?.[0]?.title ?? null,
          semantic: semanticPositive.json?.semantic ?? null,
        },
        abstainQuery: {
          status: semanticAbstain.status,
          durationMs: semanticAbstain.durationMs,
          semantic: semanticAbstain.json?.semantic ?? null,
        },
        quotaAdmission,
        paginationDisjoint,
        q5Fallback: {
          catalogUnknownStatus: catalogUnknownSource.status,
          catalogEmptyReason: catalogUnknownSource.json?.emptyReason ?? null,
          liveSourceStatus: liveSourcesInvalidFallback.status,
        },
      },
      dualSlotSwap: {
        staleCasRejected,
        swapToBLuaResult: swapToBResult,
        slotBActivation,
        slotBReadable,
        rollbackToALuaResult: rollbackToAResult,
        slotARollback,
        slotARollbackReadable,
        prodPointerBefore,
        prodPointerAfter,
        stagingPointerFinal,
      },
    };

    await mkdir(dirname(args.outPath), { recursive: true });
    await writeFile(args.outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ outPath: args.outPath, allChecksPassed, gates }, null, 2));
    if (!allChecksPassed) {
      process.exitCode = 1;
    }
  } finally {
    redis.disconnect();
  }
}

main().catch((err) => {
  console.error("Staging verification failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
