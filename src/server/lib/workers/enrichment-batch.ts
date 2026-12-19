import { getGeminiGateway, type AiGatewayFailureReason, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildMetadataEnrichmentPrompt } from "@/server/lib/ai/prompts";
import { normalizeQuery } from "@/server/lib/cache/normalizer";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";
import { sourceManifestRegistry } from "@/server/lib/sources/manifest-registry";
import { logger } from "@/shared/logger";

export const CURRENT_ENRICHMENT_VERSION = 1;

type RawMetadata = { genres: string[]; description: string };

interface EnrichmentBatchOptions {
  store?: CanonicalStore;
  gateway?: GeminiGateway;
  loadMetadata?: (id: string, store: CanonicalStore) => Promise<RawMetadata | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  rpm?: number;
  limit?: number;
}

async function readMappedMetadata(id: string, store: CanonicalStore): Promise<RawMetadata | null> {
  const mappings = await store.listMappings(id);
  for (const { sourceId, sourceSlug } of mappings) {
    if (!sourceManifestRegistry.has(sourceId) || !sourceManifestRegistry.isSourceEnabled(sourceId)) continue;
    try {
      const { sourceManager } = await import("@/server/lib/sources/source-manager");
      const { loadSourceMetadata } = await import("@/server/lib/sources/content-access");
      const source = await sourceManager.getSource(sourceId);
      const detail = await loadSourceMetadata(source, sourceSlug, { hideNsfw: true });
      if (detail.description?.trim()) return detail;
    } catch {
      logger.warn("Enrichment source unavailable", { sourceId, canonicalId: id });
    }
  }
  return null;
}

function boundedInt(value: number, min: number, max: number, fallback: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback;
}

// Reserve slots across batches sharing the gateway. Cache hits never wait.
const nextSlot = new WeakMap<GeminiGateway, number>();

export async function runEnrichmentBatch(options: EnrichmentBatchOptions = {}) {
  const store = options.store ?? getCanonicalStore();
  const gateway = options.gateway ?? getGeminiGateway();
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rpm = boundedInt(options.rpm ?? Number(process.env.YOMIRRA_ENRICHMENT_RPM), 3, 5, 4);
  const limit = boundedInt(options.limit ?? 3, 1, 5, 3);
  const load = options.loadMetadata ?? readMappedMetadata;
  const timestamp = () => new Date(now()).toISOString();
  const rows = await store.takePendingEnrichment(CURRENT_ENRICHMENT_VERSION, limit, timestamp());
  const result = {
    selected: rows.length, enriched: 0, cached: 0, failed: 0,
    stopped: null as AiGatewayFailureReason | null,
  };

  async function beforeUpstreamAttempt() {
    const time = now();
    const slot = Math.max(time, nextSlot.get(gateway) ?? time);
    nextSlot.set(gateway, slot + Math.ceil(60_000 / rpm));
    if (slot > time) await sleep(slot - time);
  }

  for (const { canonicalId, primaryTitle } of rows) {
    try {
      const raw = await load(canonicalId, store);
      if (!raw?.description.trim()) {
        result.failed++;
        logger.warn("Enrichment missing public synopsis", { canonicalId });
        continue;
      }
      const prompt = buildMetadataEnrichmentPrompt({
        canonicalId, title: primaryTitle, genres: raw.genres, synopsis: raw.description,
        enrichmentVersion: CURRENT_ENRICHMENT_VERSION,
      });
      const response = await gateway.generate({
        ...prompt, taskType: "metadata_enrichment", clientId: "cron:enrich-batch", beforeUpstreamAttempt,
      });
      if (!response.ok) {
        result.failed++;
        logger.warn("Enrichment deferred", { canonicalId, reason: response.reason });
        if (response.reason === "invalid_output" || response.reason === "timeout") continue;
        result.stopped = response.reason;
        break;
      }
      if (response.source === "cache") result.cached++;
      const tags = response.data.vibeTags.map((tag) => normalizeQuery(tag).replaceAll(" ", "-"));
      const vibeTags = [...new Set(tags.filter((tag) => tag && tag.length <= 48))];
      if (!vibeTags.length) {
        result.failed++;
        logger.warn("Enrichment rejected empty tags", { canonicalId });
        continue;
      }
      const updated = await store.saveEnrichment(canonicalId, {
        ...response.data, vibeTags, enrichmentVersion: CURRENT_ENRICHMENT_VERSION, enrichedAt: timestamp(),
      });
      if (updated) result.enriched++;
    } catch (error) {
      result.failed++;
      logger.warn("Enrichment item failed", { canonicalId, errorType: error instanceof Error ? error.name : "Unknown" });
    }
  }
  return result;
}
