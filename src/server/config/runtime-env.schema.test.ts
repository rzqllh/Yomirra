import { describe, expect, it } from "vitest";
import { readRuntimeEnv, readSemanticBinding, readSourceDomain } from "./runtime-env.schema";
import { readPublicEnv, parseCatalogRolloutMode } from "@/shared/config/public-env.schema";

describe("runtime environment boundaries", () => {
  it("does not enable optional services or require unspecified credentials", () => {
    expect(readRuntimeEnv("YOMIRRA_GEMINI_FREE_CONFIRMED", undefined)).toBeUndefined();
    expect(readRuntimeEnv("YOMIRRA_GEMINI_FREE_CONFIRMED", "true")).toBeUndefined();
    expect(readRuntimeEnv("YOMIRRA_GEMINI_FREE_CONFIRMED", "yes")).toBe("yes");
    expect(readRuntimeEnv("YOMIRRA_GEMINI_DAILY_BUDGET", "100")).toBe("100");
    expect(readRuntimeEnv("YOMIRRA_GEMINI_DAILY_BUDGET", "1.2")).toBeUndefined();
    expect(readRuntimeEnv("ADMIN_KEY", "   ")).toBeUndefined();
    expect(readRuntimeEnv("ADMIN_KEY", "  fixture  ")).toBe("  fixture  ");
    expect(readRuntimeEnv("TRUSTED_PROXY_PROVIDER", "custom")).toBe("custom");
  });
  it("preserves accepted public configuration and closed rollout defaults", () => {
    expect(readPublicEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", undefined)).toBeUndefined();
    expect(readPublicEnv("NEXT_PUBLIC_FIREBASE_PROJECT_ID", "test-project")).toBe("test-project");
    expect(readPublicEnv("NEXT_PUBLIC_APP_URL", "")).toBe("");
    expect(() => readPublicEnv("NEXT_PUBLIC_APP_URL", "invalid")).toThrow("Invalid public environment configuration");
    expect(parseCatalogRolloutMode(" active ")).toBe("active");
    expect(parseCatalogRolloutMode("ACTIVE")).toBe("off");
  });
  it("retains runtime binding precedence and refuses malformed explicit source overrides", () => {
    expect(readSemanticBinding("  custom-model  ")).toBe("custom-model");
    expect(readSemanticBinding("  ")).toBeUndefined();
    expect(readSourceDomain(" https://source.example/catalog/ ")).toBe("https://source.example/catalog");
    expect(readSourceDomain("  ")).toBeUndefined();
    expect(() => readSourceDomain("not-a-url")).toThrow("Invalid configured source domain");
    expect(() => readSourceDomain("file:///etc/passwd")).toThrow("Invalid configured source domain");
    expect(() => readSourceDomain("https://user:secret@source.example")).toThrow("Invalid configured source domain");
  });
});
