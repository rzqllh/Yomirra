import { z } from "zod";

const shortTag = z.string().trim().min(1).max(48);
const titleText = z.string().trim().min(1).max(160);

const tagList = z.array(shortTag).max(12);
const keywordList = z.array(z.string().trim().min(1).max(64)).max(10);

export const vibeSearchSchema = z.strictObject({
  genres: z.array(shortTag).max(8),
  vibeTags: tagList,
  excludedTags: tagList,
  keywords: keywordList,
  format: z.enum(["manga", "manhwa", "manhua", "comic", "any"]),
});

export const aliasRescueSchema = z.strictObject({
  resolvedTitles: z.array(titleText).min(1).max(8),
});

export const plotDetectiveSchema = z.strictObject({
  candidates: z
    .array(
      z.strictObject({
        title: titleText,
        confidence: z.number().min(0).max(1),
        aliases: z.array(titleText).max(6).default([]),
        reason: z.string().trim().max(240).optional(),
      }),
    )
    .min(1)
    .max(5),
});

export const dnaBlenderSchema = z.strictObject({
  vibeTags: tagList,
  excludedTags: tagList,
  keywords: keywordList,
});

export const folderAutosuggestSchema = z.strictObject({
  folderSeedTags: z.array(z.string().trim().min(1).max(48)).max(5).optional(),
  suggestions: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(120),
        rationale: z.string().trim().min(1).max(200),
      }),
    )
    .max(200),
});

export const backlogPickerSchema = z.strictObject({
  picks: z
    .array(
      z.strictObject({
        id: z.string().trim().min(1).max(120),
        reason: z.string().trim().min(1).max(240),
      }),
    )
    .min(1)
    .max(3),
});

export const hiatusCatchupSchema = z.strictObject({
  recap: z.string().trim().min(1).max(1200),
  keyMoments: z.array(z.string().trim().min(1).max(200)).max(8).default([]),
});

export const termGlossarySchema = z.strictObject({
  term: z.string().trim().min(1).max(80),
  explanation: z.string().trim().min(1).max(600),
});

export const metadataEnrichmentSchema = z.strictObject({
  cleanedSynopsis: z.string().trim().min(1).max(2000),
  vibeTags: z.array(shortTag).min(1).max(12),
  readerRadar: z.strictObject({
    mcArchetype: z.string().trim().min(1).max(48),
    tone: z.array(shortTag).min(1).max(8),
    pacing: z.enum(["fast", "medium", "slow-burn"]),
    flags: z.array(shortTag).max(10),
  }),
});

export const microShelvesSchema = z.strictObject({
  shelves: z
    .array(
      z.strictObject({
        slug: z.string().trim().min(1).max(80),
        title: z.string().trim().min(1).max(120),
        description: z.string().trim().max(240).optional(),
        canonicalIds: z.array(titleText).min(1).max(24),
      }),
    )
    .min(4)
    .max(6),
});

export const arcDividersSchema = z.strictObject({
  arcs: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(160),
        startChapter: z.number().int().min(0),
        endChapter: z.number().int().min(0),
      }),
    )
    .max(60),
});

export const canonicalVerificationSchema = z.strictObject({
  isSameSeries: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().min(1).max(240),
});

export const AI_TASK_SCHEMAS = {
  legacy_text: z.object({ text: z.string().trim().min(1).max(10000) }).strict(),
  vibe_search: vibeSearchSchema,
  alias_rescue: aliasRescueSchema,
  plot_detective: plotDetectiveSchema,
  dna_blender: dnaBlenderSchema,
  folder_autosuggest: folderAutosuggestSchema,
  backlog_picker: backlogPickerSchema,
  hiatus_catchup: hiatusCatchupSchema,
  term_glossary: termGlossarySchema,
  metadata_enrichment: metadataEnrichmentSchema,
  micro_shelves: microShelvesSchema,
  arc_dividers: arcDividersSchema,
  canonical_verification: canonicalVerificationSchema,
} as const;

export type AiTaskType = keyof typeof AI_TASK_SCHEMAS;

export type AiTaskDataMap = {
  [K in AiTaskType]: z.infer<(typeof AI_TASK_SCHEMAS)[K]>;
};

export type AiTaskData<K extends AiTaskType> = AiTaskDataMap[K];

export type AiTaskParseResult<K extends AiTaskType> =
  | { ok: true; data: AiTaskData<K> }
  | { ok: false; reason: "invalid_output" };

export function parseAiTaskOutput<K extends AiTaskType>(
  taskType: K,
  rawText: string,
): AiTaskParseResult<K> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, reason: "invalid_output" };
  }

  const result = AI_TASK_SCHEMAS[taskType].safeParse(parsed);
  if (!result.success) return { ok: false, reason: "invalid_output" };

  return { ok: true, data: result.data as AiTaskData<K> };
}

const GEMINI_SCHEMA_KEYS = new Set([
  "type",
  "description",
  "enum",
  "items",
  "properties",
  "required",
  "nullable",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
]);

function sanitizeSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sanitizeSchemaNode);
  if (!node || typeof node !== "object") return node;

  const source = node as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
      const properties: Record<string, unknown> = {};
      for (const [prop, schema] of Object.entries(value as Record<string, unknown>)) {
        properties[prop] = sanitizeSchemaNode(schema);
      }
      clean.properties = properties;
    } else if (key === "items") {
      clean.items = sanitizeSchemaNode(value);
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

/** Gemini responseSchema subset derived from the task's Zod validator. */
export function getGeminiResponseSchema(taskType: AiTaskType): Record<string, unknown> {
  const generated = z.toJSONSchema(AI_TASK_SCHEMAS[taskType]);
  return sanitizeSchemaNode(generated) as Record<string, unknown>;
}
