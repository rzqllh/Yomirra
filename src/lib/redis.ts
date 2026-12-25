import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { Redis } from "@upstash/redis";

export const redis =
  readRuntimeEnv("UPSTASH_REDIS_REST_URL", process.env.UPSTASH_REDIS_REST_URL) && readRuntimeEnv("UPSTASH_REDIS_REST_TOKEN", process.env.UPSTASH_REDIS_REST_TOKEN)
    ? Redis.fromEnv()
    : new Redis({
        url: readRuntimeEnv("UPSTASH_REDIS_REST_URL", process.env.UPSTASH_REDIS_REST_URL) || "https://placeholder.upstash.io",
        token: readRuntimeEnv("UPSTASH_REDIS_REST_TOKEN", process.env.UPSTASH_REDIS_REST_TOKEN) || "placeholder",
      });

export default redis;
