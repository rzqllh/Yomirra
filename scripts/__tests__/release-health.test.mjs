import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEndpoint, checkPwa, checkReaderCoverage, checkRedisBudget } from "../check-release-health.mjs";

const ready = "/api/health";
const stats = { UPSTASH_STATS_BASIC: "fixture", UPSTASH_STATS_DATABASE_ID: "local", UPSTASH_MONTHLY_COMMAND_LIMIT: "1000" };

test("public checks validate the body and distinguish a challenge from an application failure", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ status: "ok" }));
  await checkEndpoint("/api/health/live", 1000);
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url.origin, "https://www.yomirra.web.id");
  assert.equal(options.headers.Authorization, undefined);
  assert.equal(options.redirect, "manual");
  await assert.rejects(checkEndpoint(ready, 2000), /Redis not ready/);
  for (const [response, pattern] of [
    [new Response("edge", { status: 429, headers: { "x-vercel-mitigated": "challenge" } }), /Security Checkpoint/],
    [new Response("page", { headers: { "content-type": "text/html" } }), /expected JSON/],
    [new Response("{", { headers: { "content-type": "application/json" } }), /invalid JSON/],
    [Response.json({ status: "degraded" }, { status: 503 }), /503/],
    [Response.json({ status: "degraded", redis: "ok" }), /invalid health/],
    [Response.json({ status: "ok", redis: "down" }), /Redis not ready/],
  ]) {
    request.mock.mockImplementationOnce(async () => response);
    await assert.rejects(checkEndpoint(ready, 2000), pattern);
  }
  request.mock.mockImplementation(async () => Response.json({ status: "ok", redis: "ok" }));
  await checkEndpoint(ready, 2000);
  await assert.rejects(checkEndpoint(ready, -1), /target/);
});

test("PWA watch checks launch URLs and detects HTML substituted for a worker", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ start_url: "/", scope: "/" }));
  await assert.rejects(checkPwa(), /expected JavaScript/);
  request.mock.mockImplementation(async (url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    if (url.pathname === "/sw.js") {
      assert.equal(options.method, "HEAD");
      return new Response(null, { headers: { "Content-Type": "application/javascript" } });
    }
    return Response.json({ start_url: "/", scope: "/" }, { headers: { "Content-Type": "application/manifest+json" } });
  });
  await checkPwa();
  request.mock.mockImplementationOnce(async () => Response.json({ start_url: "/wrong" }));
  await assert.rejects(checkPwa(), /launch configuration/);
});

test("reader watch never sends a digest and requires meaningful, recent coverage", async t => {
  const sample = { eligible: 2, late: 0, overdue: 0, unverified: 0 };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json(sample));
  await assert.rejects(checkReaderCoverage(""), /OPS_CRON_SECRET/);
  assert.equal(request.mock.callCount(), 0);
  await checkReaderCoverage("fixture");
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url.href, "https://www.yomirra.web.id/api/ops/cron/health-digest");
  assert.equal(options.method ?? "GET", "GET");
  assert.equal(options.headers.Authorization, "Bearer fixture");
  for (const changes of [{ eligible: 0 }, { late: 1, overdue: 1 }, { unverified: 2 }, { overdue: 3 }]) {
    request.mock.mockImplementationOnce(async () => Response.json({ ...sample, ...changes }));
    await assert.rejects(checkReaderCoverage("fixture"), /coverage|eligible/);
  }
});

test("Redis monitoring preserves both quota limits and rejects missing telemetry", async t => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({ total_monthly_requests: 799, daily_net_commands: 49 }));
  await assert.rejects(checkRedisBudget({}), /unconfigured.*UNVERIFIED/);
  await assert.rejects(checkRedisBudget({ UPSTASH_STATS_BASIC: "fixture" }), /unconfigured/);
  assert.equal(request.mock.callCount(), 0);
  await checkRedisBudget(stats);
  for (const [monthly, daily] of [[800, 0], [0, 50], [null, 5]]) {
    request.mock.mockImplementationOnce(async () => Response.json({ total_monthly_requests: monthly, daily_net_commands: daily }));
    await assert.rejects(checkRedisBudget(stats), /exceeded|omitted/);
  }
});
