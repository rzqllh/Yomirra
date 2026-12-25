import { z } from "zod";

const optionalText = z.string().optional();
const publicEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.union([z.string().url(), z.literal("")]).optional(),
  NEXT_PUBLIC_FIREBASE_API_KEY: optionalText,
  NEXT_PUBLIC_FIREBASE_APP_ID: optionalText,
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: optionalText,
  NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID: optionalText,
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: optionalText,
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: optionalText,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalText,
  NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: optionalText,
  NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL: optionalText,
});
export type PublicEnvKey = keyof typeof publicEnvSchema.shape;

// Values are supplied as literal NEXT_PUBLIC references by callers for Next.js inlining.
export function readPublicEnv<K extends PublicEnvKey>(key: K, raw: unknown): string | undefined {
  const parsed = publicEnvSchema.shape[key].safeParse(raw);
  if (!parsed.success) throw new Error("Invalid public environment configuration");
  return parsed.data;
}

const rolloutMode = z.enum(["off", "shadow", "active"]);
export function parseCatalogRolloutMode(raw?: string | null): z.infer<typeof rolloutMode> {
  const parsed = rolloutMode.safeParse(typeof raw === "string" ? raw.trim() : "");
  return parsed.success ? parsed.data : "off";
}
