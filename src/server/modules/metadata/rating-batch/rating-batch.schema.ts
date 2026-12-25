import { z } from "zod";

// Preserve the existing contract, including ignored extra keys and blank titles.
export const ratingBatchSchema = z.object({
  titles: z.array(z.string().max(120)).min(1).max(20),
});

export type RatingBatchInput = z.infer<typeof ratingBatchSchema>;
