import { ensureRedisReady, isRedisCommandAllowed, isRedisConfigured, redis } from "@/server/lib/cache/redis";
import { logger } from "@/shared/logger";

export const CRON_SLOT_HEADER = "x-ops-schedule-slot";
export const SLOT_INFLIGHT_TTL_SECONDS = 5 * 60; // 5 minutes while executing
export const SLOT_DONE_TTL_SECONDS = 24 * 60 * 60; // 24 hours after successful delivery

const SLOT_KEY_PREFIX = "yomirra:ops:cron-slot:";
const SLOT_PATTERN = /^[a-zA-Z0-9:_-]{1,120}$/;

const RELEASE_SLOT_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const EXTEND_SLOT_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  redis.call("SETEX", KEYS[1], tonumber(ARGV[2]), ARGV[1])
  return 1
else
  return 0
end
`;

export function normalizeScheduleSlot(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !SLOT_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export type CronSlotResult =
  | { skipped: true; ok: true; reason: "duplicate_slot"; slot: string }
  | { skipped: false; ok: boolean; slot: string | null };

/**
 * Atomic Redis-backed slot idempotency guard for scheduled cron triggers.
 * - `manual:*` slots bypass deduplication so workflow_dispatch runs always execute.
 * - Fails open with a warning log if Redis is unavailable or circuit-open.
 * - Releases the token-owned lock when work fails/throws so legitimate retries can run.
 */
export async function runWithCronSlot(
  jobName: "health-digest" | "daily-digest" | "enrich-batch" | "micro-shelves",
  rawSlot: string | null | undefined,
  work: () => Promise<boolean>,
): Promise<CronSlotResult> {
  const slot = normalizeScheduleSlot(rawSlot);
  if (!slot || slot.startsWith("manual:")) {
    return { skipped: false, ok: await work(), slot };
  }

  if (!isRedisConfigured || !isRedisCommandAllowed()) {
    logger.warn("Cron slot idempotency bypassed: Redis unavailable", { jobName, slot });
    return { skipped: false, ok: await work(), slot };
  }

  const key = `${SLOT_KEY_PREFIX}${jobName}:${slot}`;
  const token =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;

  try {
    await ensureRedisReady?.();
    const acquired = await redis.set(key, token, "EX", SLOT_INFLIGHT_TTL_SECONDS, "NX");
    if (acquired !== "OK") {
      logger.info("Skipping duplicate cron schedule slot", { jobName, slot });
      return { skipped: true, ok: true, reason: "duplicate_slot", slot };
    }
  } catch (error) {
    logger.warn("Cron slot lock acquisition failed; failing open", {
      jobName,
      slot,
      error: error instanceof Error ? error.message : String(error),
    });
    return { skipped: false, ok: await work(), slot };
  }

  let succeeded = false;
  try {
    succeeded = await work();
    if (succeeded) {
      await redis
        .eval(EXTEND_SLOT_LUA, 1, key, token, SLOT_DONE_TTL_SECONDS)
        .catch((error) => {
          logger.warn("Failed to extend cron slot TTL after success", {
            jobName,
            slot,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }
    return { skipped: false, ok: succeeded, slot };
  } finally {
    if (!succeeded) {
      await redis.eval(RELEASE_SLOT_LUA, 1, key, token).catch((error) => {
        logger.warn("Failed to release cron slot lock after failure", {
          jobName,
          slot,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }
}
