import Redis from "ioredis";
import { redisKeyNamespace } from "../src/server/lib/cache/redis-key-scope";
import { test } from "./fixtures";

/** Install expiring fixtures on a disposable local Redis only. Never overwrite an existing key. */
export async function withIsolatedRedis(
  baseURL: string | undefined, run: (seed: (key: string, data: unknown) => Promise<void>) => Promise<void>,
) {
  const url = process.env.REDIS_URL;
  const local = ["localhost", "127.0.0.1"];
  const redis = url ? new URL(url) : undefined;
  // The explicit opt-in is still mandatory. Only the disposable Actions service
  // may use the non-loopback service alias; never accept a remote Redis host.
  const ciService = process.env.CI === "true" && process.env.E2E_PRODUCTION_BUILD === "1"
    && redis?.hostname === "redis" && redis.protocol === "redis:" && redis.port === "6379"
    && !redis.username && !redis.password && (redis.pathname === "" || redis.pathname === "/");
  test.skip(process.env.E2E_ISOLATED_REDIS !== "1" || !baseURL || !local.includes(new URL(baseURL).hostname)
    || !redis || (!local.includes(redis.hostname) && !ciService), "Requires isolated Redis and a local app server");
  const client = new Redis(url!, { keyPrefix: redisKeyNamespace, maxRetriesPerRequest: 1, connectTimeout: 2000 });
  const created: string[] = [];
  try {
    await run(async (key, data) => {
      if (await client.set(key, JSON.stringify(data), "EX", 240, "NX") !== "OK") {
        throw new Error("Fixture key already in use: " + key);
      }
      created.push(key);
    });
  } finally {
    try {
      if (created.length) await client.del(...created);
    } finally {
      client.disconnect();
    }
  }
}
