#!/usr/bin/env node
/**
 * Linux cgroup v2 workload verifier for a running `next start` service.
 * Drives staging-safe read traffic, validates route payload contracts, then
 * reads the service cgroup counters (memory.max, memory.peak, memory.current,
 * memory.swap.max, memory.events). Fail-closed on missing/unreadable counters
 * or semantic/HTML payload errors. Reads only; never touches production pointers.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const HTML_ROUTES = new Set(["/", "/popular", "/library", "/search", "/sources"]);
const HTML_ERROR_MARKERS = [
  "Application error: a server-side exception",
  "NEXT_HTTP_ERROR_FALLBACK;500",
  "NEXT_HTTP_ERROR_FALLBACK;404",
];
const SNAPSHOT_RE = /^[0-9a-f]{64}$/;

function parseArgs(argv) {
  const out = {
    baseUrl: "http://127.0.0.1:3000",
    cgroupDir: "",
    expectMemoryMaxBytes: 0,
    rounds: 12,
    concurrency: 4,
    proxySecret: process.env.TRUSTED_PROXY_SECRET || "",
    outPath: "cgroup-workload.json",
  };
  for (let i = 2; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (v === undefined) throw new Error(`Missing value for ${k}`);
    if (k === "--base-url") out.baseUrl = v.replace(/\/+$/, "");
    else if (k === "--cgroup-dir") out.cgroupDir = v;
    else if (k === "--expect-memory-max-bytes") out.expectMemoryMaxBytes = Number(v);
    else if (k === "--rounds") out.rounds = Number(v);
    else if (k === "--concurrency") out.concurrency = Number(v);
    else if (k === "--out") out.outPath = v;
    else throw new Error(`Unknown argument: ${k}`);
  }
  if (!out.cgroupDir) throw new Error("--cgroup-dir is required");
  if (!out.proxySecret) throw new Error("TRUSTED_PROXY_SECRET is required");
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readCgroupFile(dir, name) {
  try {
    return (await readFile(join(dir, name), "utf8")).trim();
  } catch {
    return null;
  }
}

export function parseStrictNonNegInt(raw) {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export function parseEvents(text) {
  if (text === null || text === undefined || typeof text !== "string") return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const events = {};
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length !== 2 || !parts[0]) return null;
    const key = parts[0];
    if (key === "__proto__" || key === "constructor" || key === "prototype") return null;
    const value = parseStrictNonNegInt(parts[1]);
    if (value === null) return null;
    events[key] = value;
  }
  return events;
}

export function validateRoutePayload(route, status, text) {
  if (status !== 200) {
    return { ok: false, reason: `HTTP_${status}` };
  }
  if (typeof text !== "string") {
    return { ok: false, reason: "non-string-body" };
  }

  let url;
  try {
    url = new URL(route, "http://127.0.0.1");
  } catch {
    return { ok: false, reason: "invalid-route-url" };
  }

  const pathname = url.pathname;

  if (pathname === "/api/health/live") {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    if (!json || typeof json !== "object" || Array.isArray(json) || json.status !== "ok") {
      return { ok: false, reason: "health-live-not-ok" };
    }
    return { ok: true, reason: null };
  }

  if (pathname === "/api/health") {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    if (
      !json ||
      typeof json !== "object" ||
      Array.isArray(json) ||
      json.status !== "ok" ||
      json.redis !== "ok"
    ) {
      return { ok: false, reason: "health-not-ready" };
    }
    return { ok: true, reason: null };
  }

  if (pathname === "/manifest.webmanifest") {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    if (
      !json ||
      typeof json !== "object" ||
      Array.isArray(json) ||
      typeof json.name !== "string" ||
      json.name.trim().length === 0 ||
      typeof json.start_url !== "string" ||
      json.start_url.trim().length === 0
    ) {
      return { ok: false, reason: "manifest-invalid" };
    }
    return { ok: true, reason: null };
  }

  if (pathname === "/api/catalog/query") {
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, reason: "invalid-json" };
    }
    if (
      !json ||
      typeof json !== "object" ||
      Array.isArray(json) ||
      json.mode !== "active" ||
      json.enabled !== true ||
      json.available !== true ||
      json.source !== "turso-v3" ||
      typeof json.snapshotId !== "string" ||
      !SNAPSHOT_RE.test(json.snapshotId) ||
      !Array.isArray(json.items)
    ) {
      return { ok: false, reason: "catalog-envelope-invalid" };
    }
    const validItems = json.items.every(
      (it) =>
        it &&
        typeof it === "object" &&
        typeof it.workId === "string" &&
        it.workId.length > 0 &&
        typeof it.title === "string" &&
        it.isNsfw === false,
    );
    if (!validItems) {
      return { ok: false, reason: "catalog-item-invalid" };
    }

    const rawQ = url.searchParams.get("q");
    const hasNoQ = !url.searchParams.has("q") || rawQ === "";
    const isSoloLevelingQ = rawQ === "solo leveling";
    const semanticApplied = json.semantic?.applied === true;
    if ((hasNoQ || isSoloLevelingQ || semanticApplied) && json.items.length === 0) {
      return { ok: false, reason: "catalog-items-empty" };
    }

    if (url.searchParams.get("onlyAvailable") === "true") {
      const allReadable =
        json.items.length > 0 &&
        json.items.every(
          (it) =>
            it.isAvailable === true &&
            Array.isArray(it.bindings) &&
            it.bindings.length > 0 &&
            it.primaryBinding !== null &&
            it.primaryBinding !== undefined,
        );
      if (!allReadable) {
        return { ok: false, reason: "catalog-only-available-invalid" };
      }
    }

    return { ok: true, reason: null };
  }

  if (HTML_ROUTES.has(pathname)) {
    if (text.length <= 500) {
      return { ok: false, reason: "html-too-short" };
    }
    if (!/<!doctype html|<html/i.test(text)) {
      return { ok: false, reason: "html-marker-missing" };
    }
    for (const marker of HTML_ERROR_MARKERS) {
      if (text.includes(marker)) {
        return { ok: false, reason: `html-error-marker:${marker}` };
      }
    }
    return { ok: true, reason: null };
  }

  return { ok: false, reason: `unrecognized-route:${pathname}` };
}

export function evaluateCgroupSnapshot({
  fsType,
  expectMemoryMaxBytes,
  memoryMaxRaw,
  memoryPeakRaw,
  memoryCurrentRaw,
  swapMaxRaw,
  eventsText,
  healthy,
  allRoutesOk,
  allPayloadsValid,
}) {
  const trimRaw = (value) => (typeof value === "string" ? value.trim() : value);
  const memoryMax = parseStrictNonNegInt(trimRaw(memoryMaxRaw));
  const memoryPeak = parseStrictNonNegInt(trimRaw(memoryPeakRaw));
  const memoryCurrent = parseStrictNonNegInt(trimRaw(memoryCurrentRaw));
  const swapMax = typeof swapMaxRaw === "string" ? swapMaxRaw.trim() : null;
  const events = parseEvents(eventsText);

  const cgroupCountersReadable =
    memoryMax !== null &&
    memoryPeak !== null &&
    memoryCurrent !== null &&
    swapMax === "0" &&
    events !== null &&
    Number.isSafeInteger(events.max) &&
    Number.isSafeInteger(events.oom) &&
    Number.isSafeInteger(events.oom_kill) &&
    (events.oom_group_kill === undefined || Number.isSafeInteger(events.oom_group_kill));

  const noOomEvents =
    events !== null &&
    Number.isSafeInteger(events.oom) &&
    events.oom === 0 &&
    Number.isSafeInteger(events.oom_kill) &&
    events.oom_kill === 0 &&
    (events.oom_group_kill === undefined || events.oom_group_kill === 0);

  const peakBelowLimit = memoryPeak !== null && memoryMax !== null && memoryPeak < memoryMax;

  const gates = {
    cgroupV2: fsType === "cgroup2fs",
    cgroupCountersReadable,
    memoryMaxEnforced:
      Number.isSafeInteger(expectMemoryMaxBytes) &&
      expectMemoryMaxBytes > 0 &&
      memoryMax === expectMemoryMaxBytes,
    serverHealthy: Boolean(healthy),
    allRequestsHttp200: Boolean(allRoutesOk),
    allPayloadsValid: Boolean(allPayloadsValid),
    noOomEvents,
    peakBelowLimit,
  };

  return {
    memoryMax,
    memoryPeak,
    memoryCurrent,
    swapMax,
    events,
    gates,
    allGatesPassed: Object.values(gates).every(Boolean),
  };
}

async function probeRoute(baseUrl, route, requestHeaders) {
  const t0 = performance.now();
  let status = 0;
  let bodyPreview = "";
  let payloadValidation = { ok: false, reason: "not-run" };
  try {
    const res = await fetch(`${baseUrl}${route}`, { headers: requestHeaders });
    status = res.status;
    const text = await res.text();
    bodyPreview = text.slice(0, 300);
    payloadValidation = validateRoutePayload(route, status, text);
  } catch (err) {
    status = -1;
    bodyPreview = (err instanceof Error ? err.message : "fetch-error").slice(0, 300);
    payloadValidation = { ok: false, reason: bodyPreview };
  }
  const ms = performance.now() - t0;
  return { status, ms, body: bodyPreview, payloadValidation };
}

async function main() {
  const args = parseArgs(process.argv);
  let ipCounter = 0;
  const headers = () => {
    const octet = (ipCounter++ % 250) + 1;
    const ip = `198.51.100.${octet}`;
    return {
      "x-real-ip": ip,
      "x-forwarded-for": ip,
      "x-yomirra-proxy-secret": args.proxySecret,
    };
  };

  const routes = [
    "/",
    "/popular",
    "/library",
    "/search",
    "/sources",
    "/manifest.webmanifest",
    "/api/health/live",
    "/api/health",
    "/api/catalog/query?page=1&pageSize=6&sort=popular",
    "/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true",
    "/api/catalog/query?page=2&pageSize=6&sort=popular",
    "/api/catalog/query?q=solo%20leveling&pageSize=10",
    "/api/catalog/query?q=fantasy%20academy%20magic&pageSize=5",
  ];

  const started = performance.now();
  let healthy = false;
  while (performance.now() - started < 120_000) {
    try {
      const res = await fetch(`${args.baseUrl}/api/health/live`);
      if (res.status === 200) {
        healthy = true;
        break;
      }
    } catch {
      /* server still booting */
    }
    await sleep(1000);
  }
  const startupMs = Number((performance.now() - started).toFixed(0));

  const warmupRoutes = ["/", "/api/catalog/query?page=1&pageSize=6&sort=popular"];
  const warmup = { attempts: 0, results: [] };
  if (healthy) {
    const maxWarmupAttempts = 2;
    for (let attempt = 1; attempt <= maxWarmupAttempts; attempt += 1) {
      warmup.attempts = attempt;
      let attemptOk = true;
      for (const route of warmupRoutes) {
        const { status, ms, body, payloadValidation } = await probeRoute(args.baseUrl, route, headers());
        const roundedMs = Number(ms.toFixed(1));
        warmup.results.push(
          status === 200 && payloadValidation.ok
            ? { attempt, route, status, ms: roundedMs }
            : { attempt, route, status, ms: roundedMs, reason: payloadValidation.reason, body },
        );
        if (status !== 200 || !payloadValidation.ok) attemptOk = false;
      }
      if (attemptOk) break;
      if (attempt < maxWarmupAttempts) await sleep(500);
    }
  }

  const results = [];
  const failures = [];
  const payloadFailures = [];
  const latencies = [];
  const queue = [];
  let seq = 0;
  for (let r = 0; r < args.rounds; r += 1) for (const route of routes) queue.push(route);

  async function worker() {
    while (queue.length) {
      const route = queue.shift();
      const order = seq++;
      const { status, ms, body, payloadValidation } = await probeRoute(args.baseUrl, route, headers());
      latencies.push(ms);
      results.push({ route, status, order, payloadOk: payloadValidation.ok });
      if (status !== 200) {
        failures.push({ route, status, order, ms: Number(ms.toFixed(1)), body });
      } else if (!payloadValidation.ok) {
        payloadFailures.push({
          route,
          status,
          order,
          ms: Number(ms.toFixed(1)),
          reason: payloadValidation.reason,
          preview: body,
        });
      }
    }
  }
  if (healthy) await Promise.all(Array.from({ length: args.concurrency }, worker));

  const byRoute = {};
  for (const { route, status, payloadOk } of results) {
    byRoute[route] ??= { total: 0, ok: 0, payloadOk: 0, statuses: {} };
    byRoute[route].total += 1;
    if (status === 200) byRoute[route].ok += 1;
    if (status === 200 && payloadOk) byRoute[route].payloadOk += 1;
    byRoute[route].statuses[status] = (byRoute[route].statuses[status] ?? 0) + 1;
  }
  const allRoutesOk = healthy && results.length > 0 && results.every((r) => r.status === 200);
  const allPayloadsValid =
    healthy && results.length > 0 && allRoutesOk && payloadFailures.length === 0;
  const firstRoundSize = routes.length;
  const failuresAfterFirstRound = failures.filter((f) => f.order >= firstRoundSize).length;

  latencies.sort((a, b) => a - b);
  const pct = (p) =>
    latencies.length
      ? Number(latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))].toFixed(1))
      : null;

  const memoryMaxRaw = await readCgroupFile(args.cgroupDir, "memory.max");
  const memoryPeakRaw = await readCgroupFile(args.cgroupDir, "memory.peak");
  const memoryCurrentRaw = await readCgroupFile(args.cgroupDir, "memory.current");
  const swapMaxRaw = await readCgroupFile(args.cgroupDir, "memory.swap.max");
  const eventsText = await readCgroupFile(args.cgroupDir, "memory.events");

  const fsType = (() => {
    try {
      return execFileSync("stat", ["-f", "-c", "%T", args.cgroupDir], { encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  })();

  const evaluated = evaluateCgroupSnapshot({
    fsType,
    expectMemoryMaxBytes: args.expectMemoryMaxBytes,
    memoryMaxRaw,
    memoryPeakRaw,
    memoryCurrentRaw,
    swapMaxRaw,
    eventsText,
    healthy,
    allRoutesOk,
    allPayloadsValid,
  });

  const MiB = (n) => (n === null || !Number.isFinite(n) ? null : Number((n / 1048576).toFixed(2)));

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    kind: "LINUX_CGROUP_V2_WORKLOAD_VALIDATION",
    host: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      kernel: (() => {
        try {
          return execFileSync("uname", ["-sr"], { encoding: "utf8" }).trim();
        } catch {
          return null;
        }
      })(),
      cgroupFsType: fsType,
    },
    cgroup: {
      dir: args.cgroupDir,
      memoryMaxBytes: evaluated.memoryMax,
      memoryMaxMiB: MiB(evaluated.memoryMax),
      memoryPeakBytes: evaluated.memoryPeak,
      memoryPeakMiB: MiB(evaluated.memoryPeak),
      memoryCurrentBytes: evaluated.memoryCurrent,
      memoryCurrentMiB: MiB(evaluated.memoryCurrent),
      memorySwapMax: evaluated.swapMax,
      events: evaluated.events,
    },
    warmup,
    workload: {
      startupMs,
      rounds: args.rounds,
      concurrency: args.concurrency,
      requests: results.length,
      latencyMs: {
        p50: pct(0.5),
        p95: pct(0.95),
        max: latencies.length ? Number(latencies[latencies.length - 1].toFixed(1)) : null,
      },
      byRoute,
      failures,
      payloadFailures,
      failuresAfterFirstRound,
    },
    gates: evaluated.gates,
    allGatesPassed: evaluated.allGatesPassed,
  };
  await mkdir(dirname(args.outPath), { recursive: true });
  await writeFile(args.outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(
    JSON.stringify(
      {
        gates: evaluated.gates,
        allGatesPassed: evaluated.allGatesPassed,
        cgroup: report.cgroup,
        warmup,
        requests: results.length,
        payloadFailuresCount: payloadFailures.length,
      },
      null,
      2,
    ),
  );
  if (!report.allGatesPassed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
