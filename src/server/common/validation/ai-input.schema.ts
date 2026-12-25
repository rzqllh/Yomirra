import { z } from "zod";

// Admission middleware already caps body bytes and checks authenticated access before parsing.
export const ocrRequestSchema = z.object({
  pageUrl: z.string().optional(),
  imageBase64: z.string().optional(),
  mimeType: z.string().optional(),
});
export const summaryRequestSchema = z.object({
  title: z.string().min(1),
  synopsis: z.string().optional(),
  genres: z.array(z.string()).optional(),
  language: z.string().optional(),
});
export const translationRequestSchema = z.object({
  text: z.string().optional(),
  pageUrl: z.string().optional(),
  targetLanguage: z.string().default("id"),
  sourceLanguage: z.string().optional(),
});
