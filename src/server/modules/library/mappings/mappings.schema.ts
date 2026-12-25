import { z } from "zod";
import { sourceMappingSchema } from "@/server/lib/sources/canonical-schema";

export const mappingsSchema = z.array(z.strictObject({
  sourceId: sourceMappingSchema.shape.sourceId, mangaId: sourceMappingSchema.shape.sourceSlug,
})).min(1).max(100);

export type MappingRefs = z.infer<typeof mappingsSchema>;
