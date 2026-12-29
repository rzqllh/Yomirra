import {
  ensureRedisReady,
  isRedisCommandAllowed,
  isRedisConfigured,
  redis,
} from "@/server/lib/cache/redis";
import {
  OPTIONAL_SERVICE_CAPS,
  optionalServiceKey,
  type OptionalService,
} from "@/server/lib/cache/optional-service-budget";
import { getUnifiedCatalogMode } from "@/server/lib/catalog/shadow-comparator";
import {
  CATALOG_DAILY_CAP,
  catalogBudgetKey,
} from "@/server/lib/metadata/catalog-budget";
import {
  CATALOG_POINTER_KEY,
  catalogSlots,
  resolveCatalogPointerKey,
} from "@/server/lib/metadata/catalog-slots.mjs";
import {
  CLOUDFLARE_FREE_DAILY_NEURONS,
  SEMANTIC_CIRCUIT_REDIS_KEY,
  isSemanticDiscoveryEnabled,
  resolveSemanticDailyNeuronBudget,
  resolveSemanticModelConfig,
  semanticNeuronsRedisKey,
  type SemanticProvider,
} from "@/server/lib/search/semantic-model";
import type { UnifiedCatalogMode } from "@/shared/catalog/discovery-adapter";
import { formatWibTime } from "./message-format";

const LEGACY_OPTIONAL_SERVICES: readonly OptionalService[] = [
  "mangabaka",
  "gemini",
  "mangaupdates",
  "sqs",
];

const OPTIONAL_SERVICE_LABELS: Readonly<Record<OptionalService, string>> = {
  mangabaka: "MangaBaka API (legacy)",
  gemini: "Gemini (legacy)",
  mangaupdates: "MangaUpdates API (legacy)",
  sqs: "SQS cache bersama",
};

export type ActivePointerState =
  | "null-default-a"
  | "slot-a"
  | "slot-b"
  | "unknown-pinned"
  | "unverified";

export interface OpsCatalogStackState {
  mode: UnifiedCatalogMode;
  configured: boolean;
  dualOrigin: boolean;
  pointerEnabled: boolean;
  primaryNamespace: string | null;
  standbyNamespace: string | null;
  primarySnapshotShort: string | null;
  standbySnapshotShort: string | null;
  activePointerState: ActivePointerState;
  pinnedSnapshotShort: string | null;
  admissionUsed: number | null;
  admissionCap: number;
}

export interface OpsAiStackState {
  enabled: boolean;
  provider: SemanticProvider;
  modelId: string;
  neuronsUsed: number | null;
  dailyBudget: number;
  freeCap: number;
  circuitState: "normal" | "open" | "unverified";
  circuitReason: string | null;
  circuitRemainingSec: number;
}

export interface OpsOptionalLegacyState {
  service: OptionalService;
  label: string;
  used: number;
  cap: number;
}

export interface OpsStackSnapshot {
  redisAvailable: boolean;
  catalog: OpsCatalogStackState;
  ai: OpsAiStackState;
  optionalLegacy: OpsOptionalLegacyState[];
}

function shortSnapshot(snapshot: string | null | undefined): string | null {
  return typeof snapshot === "string" && /^[a-f0-9]{64}$/.test(snapshot)
    ? snapshot.slice(0, 8)
    : null;
}

function parseSafeNonNegInt(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return 0;
  if (!/^\d+$/.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseSemanticCircuit(
  raw: string | null | undefined,
  nowMs: number,
  redisAvailable: boolean,
): Pick<OpsAiStackState, "circuitState" | "circuitReason" | "circuitRemainingSec"> {
  if (!redisAvailable) {
    return { circuitState: "unverified", circuitReason: null, circuitRemainingSec: 0 };
  }
  if (!raw) {
    return { circuitState: "normal", circuitReason: null, circuitRemainingSec: 0 };
  }
  const sep = raw.indexOf("|");
  const untilRaw = sep >= 0 ? raw.slice(0, sep) : raw;
  const reasonRaw = sep >= 0 ? raw.slice(sep + 1).trim() : "";
  const untilMs = Number(untilRaw);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
    return { circuitState: "normal", circuitReason: null, circuitRemainingSec: 0 };
  }
  const circuitReason = /^[a-z0-9-]{1,32}$/i.test(reasonRaw) ? reasonRaw : "cooldown";
  return {
    circuitState: "open",
    circuitReason,
    circuitRemainingSec: Math.max(1, Math.ceil((untilMs - nowMs) / 1000)),
  };
}

function isStandaloneLegacyServiceEnabled(
  service: OptionalService,
  hasTursoSlots: boolean,
): boolean {
  if (service === "gemini") return process.env.YOMIRRA_GEMINI_FREE_CONFIRMED === "yes";
  if (service === "mangaupdates") return process.env.YOMIRRA_MANGAUPDATES_METADATA === "permitted";
  if (service === "mangabaka") {
    return !hasTursoSlots && process.env.YOMIRRA_MANGABAKA_METADATA === "permitted";
  }
  return false;
}

async function readRedisBatch(keys: readonly string[]): Promise<{
  available: boolean;
  values: (string | null)[];
}> {
  if (!isRedisConfigured || !redis) {
    return { available: false, values: keys.map(() => null) };
  }
  try {
    if (typeof isRedisCommandAllowed === "function" && !isRedisCommandAllowed()) {
      return { available: false, values: keys.map(() => null) };
    }
    if (typeof ensureRedisReady === "function") {
      await ensureRedisReady();
    }
    const client = redis as unknown as {
      mget?: (...k: string[]) => Promise<(string | null)[]>;
      get: (k: string) => Promise<string | null>;
    };
    if (typeof client.mget === "function") {
      const res = await client.mget(...keys);
      if (Array.isArray(res) && res.length === keys.length) {
        return {
          available: true,
          values: res.map((v) => (typeof v === "string" ? v : null)),
        };
      }
    }
    const res = await Promise.all(keys.map((key) => client.get(key)));
    return {
      available: true,
      values: res.map((v) => (typeof v === "string" ? v : null)),
    };
  } catch {
    return { available: false, values: keys.map(() => null) };
  }
}

/**
 * Collects sanitized, read-only operational state for Telegram ops messages
 * with zero Turso queries, zero Workers AI requests, and zero Redis writes.
 */
export async function collectOpsStackState(now: Date = new Date()): Promise<OpsStackSnapshot> {
  const nowMs = now.getTime();
  const mode = getUnifiedCatalogMode();
  const slots = catalogSlots(process.env);
  const pointerKey = resolveCatalogPointerKey(process.env) ?? CATALOG_POINTER_KEY;
  const catalogAdmKey = catalogBudgetKey(now);
  const neuronsKey = semanticNeuronsRedisKey(nowMs);
  const optionalKeys = LEGACY_OPTIONAL_SERVICES.map((svc) => optionalServiceKey(svc, now));

  const batch = await readRedisBatch([
    pointerKey,
    catalogAdmKey,
    neuronsKey,
    SEMANTIC_CIRCUIT_REDIS_KEY,
    ...optionalKeys,
  ]);

  const [rawPointer, rawAdmission, rawNeuronsMicro, rawCircuit, ...rawOptional] = batch.values;

  const primarySnapshotShort = shortSnapshot(slots?.primary.snapshot);
  const standbySnapshotShort = shortSnapshot(slots?.standby?.snapshot);

  let activePointerState: ActivePointerState = "unverified";
  let pinnedSnapshotShort: string | null = null;
  if (batch.available && resolveCatalogPointerKey(process.env) !== null) {
    if (rawPointer === null) {
      activePointerState = "null-default-a";
    } else if (slots && rawPointer === slots.primary.snapshot) {
      activePointerState = "slot-a";
    } else if (slots?.standby && rawPointer === slots.standby.snapshot) {
      activePointerState = "slot-b";
    } else {
      activePointerState = "unknown-pinned";
      pinnedSnapshotShort = shortSnapshot(rawPointer);
    }
  }

  const admissionUsed = batch.available ? parseSafeNonNegInt(rawAdmission) : null;
  const aiProfile = resolveSemanticModelConfig();
  const microNeurons = batch.available ? parseSafeNonNegInt(rawNeuronsMicro) : null;
  const neuronsUsed =
    microNeurons !== null ? Number((microNeurons / 1_000_000).toFixed(4)) : null;
  const circuit = parseSemanticCircuit(rawCircuit, nowMs, batch.available);

  const optionalLegacy: OpsOptionalLegacyState[] = [];
  if (batch.available) {
    LEGACY_OPTIONAL_SERVICES.forEach((service, idx) => {
      const used = parseSafeNonNegInt(rawOptional[idx]);
      if (used === null) return;
      if (used > 0 || isStandaloneLegacyServiceEnabled(service, Boolean(slots))) {
        optionalLegacy.push({
          service,
          label: OPTIONAL_SERVICE_LABELS[service],
          used,
          cap: OPTIONAL_SERVICE_CAPS[service],
        });
      }
    });
  }

  return {
    redisAvailable: batch.available,
    catalog: {
      mode,
      configured: Boolean(slots),
      dualOrigin: Boolean(slots?.standby),
      pointerEnabled: Boolean(slots?.pointer),
      primaryNamespace: slots?.primary.namespace ?? null,
      standbyNamespace: slots?.standby?.namespace ?? null,
      primarySnapshotShort,
      standbySnapshotShort,
      activePointerState,
      pinnedSnapshotShort,
      admissionUsed,
      admissionCap: CATALOG_DAILY_CAP,
    },
    ai: {
      enabled: isSemanticDiscoveryEnabled(mode),
      provider: aiProfile.provider,
      modelId: aiProfile.modelId,
      neuronsUsed,
      dailyBudget: resolveSemanticDailyNeuronBudget(),
      freeCap: CLOUDFLARE_FREE_DAILY_NEURONS,
      circuitState: circuit.circuitState,
      circuitReason: circuit.circuitReason,
      circuitRemainingSec: circuit.circuitRemainingSec,
    },
    optionalLegacy,
  };
}

function formatPointerLabel(catalog: OpsCatalogStackState): string {
  switch (catalog.activePointerState) {
    case "null-default-a":
      return "null (default Slot A)";
    case "slot-a":
      return `Slot A (\`${catalog.primarySnapshotShort ?? "-"}\`)`;
    case "slot-b":
      return `Slot B (\`${catalog.standbySnapshotShort ?? "-"}\`)`;
    case "unknown-pinned":
      return catalog.pinnedSnapshotShort ? `pinned (\`${catalog.pinnedSnapshotShort}\`)` : "pinned";
    default:
      return "belum terverifikasi";
  }
}

function formatCatalogTopology(catalog: OpsCatalogStackState): string {
  if (!catalog.configured) return "belum dikonfigurasi";
  const aTag = catalog.primarySnapshotShort ? `\`${catalog.primarySnapshotShort}\`` : "-";
  if (catalog.dualOrigin) {
    const bTag = catalog.standbySnapshotShort ? `\`${catalog.standbySnapshotShort}\`` : "-";
    return `dual-origin (A ${aTag} · B ${bTag})`;
  }
  return `single-slot (A ${aTag})`;
}

function formatCompactCatalogTopology(catalog: OpsCatalogStackState): string {
  if (!catalog.configured) return "belum siap";
  if (catalog.dualOrigin) {
    return `dual-origin ${catalog.primarySnapshotShort ?? "-"}/${catalog.standbySnapshotShort ?? "-"}`;
  }
  return `slot-a ${catalog.primarySnapshotShort ?? "-"}`;
}

function formatCompactPointer(catalog: OpsCatalogStackState): string {
  switch (catalog.activePointerState) {
    case "null-default-a":
      return "null";
    case "slot-a":
      return "slot-a";
    case "slot-b":
      return "slot-b";
    case "unknown-pinned":
      return catalog.pinnedSnapshotShort ?? "pinned";
    default:
      return "unknown";
  }
}

function formatNeuronsUsage(ai: OpsAiStackState): string {
  return ai.neuronsUsed === null ? "belum terverifikasi" : ai.neuronsUsed.toFixed(2);
}

function formatCircuitSummary(ai: OpsAiStackState): string {
  if (ai.circuitState === "open") {
    return `cooldown ${ai.circuitRemainingSec}s (${ai.circuitReason ?? "open"})`;
  }
  return ai.circuitState === "normal" ? "normal" : "belum terverifikasi";
}

export function formatCompactStackLine(stack: OpsStackSnapshot): string {
  const adm =
    stack.catalog.admissionUsed === null
      ? "?/" + stack.catalog.admissionCap
      : `${stack.catalog.admissionUsed}/${stack.catalog.admissionCap}`;
  const aiState = stack.ai.enabled ? "aktif" : "nonaktif";
  const neurons = stack.ai.neuronsUsed === null ? "?" : stack.ai.neuronsUsed.toFixed(2);
  const circuit =
    stack.ai.circuitState === "open"
      ? `open ${stack.ai.circuitRemainingSec}s`
      : stack.ai.circuitState;

  return (
    `*Stack:* Catalog \`${stack.catalog.mode}\` (${formatCompactCatalogTopology(stack.catalog)} · ptr \`${formatCompactPointer(stack.catalog)}\` · adm ${adm})\n` +
    `*AI:* ${aiState} · Profil: \`${stack.ai.modelId}\` (${stack.ai.provider}) (${neurons}/${stack.ai.dailyBudget} Neurons · circuit ${circuit})`
  );
}

/** HTML variant of formatCompactStackLine for Telegram HTML parse_mode (no literal Markdown). */
export function formatCompactStackHtml(stack: OpsStackSnapshot): string {
  const esc = (v: string) =>
    String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const adm =
    stack.catalog.admissionUsed === null
      ? `?/${stack.catalog.admissionCap}`
      : `${stack.catalog.admissionUsed}/${stack.catalog.admissionCap}`;
  const aiState = stack.ai.enabled ? "aktif" : "nonaktif";
  const neurons = stack.ai.neuronsUsed === null ? "?" : stack.ai.neuronsUsed.toFixed(2);
  const circuit =
    stack.ai.circuitState === "open"
      ? `open ${stack.ai.circuitRemainingSec}s`
      : stack.ai.circuitState;

  return (
    `<b>Stack:</b> Catalog <code>${esc(stack.catalog.mode)}</code> (${esc(formatCompactCatalogTopology(stack.catalog))} · ptr <code>${esc(formatCompactPointer(stack.catalog))}</code> · adm ${esc(adm)})\n` +
    `<b>AI:</b> ${esc(aiState)} · Profil: <code>${esc(stack.ai.modelId)}</code> (${esc(stack.ai.provider)}) (${esc(neurons)}/${stack.ai.dailyBudget} Neurons · circuit ${esc(circuit)})`
  );
}

export function formatStackQuotaSection(stack: OpsStackSnapshot): string {
  const admText =
    stack.catalog.admissionUsed === null
      ? "belum terverifikasi"
      : `${stack.catalog.admissionUsed}/${stack.catalog.admissionCap} cache miss (UTC)`;

  let out = "*Stack & Kuota Lokal*\n";
  out += `• Unified Catalog: \`${stack.catalog.mode}\` · ${formatCatalogTopology(stack.catalog)}\n`;
  out += `• Pointer Aktif: ${formatPointerLabel(stack.catalog)}\n`;
  out += `• Admission Katalog: ${admText}\n`;
  out += `• AI Discovery: ${stack.ai.enabled ? "aktif" : "nonaktif"} · Profil: \`${stack.ai.modelId}\` (${stack.ai.provider})\n`;
  out += `• Kuota Workers AI: ${formatNeuronsUsage(stack.ai)} / ${stack.ai.dailyBudget} Neurons (batas free ${stack.ai.freeCap}/hari) · Circuit ${formatCircuitSummary(stack.ai)}`;

  if (stack.optionalLegacy.length > 0) {
    out += "\n*Layanan Opsional Aktif*";
    for (const item of stack.optionalLegacy) {
      out += `\n• ${item.label}: ${item.used}/${item.cap} permintaan (UTC)`;
    }
  }

  out +=
    "\nMeter billing Vercel/Redis/Firebase/Turso/Cloudflare AI: cek dashboard resmi; hitungan ini bukan pemakaian akun.";
  return out;
}

export function formatOpsStackReport(
  stack: OpsStackSnapshot,
  timestamp: Date = new Date(),
): string {
  return `🧩 *Yomirra · Stack & Kuota*\n${formatWibTime(timestamp)}\n\n${formatStackQuotaSection(stack)}`;
}
