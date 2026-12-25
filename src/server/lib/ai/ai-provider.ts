import { env } from "@/server/config/env";
import { hashCacheKey, sanitizePrompt } from "@/server/lib/cache/normalizer";
import { getGeminiGateway } from "./gemini-gateway";

const MAX_PROMPT_CHARS = 10000;

export const byokRequired = {
  success: false,
  code: "BYOK_REQUIRED",
  error: "Analisis gambar hanya tersedia di perangkat dengan kunci API pribadi.",
} as const;

export interface GenerateTextOptions {
  prompt: string;
  systemInstruction?: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface GenerateVisionOptions {
  imageBase64: string;
  mimeType: string;
  prompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface AiResponse {
  success: boolean;
  text?: string;
  error?: string;
  code?: string;
}

export type GeminiPart =
  | { text?: string }
  | { inlineData?: { mimeType: string; data: string } };

export type GeminiResult =
  | { text: string }
  | { error: { code: string; message: string } };

export function isAiConfigured(): boolean {
  return Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0);
}

export const isAIConfigured = isAiConfigured;


/** Legacy text entry point. The gateway owns model selection, budget and timeouts. */
export async function callGeminiGenerateContent(
  parts: GeminiPart[],
  options: Omit<GenerateTextOptions, "prompt"> & { clientId?: string } = {},
): Promise<GeminiResult> {
  if (parts.some(part => "inlineData" in part)) {
    return { error: { code: byokRequired.code, message: byokRequired.error } };
  }
  if (!isAiConfigured()) {
    return { error: { code: "AI_UNCONFIGURED", message: "AI provider is not configured on this server." } };
  }
  const text = parts.map(part => "text" in part ? part.text : "").join("\n").trim();
  const prompt = sanitizePrompt(text, MAX_PROMPT_CHARS);
  if (!prompt || text.length > MAX_PROMPT_CHARS) {
    return { error: { code: "INVALID_PROMPT", message: "Teks kosong atau terlalu panjang." } };
  }
  const systemInstruction = sanitizePrompt(options.systemInstruction ?? "", 1000);
  const result = await getGeminiGateway().generate({
    taskType: "legacy_text",
    clientId: options.clientId ?? "legacy-text",
    prompt,
    systemInstruction,
    // Translation depends on punctuation and line breaks. Don't normalize them away.
    cacheInput: hashCacheKey(JSON.stringify([systemInstruction, prompt])),
  });
  return result.ok ? result.data : {
    error: { code: result.reason.toUpperCase(), message: "Layanan AI sementara tidak tersedia." },
  };
}

export async function generateAiText(options: GenerateTextOptions): Promise<AiResponse> {
  const result = await callGeminiGenerateContent([{ text: options.prompt }], options);
  return "error" in result
    ? { success: false, code: result.error.code, error: result.error.message }
    : { success: true, text: result.text };
}

export async function generateAiVision(options: GenerateVisionOptions): Promise<AiResponse> {
  if (!options.imageBase64) return { success: false, code: "MISSING_IMAGE", error: "Gambar wajib diisi." };
  return byokRequired;
}
