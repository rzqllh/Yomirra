import { z } from "zod";

// Other security checks (signed fields, duplicate keys, outbound and origin policy) remain mandatory.
export const imageProxyFlagsSchema = z.object({
  chapter: z.literal("1").nullable(),
  retry: z.enum(["1", "2", "3"]).nullable(),
});
export const signedImageFieldsSchema = z.object({
  url: z.string().min(1),
  signature: z.string().min(1),
  referer: z.string().optional(),
  scope: z.string().optional(),
});
