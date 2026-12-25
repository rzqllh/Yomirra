import type { SiteConfigPatch } from "@/server/common/validation/site-config.schema";
import { isRedisConfigured, isRedisReady, redis, ensureRedisReady } from "@/server/lib/cache/redis";
import { logger } from "@/server/config/logger";
import { DEFAULT_SITE_CONFIG, type SiteConfig } from "@/shared/types/site-config";

const SITE_CONFIG_KEY = "yomirra:site:config";

let inMemoryConfig: SiteConfig = { ...DEFAULT_SITE_CONFIG };

export function _resetSiteConfigForTesting(): void {
  inMemoryConfig = { ...DEFAULT_SITE_CONFIG };
}
function parseStoredSiteConfig(raw: string): SiteConfig {
  const parsed = JSON.parse(raw);
  const isTestAnnouncement = parsed.announcement?.message?.trim()?.toLowerCase() === "test bacaan";
  return {
    ...DEFAULT_SITE_CONFIG,
    ...parsed,
    announcement: {
      ...DEFAULT_SITE_CONFIG.announcement,
      ...(parsed.announcement || {}),
      enabled: isTestAnnouncement ? false : (parsed.announcement?.enabled ?? DEFAULT_SITE_CONFIG.announcement.enabled),
    },
    maintenanceMode: {
      ...DEFAULT_SITE_CONFIG.maintenanceMode,
      ...(parsed.maintenanceMode || {}),
    },
    spotlight: {
      ...DEFAULT_SITE_CONFIG.spotlight,
      ...(parsed.spotlight || {}),
    },
    features: {
      ...DEFAULT_SITE_CONFIG.features,
      ...(parsed.features || {}),
    },
  };
}

export async function getDurableSiteConfig(): Promise<SiteConfig> {
  if (isRedisConfigured) {
    await ensureRedisReady();
    const raw = await redis.get(SITE_CONFIG_KEY);
    if (raw) {
      const merged = parseStoredSiteConfig(raw);
      inMemoryConfig = merged;
      return merged;
    }
    inMemoryConfig = { ...DEFAULT_SITE_CONFIG };
    return inMemoryConfig;
  }
  return inMemoryConfig;
}

export async function getSiteConfig(): Promise<SiteConfig> {
  if (isRedisConfigured) {
    if (!isRedisReady()) {
      // Keep public config reads fail-open without blocking on the 2,500 ms readiness deadline.
      // Trigger background readiness attempt without unhandled rejection.
      void ensureRedisReady().catch(() => {});
      return inMemoryConfig;
    }

    try {
      const raw = await redis.get(SITE_CONFIG_KEY);
      if (raw) {
        const merged = parseStoredSiteConfig(raw);
        inMemoryConfig = merged;
        return merged;
      }
      inMemoryConfig = { ...DEFAULT_SITE_CONFIG };
      return inMemoryConfig;
    } catch (err) {
      logger.warn("Failed to get site config from Redis, using fallback", { err });
    }
  }

  return inMemoryConfig;
}

export async function updateSiteConfig(partial: SiteConfigPatch): Promise<SiteConfig> {
  const isProduction = process.env.NODE_ENV === "production";

  if (isProduction && !isRedisConfigured) {
    logger.error("Admin site config mutation rejected: Redis durable storage is required in production");
    throw new Error("Failed to persist site config: durable storage is required in production");
  }

  let current: SiteConfig;
  try {
    current = await getDurableSiteConfig();
  } catch (err) {
    logger.error("Failed to read durable site config from Redis before update", { err });
    throw new Error("Failed to persist site config to durable storage", { cause: err });
  }

  const next: SiteConfig = {
    ...current,
    ...partial,
    announcement: partial.announcement
      ? { ...current.announcement, ...partial.announcement }
      : current.announcement,
    maintenanceMode: partial.maintenanceMode
      ? { ...current.maintenanceMode, ...partial.maintenanceMode }
      : current.maintenanceMode,
    spotlight: partial.spotlight
      ? { ...current.spotlight, ...partial.spotlight }
      : current.spotlight,
    features: partial.features
      ? { ...current.features, ...partial.features }
      : current.features,
    updatedAt: new Date().toISOString(),
  };

  if (isRedisConfigured) {
    try {
      await redis.set(SITE_CONFIG_KEY, JSON.stringify(next));
      inMemoryConfig = next;
    } catch (err) {
      logger.error("Failed to persist site config to Redis", { err });
      throw new Error("Failed to persist site config to durable storage", { cause: err });
    }
  } else {
    // Explicitly scoped development/test memory fallback
    inMemoryConfig = next;
  }

  return next;
}


