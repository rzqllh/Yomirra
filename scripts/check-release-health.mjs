import { pathToFileURL } from "node:url";

const PRODUCTION_ORIGIN = "https://www.yomirra.web.id";
const TIMEOUT_MS = 6_000;

async function readPublicResponse(path, { authorization, method = "GET", accept = "application/json" } = {}) {
  const response = await fetch(new URL(path, PRODUCTION_ORIGIN), {
    method,
    headers: { Accept: accept, ...(authorization && { Authorization: authorization }) },
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw new Error(`${path} network failure or timeout`);
  });
  const status = `${path} HTTP ${response.status}`;
  if (response.headers.get("x-vercel-mitigated") === "challenge") {
    throw new Error(`${status} Vercel Security Checkpoint blocked the monitor`);
  }
  if (response.status !== 200) throw new Error(status);
  return response;
}

async function readJson(path, authorization) {
  const response = await readPublicResponse(path, { authorization, accept: "application/json, application/manifest+json" });
  if (!/^application\/(?:manifest\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error(`${path} expected JSON, check the edge response`);
  }
  return response.json().catch(() => { throw new Error(`${path} invalid JSON`); });
}

export async function checkPwa() {
  const manifest = await readJson("/manifest.webmanifest");
  if (manifest?.start_url !== "/" || manifest.scope !== "/") throw new Error("Invalid PWA launch configuration");
  const worker = await readPublicResponse("/sw.js", { method: "HEAD", accept: "*/*" });
  if (!/^(?:application|text)\/javascript(?:\s*;|$)/i.test(worker.headers.get("content-type") ?? "")) {
    throw new Error("/sw.js expected JavaScript, check the edge response");
  }
  console.log("PWA manifest and worker headers OK");
}

export async function checkEndpoint(path, targetMs) {
  const start = performance.now();
  const data = await readJson(path);
  const elapsedMs = Math.round(performance.now() - start);
  if (data?.status !== "ok") throw new Error(`${path} invalid health status`);
  if (path === "/api/health") {
    if (!["ok", "slow"].includes(data.redis)) throw new Error(`${path} Redis not ready`);
    if (data.redis === "slow") console.warn("::warning::Redis PING exceeded 1 second");
  }
  if (elapsedMs > targetMs) {
    throw new Error(`${path} HTTP 200 in ${elapsedMs} ms (target ${targetMs} ms)`);
  }
  console.log(`${path} HTTP 200 in ${elapsedMs} ms`);
}

export async function checkReaderCoverage(secret) {
  if (!secret) throw new Error("Reader monitoring requires OPS_CRON_SECRET");
  const data = await readJson("/api/ops/cron/health-digest", `Bearer ${secret}`);
  const { eligible, late, overdue, unverified } = data ?? {};
  if (!Number.isSafeInteger(eligible) || eligible <= 0 ||
      ![late, overdue, unverified].every(n => Number.isSafeInteger(n) && n >= 0 && n <= eligible) ||
      overdue > late) throw new Error("Missing or invalid reader coverage");
  const summary = `${eligible} eligible sources, ${late} probes older than 6h, ${overdue} missing or older than 12h, ${unverified} without decoded images in 12h`;
  if (overdue || unverified === eligible) throw new Error(summary);
  console.log((late || unverified ? "::warning::" : "") + summary);
}

export async function checkRedisBudget(env) {
  const { UPSTASH_STATS_BASIC, UPSTASH_STATS_DATABASE_ID, UPSTASH_MONTHLY_COMMAND_LIMIT } = env;
  if (!UPSTASH_STATS_BASIC || !UPSTASH_STATS_DATABASE_ID || !UPSTASH_MONTHLY_COMMAND_LIMIT) {
    throw new Error("Redis command monitoring is unconfigured. Budget UNVERIFIED. Check UPSTASH_STATS_BASIC, UPSTASH_STATS_DATABASE_ID and UPSTASH_MONTHLY_COMMAND_LIMIT.");
  }

  const limit = Number(UPSTASH_MONTHLY_COMMAND_LIMIT);
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("Invalid Redis command budget");
  const id = encodeURIComponent(UPSTASH_STATS_DATABASE_ID);
  const response = await fetch(`https://api.upstash.com/v2/redis/stats/${id}`, {
    headers: { Authorization: `Basic ${UPSTASH_STATS_BASIC}` },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    throw new Error("Upstash stats request failed");
  });
  if (!response.ok) throw new Error(`Upstash stats HTTP ${response.status}`);
  const { total_monthly_requests: monthly, daily_net_commands: daily } = await response.json()
    .catch(() => { throw new Error("Invalid Upstash stats response"); });
  if (![monthly, daily].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error("Upstash stats omitted command counts");
  }
  console.log(`Redis requests this month ${monthly}/${limit}. Commands today ${daily}.`);
  if (monthly / limit >= 0.8 || daily / limit >= 0.05) {
    throw new Error("Redis exceeded 80% of monthly budget or 5% of monthly budget today");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = await Promise.allSettled([
    checkEndpoint("/api/health/live", 1_000),
    checkEndpoint("/api/health", 2_000),
    checkPwa(),
    checkRedisBudget(process.env),
    checkReaderCoverage(process.env.OPS_CRON_SECRET),
  ]);
  for (const check of checks) {
    if (check.status === "rejected") {
      console.error(check.reason.message);
      process.exitCode = 1;
    }
  }
}
