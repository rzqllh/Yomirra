import type { AiTaskType } from "@/server/lib/ai/schemas";

export const PERMANENT_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;
export const INTERACTIVE_TIMEOUT_MS = 15_000;
export const BACKGROUND_TIMEOUT_MS = 20_000;
const FLASH_INTERACTIVE_TIMEOUT_MS = 25_000;
// Even five shelf attempts leave 30s of the 180s route for catalog and storage I/O.
const FLASH_BACKGROUND_TIMEOUT_MS = 30_000;

export type AiTaskMode = "interactive" | "background";
export type GeminiModelTier = "flash" | "flash-lite";

export interface AiTaskPolicy {
  taskType: AiTaskType;
  modelTier: GeminiModelTier;
  maxOutputTokens: number;
  ttlSeconds: number;
  keyPrefix: string;
  mode: AiTaskMode;
  timeoutMs: number;
  maxInputChars: number;
}

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

// Output budgets cover both reasoning and the structured answer. Keep the
// response schemas and per-task input bounds independent of those ceilings.
export const AI_TASK_POLICIES: Record<AiTaskType, AiTaskPolicy> = {
  legacy_text: {
    taskType: "legacy_text",
    modelTier: "flash-lite",
    maxOutputTokens: 4096,
    ttlSeconds: HOUR,
    keyPrefix: "v1:text",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 10000,
  },
  vibe_search: {
    taskType: "vibe_search",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: 7 * DAY,
    keyPrefix: "v1:vibe",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 300,
  },
  alias_rescue: {
    taskType: "alias_rescue",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: 90 * DAY,
    keyPrefix: "v1:alias",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 200,
  },
  plot_detective: {
    taskType: "plot_detective",
    modelTier: "flash",
    maxOutputTokens: 4096,
    ttlSeconds: 30 * DAY,
    keyPrefix: "v1:plot",
    mode: "interactive",
    timeoutMs: FLASH_INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 1200,
  },
  dna_blender: {
    taskType: "dna_blender",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: 30 * DAY,
    keyPrefix: "v1:dna",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 600,
  },
  folder_autosuggest: {
    taskType: "folder_autosuggest",
    modelTier: "flash",
    maxOutputTokens: 8192,
    ttlSeconds: DAY,
    keyPrefix: "v1:folder",
    mode: "interactive",
    timeoutMs: FLASH_INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 12000,
  },
  backlog_picker: {
    taskType: "backlog_picker",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: 6 * HOUR,
    keyPrefix: "v1:backlog",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 2000,
  },
  hiatus_catchup: {
    taskType: "hiatus_catchup",
    modelTier: "flash",
    maxOutputTokens: 4096,
    ttlSeconds: 90 * DAY,
    keyPrefix: "v2:catchup",
    mode: "interactive",
    timeoutMs: FLASH_INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 6000,
  },
  term_glossary: {
    taskType: "term_glossary",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: PERMANENT_TTL_SECONDS,
    keyPrefix: "v1:glossary",
    mode: "interactive",
    timeoutMs: INTERACTIVE_TIMEOUT_MS,
    maxInputChars: 100,
  },
  metadata_enrichment: {
    taskType: "metadata_enrichment",
    modelTier: "flash-lite",
    maxOutputTokens: 4096,
    ttlSeconds: PERMANENT_TTL_SECONDS,
    keyPrefix: "v1:meta",
    mode: "background",
    timeoutMs: BACKGROUND_TIMEOUT_MS,
    maxInputChars: 4000,
  },
  micro_shelves: {
    taskType: "micro_shelves",
    modelTier: "flash-lite",
    maxOutputTokens: 8192,
    ttlSeconds: 7 * DAY,
    keyPrefix: "v1:shelves",
    mode: "background",
    timeoutMs: FLASH_BACKGROUND_TIMEOUT_MS,
    maxInputChars: 4000,
  },
  arc_dividers: {
    taskType: "arc_dividers",
    modelTier: "flash",
    maxOutputTokens: 8192,
    ttlSeconds: PERMANENT_TTL_SECONDS,
    keyPrefix: "v1:arcs",
    mode: "background",
    timeoutMs: FLASH_BACKGROUND_TIMEOUT_MS,
    maxInputChars: 4000,
  },
  canonical_verification: {
    taskType: "canonical_verification",
    modelTier: "flash-lite",
    maxOutputTokens: 2048,
    ttlSeconds: 30 * DAY,
    keyPrefix: "v1:canonical",
    mode: "background",
    timeoutMs: BACKGROUND_TIMEOUT_MS,
    maxInputChars: 2000,
  },
};

export function getAiTaskPolicy(taskType: AiTaskType): AiTaskPolicy {
  return AI_TASK_POLICIES[taskType];
}

export function resolveTtlSeconds(taskType: AiTaskType): number {
  return AI_TASK_POLICIES[taskType].ttlSeconds;
}
