#!/usr/bin/env node
/**
 * Linux cgroup v2 workload verifier for a running `next start` service.
 * Drives staging-safe read traffic, then reads the service cgroup counters
 * (memory.max, memory.peak, memory.events oom/oom_kill). Reads only; never
 * touches the production catalog pointer and never logs credentials.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";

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
    return (await readFile(`${dir}/${name}`, "utf8")).trim();
  } catch {
    return null;
  }
}

function parseEvents(text) {
  const events = {};
  for (const line of (text ?? "").split("\n")) {
    const [key, value] = line.trim().split(/\s+/);
    if (key) events[key] = Number(value);
  }
  return events;
}

async function probeRoute(baseUrl, route, requestHeaders) {
  const t0 = performance.now();
  let status = 0;
  let body = "";
  try {
    const res = await fetch(`${baseUrl}${route}`, { headers: requestHeaders });
    status = res.status;
    const buf = Buffer.from(await res.arrayBuffer());
    if (status !== 200) body = buf.toString("utf8").slice(0, 300);
  } catch (err) {
    status = -1;
    body = err instanceof Error ? err.message.slice(0, 300) : "fetch-error";
  }
  const ms = performance.now() - t0;
  return { status, ms, body };
}

async function main() {
  const args = parseArgs(process.argv);
  let ipCounter = 0;
  const headers = () => ({
    "x-real-ip": `198.51.100.${(ipCounter++ % 250) + 1}`,
    "x-forwarded-for": `198.51.100.${(ipCounter % 250) + 1}`,
    "x-yomirra-proxy-secret": args.proxySecret,
  });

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
        const { status, ms, body } = await probeRoute(args.baseUrl, route, headers());
        const roundedMs = Number(ms.toFixed(1));
        warmup.results.push(
          status === 200
            ? { attempt, route, status, ms: roundedMs }
            : { attempt, route, status, ms: roundedMs, body },
        );
        if (status !== 200) attemptOk = false;
      }
      if (attemptOk) break;
      if (attempt < maxWarmupAttempts) await sleep(500);
    }
  }

  const results = [];
  const failures = [];
  const latencies = [];
  const queue = [];
  let seq = 0;
  for (let r = 0; r < args.rounds; r += 1) for (const route of routes) queue.push(route);

  async function worker() {
    while (queue.length) {
      const route = queue.shift();
      const order = seq++;
      const { status, ms, body } = await probeRoute(args.baseUrl, route, headers());
      latencies.push(ms);
      results.push({ route, status, order });
      if (status !== 200) failures.push({ route, status, order, ms: Number(ms.toFixed(1)), body });
    }
  }
  if (healthy) await Promise.all(Array.from({ length: args.concurrency }, worker));

  const byRoute = {};
  for (const { route, status } of results) {
    byRoute[route] ??= { total: 0, ok: 0, statuses: {} };
    byRoute[route].total += 1;
    if (status === 200) byRoute[route].ok += 1;
    byRoute[route].statuses[status] = (byRoute[route].statuses[status] ?? 0) + 1;
  }
  const allRoutesOk = healthy && results.length > 0 && results.every((r) => r.status === 200);
  const firstRoundSize = routes.length;
  const failuresAfterFirstRound = failures.filter((f) => f.order >= firstRoundSize).length;

  latencies.sort((a, b) => a - b);
  const pct = (p) => (latencies.length ? Number(latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))].toFixed(1)) : null);

  const memoryMaxRaw = await readCgroupFile(args.cgroupDir, "memory.max");
  const memoryPeakRaw = await readCgroupFile(args.cgroupDir, "memory.peak");
  const memoryCurrentRaw = await readCgroupFile(args.cgroupDir, "memory.current");
  const swapMaxRaw = await readCgroupFile(args.cgroupDir, "memory.swap.max");
  const events = parseEvents(await readCgroupFile(args.cgroupDir, "memory.events"));
  const memoryMax = memoryMaxRaw === null || memoryMaxRaw === "max" ? null : Number(memoryMaxRaw);
  const memoryPeak = memoryPeakRaw === null ? null : Number(memoryPeakRaw);
  const MiB = (n) => (n === null || Number.isNaN(n) ? null : Number((n / 1048576).toFixed(2)));

  const fsType = (() => {
    try {
      return execFileSync("stat", ["-f", "-c", "%T", "/sys/fs/cgroup"], { encoding: "utf8" }).trim();
    } catch {
      return null;
    }
  })();

  const gates = {
    cgroupV2: fsType === "cgroup2fs",
    memoryMaxEnforced: args.expectMemoryMaxBytes > 0 && memoryMax === args.expectMemoryMaxBytes,
    serverHealthy: healthy,
    allRequestsHttp200: allRoutesOk,
    noOomEvents: (events.oom ?? 0) === 0 && (events.oom_kill ?? 0) === 0,
    peakBelowLimit: memoryPeak !== null && memoryMax !== null && memoryPeak < memoryMax,
  };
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
      memoryMaxBytes: memoryMax,
      memoryMaxMiB: MiB(memoryMax),
      memoryPeakMiB: MiB(memoryPeak),
      memoryCurrentMiB: MiB(memoryCurrentRaw === null ? null : Number(memoryCurrentRaw)),
      memorySwapMax: swapMaxRaw,
      events,
    },
    warmup,
    workload: {
      startupMs,
      rounds: args.rounds,
      concurrency: args.concurrency,
      requests: results.length,
      latencyMs: { p50: pct(0.5), p95: pct(0.95), max: latencies.length ? Number(latencies[latencies.length - 1].toFixed(1)) : null },
      byRoute,
      failures,
      failuresAfterFirstRound,
    },
    gates,
    allGatesPassed: Object.values(gates).every(Boolean),
  };
  await mkdir(dirname(args.outPath), { recursive: true });
  await writeFile(args.outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ gates, cgroup: report.cgroup, warmup, requests: results.length }, null, 2));
  if (!report.allGatesPassed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
