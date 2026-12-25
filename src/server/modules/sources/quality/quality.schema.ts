import { z } from "zod";

export const qualitySchema=z.array(z.object({sourceId:z.string().regex(/^[a-z0-9-]{1,64}$/),mangaId:z.string().min(1).max(300).refine(v=>!/[\u0000-\u001f\u007f]/.test(v))})).min(2).max(8);
export type QualityRefs = z.infer<typeof qualitySchema>;
