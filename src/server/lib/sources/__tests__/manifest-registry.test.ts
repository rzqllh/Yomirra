import { describe, expect, it } from "vitest";
import { sourceRegistry } from "@/shared/sources/source-registry";
import type { SourceManifestInput } from "@/shared/sources/source-manifest";
import {
  sourceMap,
  builtInSourceManifests,
} from "@/server/lib/sources/adapters";
import { BUILT_IN_SOURCE_MANIFESTS } from "@/server/lib/sources/manifests";
import {
  SourceManifestRegistry,
  SourceManifestRegistryError,
  getEnabledSourceManifests,
  getSourceManifest,
  parseSourceManifest,
  sourceManifestRegistry,
} from "@/server/lib/sources/manifest-registry";

const validManifest: SourceManifestInput = {
  id: "alpha",
  name: "Alpha",
  description: "Alpha fixture",
  language: "id",
  baseUrl: "https://alpha.test",
  apiBaseUrl: "https://api.alpha.test",
  upstreamDomain: "api.alpha.test",
  allowedHosts: ["api.alpha.test"],
  rateLimitRpm: 30,
  transport: "html",
  healthCheckUrl: "https://api.alpha.test/health",
  headers: {},
  urlPatterns: {
    popular: "/popular",
    latest: "/latest",
    search: "/search",
    detail: "/manga/{id}",
    chapters: "/manga/{id}/chapters",
    pages: "/chapter/{id}",
  },
  selectors: {},
  quirks: [],
};

function manifest(id: string): SourceManifestInput {
  return {
    ...validManifest,
    id,
    baseUrl: `https://${id}.test`,
  };
}

describe("parseSourceManifest", () => {
  it("returns the validated manifest", () => {
    const result = parseSourceManifest(validManifest);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.manifest.id).toBe("alpha");
  });

  it("returns path-labelled errors for invalid input", () => {
    const result = parseSourceManifest({
      ...validManifest,
      baseUrl: "not-a-url",
      rateLimitRpm: 0,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((error) => error.startsWith("baseUrl:"))).toBe(true);
      expect(result.errors.some((error) => error.startsWith("rateLimitRpm:"))).toBe(true);
    }
  });
});

describe("built-in source manifests", () => {
  it("validates every registered source and every built-in adapter", () => {
    expect(sourceManifestRegistry.size).toBe(BUILT_IN_SOURCE_MANIFESTS.length);
    expect(new Set(builtInSourceManifests.map((entry) => entry.id)).size).toBe(
      builtInSourceManifests.length,
    );

    for (const source of sourceRegistry) {
      const entry = getSourceManifest(source.id);
      expect(entry, `missing manifest for ${source.id}`).toBeDefined();
      expect(entry?.id).toBe(source.id);
      expect(entry?.name).toBe(source.name);
      expect(entry?.baseUrl).toBe(source.baseUrl);
    }

    for (const adapter of sourceMap.values()) {
      expect(sourceManifestRegistry.has(adapter.id), `missing manifest for ${adapter.id}`).toBe(true);
    }

    expect(new Set(builtInSourceManifests.map((entry) => entry.id))).toEqual(
      new Set(sourceRegistry.map((source) => source.id)),
    );
  });

  it("keeps health-check and API hosts inside each manifest's allowed hosts", () => {
    for (const entry of builtInSourceManifests) {
      expect(entry.allowedHosts, `${entry.id} allowedHosts`).toContain(entry.upstreamDomain);
      expect(entry.allowedHosts, `${entry.id} apiBaseUrl host`).toContain(
        new URL(entry.apiBaseUrl).hostname,
      );
      expect(entry.allowedHosts, `${entry.id} healthCheckUrl host`).toContain(
        new URL(entry.healthCheckUrl).hostname,
      );
    }
  });
});

describe("SourceManifestRegistry", () => {
  it("looks up manifests by normalized id", () => {
    const registry = new SourceManifestRegistry([validManifest]);
    expect(registry.get("alpha")?.id).toBe("alpha");
    expect(registry.get("  ALPHA ")?.id).toBe("alpha");
    expect(registry.has("Alpha")).toBe(true);
    expect(registry.require("alpha").name).toBe("Alpha");
    expect(registry.get("missing")).toBeUndefined();
    expect(() => registry.require("missing")).toThrow("SOURCE_MANIFEST_NOT_FOUND");
    expect(getSourceManifest("shinigami")?.id).toBe("shinigami");
  });

  it("filters enabled manifests through the injected resolver", () => {
    const registry = new SourceManifestRegistry(
      [manifest("alpha"), manifest("beta"), manifest("gamma")],
      { isEnabled: (id) => id !== "beta" },
    );
    expect(registry.getEnabled().map((entry) => entry.id)).toEqual(["alpha", "gamma"]);
    expect(registry.getEnabledIds()).toEqual(["alpha", "gamma"]);
    expect(registry.isSourceEnabled("BETA")).toBe(false);
  });

  it("defaults enablement to the shared source registry metadata", () => {
    expect(getEnabledSourceManifests().map((entry) => entry.id)).toEqual(
      sourceRegistry.filter((source) => source.isEnabled).map((source) => source.id),
    );
    expect(sourceManifestRegistry.isSourceEnabled("shinigami")).toBe(true);
    expect(sourceManifestRegistry.isSourceEnabled("not-a-source")).toBe(false);
  });

  it("rejects duplicate manifest ids", () => {
    expect(() => new SourceManifestRegistry([validManifest, { ...validManifest }])).toThrow(
      SourceManifestRegistryError,
    );
  });

  it("rejects invalid manifests at construction", () => {
    expect(
      () => new SourceManifestRegistry([{ ...validManifest, baseUrl: "bad", urlPatterns: {} }]),
    ).toThrow(SourceManifestRegistryError);
  });
});
