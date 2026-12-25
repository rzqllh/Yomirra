import { z } from "zod";

const announcement = z.strictObject({
  enabled: z.boolean(),
  message: z.string(),
  type: z.enum(["info", "warning", "alert"]),
  link: z.string().optional(),
  id: z.string(),
}).partial();
const maintenanceMode = z.strictObject({
  enabled: z.boolean(),
  message: z.string().optional(),
  bypassToken: z.string().optional(),
}).partial();
const pinnedManga = z.array(z.strictObject({
  sourceId: z.string(),
  mangaId: z.string(),
  title: z.string(),
  coverUrl: z.string(),
}));
const features = z.strictObject({
  semanticSearchEnabled: z.boolean(),
  sourceFallbackAutoSwitch: z.boolean(),
  telegramAlertsEnabled: z.boolean(),
  dataSaverDefault: z.boolean(),
}).partial();
export const siteConfigPatchSchema = z.strictObject({
  announcement,
  maintenanceMode,
  spotlight: z.strictObject({ pinnedManga }).partial(),
  features,
  // Durable service controls updatedAt; accept the existing typed field without trusting it.
  updatedAt: z.string(),
}).partial();
export type SiteConfigPatch = z.infer<typeof siteConfigPatchSchema>;
