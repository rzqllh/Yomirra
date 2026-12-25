import { z } from "zod";

// Keep existing defaults and service-side upper bounds. Invalid numeric strings never reach Redis.
const integerQuery = z.string().trim().regex(/^[+-]?\d+$/).transform(Number).pipe(z.number().int());
export const auditQuerySchema = z.object({ limit: integerQuery });
export const redisKeySchema = z.string().min(1);
export const redisDeleteSchema = z.object({ key: redisKeySchema });
export const redisScanSchema = z.object({ pattern: z.string().min(1), limit: integerQuery });
export const simulationSchema = z.object({ query: z.string().min(1) });
export const adminSessionSchema = z.object({ passkey: z.string().trim().min(1) });
export const reportFilterSchema = z.object({ status: z.string(), type: z.string() });
export const customSourceIdSchema = z.string().min(1);
const sourceId = z.string().min(1).refine(value => value.trim().length > 0);
export const sourceProbeSchema = z.strictObject({ sourceId: sourceId.optional() });
export const sourceFlushSchema = z.strictObject({
  sourceId: sourceId.optional(),
  flushAll: z.literal(true).optional(),
}).refine(value => !value.flushAll || !value.sourceId);
export const coreSourceOverrideSchema = z.object({
  sourceId,
  isEnabled: z.boolean().optional(),
  activeDomain: z.string().optional(),
  mirrors: z.array(z.string()).optional(),
  rateLimit: z.number().optional(),
});
