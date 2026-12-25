import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { getGeminiGateway, type AiGatewayFailureReason, type GeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildMetadataEnrichmentPrompt } from "@/server/lib/ai/prompts";
import { normalizeQuery } from "@/server/lib/cache/normalizer";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";
import { SourceError } from "@/server/lib/sources/error";
import { sourceManifestRegistry } from "@/server/lib/sources/manifest-registry";
import { logger } from "@/server/config/logger";

export const CURRENT_ENRICHMENT_VERSION = 1;
const MAX_CANDIDATES = 5;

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
  let unexpected: SourceError | undefined;
  for (const { sourceId, sourceSlug } of mappings) {
    if (!sourceManifestRegistry.has(sourceId) || !sourceManifestRegistry.isSourceEnabled(sourceId)) continue;
    try {
      const { sourceManager } = await import("@/server/lib/sources/source-manager");
      const { loadSourceMetadata } = await import("@/server/lib/sources/content-access");
      const source = await sourceManager.getSource(sourceId);
      const detail = await loadSourceMetadata(source, sourceSlug, { hideNsfw: true });
      if (detail.description?.trim()) return detail;
    } catch (error) {
      const classified = SourceError.classify(error, sourceId, "detail");
      logger.warn("Enrichment source unavailable", { sourceId, canonicalId: id, code: classified.code });
      if (classified.code === "UNKNOWN") unexpected = classified;
    }
  }
  if (unexpected) throw unexpected;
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
  const rpm = boundedInt(options.rpm ?? Number(readRuntimeEnv("YOMIRRA_ENRICHMENT_RPM", process.env.YOMIRRA_ENRICHMENT_RPM)), 3, 5, 4);
  const limit = boundedInt(options.limit ?? 3, 1, MAX_CANDIDATES, 3);
  const load = options.loadMetadata ?? readMappedMetadata;
  const timestamp = () => new Date(now()).toISOString();
  const result = {
    selected: 0, enriched: 0, cached: 0, deferred: 0, failed: 0,
    stopped: null as AiGatewayFailureReason | null,
  };

  // Each claim already moves the row to the back by updating its timestamp.
  // Only source deferrals open replacement slots. A small queue can wrap.
  async function* candidates() {
    const seen = new Set<string>();
    let count = limit;
    while (count > 0) {
      const rows = await store.takePendingEnrichment(CURRENT_ENRICHMENT_VERSION, count, timestamp());
      const fresh = rows.filter(({ canonicalId }) => !seen.has(canonicalId));
      result.selected += fresh.length;
      for (const row of fresh) {
        seen.add(row.canonicalId);
        yield row;
      }
      if (fresh.length < count) break;
      const consumed = result.selected - result.deferred;
      count = Math.min(MAX_CANDIDATES - result.selected, limit - consumed);
    }
  }

  async function beforeUpstreamAttempt() {
    const time = now();
    const slot = Math.max(time, nextSlot.get(gateway) ?? time);
    nextSlot.set(gateway, slot + Math.ceil(60_000 / rpm));
    if (slot > time) await sleep(slot - time);
  }

  for await (const { canonicalId, primaryTitle } of candidates()) {
    try {
      const raw = await load(canonicalId, store);
      if (!raw?.description.trim()) {
        result.deferred++;
        logger.info("Enrichment deferred without public synopsis", { canonicalId });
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
      if (SourceError.isSourceError(error) && (error.code === "UPSTREAM_BLOCKED" || error.code === "SOURCE_DOWN")) {
        result.deferred++;
        logger.warn("Enrichment source unavailable", { canonicalId, code: error.code });
        continue;
      }
      result.failed++;
      logger.warn("Enrichment item failed", { canonicalId, errorType: error instanceof Error ? error.name : "Unknown" });
    }
  }
  return result;
}
