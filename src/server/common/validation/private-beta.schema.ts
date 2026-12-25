import { z } from "zod";

export const privateQuerySchema = z.string().trim().max(160);
export function privateCatalogSchema(maxPage: number) {
  return z.object({
    page: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().int().min(1).max(maxPage)),
    mode: z.enum(["popular", "latest", "search"]),
    query: privateQuerySchema,
  }).refine(value => value.mode === "search" ? !!value.query : !value.query);
}
export const privateReaderEnvelopeSchema = z.object({
  operation: z.unknown().optional(),
  ticket: z.unknown().optional(),
  source: z.unknown().optional(),
  mangaId: z.unknown().optional(),
  chapterId: z.unknown().optional(),
});
export const privateReaderStringSchema = z.string();
export const imageReaderOperationSchema = z.literal("image");
export const detailReaderOperationSchema = z.literal("detail");
export const chapterReaderOperationSchema = z.literal("chapter");
