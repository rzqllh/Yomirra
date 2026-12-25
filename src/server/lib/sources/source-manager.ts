import { externalManifestUrlSchema } from "@/server/common/validation/source-route.schema";
import type { MangaSource } from "@/shared/sources/source-types";
import { sourceMap, sources } from "./adapters";
import { HttpClient } from "./adapters/base/http-client";
import { DynamicSourceAdapter, fetchDynamicSourceJson } from "./adapters/dynamic";
import { DynamicSourceManifestSchema } from "@/shared/sources/dynamic-source-registry";
import { domainResolver } from "./domain-resolver";
import { SourceError } from "./error";
import { isReservedKeiyoushiId } from "@/shared/sources/keiyoushi-candidates";
import { loadExternalManifest } from "./external-manifest-cache";

export interface GetSourceOptions {
  allowDisabled?: boolean;
  baseUrlOverride?: string | null;
}

type ScopedBaseUrlCapable = MangaSource & {
  withBaseUrl?: (url: string) => MangaSource;
  setBaseUrl?: (url: string) => void;
  client?: unknown;
};

function canRewriteSourceBaseUrl(source: MangaSource): boolean {
  const candidate = source as ScopedBaseUrlCapable;
  return typeof candidate.withBaseUrl === "function" || typeof candidate.setBaseUrl === "function";
}

function scopeSourceBaseUrl(source: MangaSource, targetBaseUrl: string): MangaSource {
  const normalized = targetBaseUrl.replace(/\/+$/, "");
  if (!normalized || source.baseUrl === normalized) {
    return source;
  }
  const candidate = source as ScopedBaseUrlCapable;
  if (typeof candidate.withBaseUrl === "function") {
    return candidate.withBaseUrl(normalized);
  }
  if (typeof candidate.setBaseUrl === "function") {
    const cloned = Object.assign(Object.create(Object.getPrototypeOf(source)), source) as ScopedBaseUrlCapable;
    if (cloned.client instanceof HttpClient) {
      const cfg = cloned.client.getConfig();
      cloned.client = new HttpClient({ ...cfg, baseUrl: normalized });
    }
    cloned.setBaseUrl!(normalized);
    return cloned;
  }
  return source;
}

export class SourceManager {
  async getSource(
    id: string,
    manifestUrl?: string | null,
    options?: GetSourceOptions
  ): Promise<MangaSource> {
    const normalizedId = id.toLowerCase().trim();

    // Reserved staged identities cannot be impersonated by external manifests
    // or persisted custom adapters. Promoted exact IDs use the built-in path.
    if (!sourceMap.has(normalizedId) && isReservedKeiyoushiId(normalizedId)) {
      if (manifestUrl || !options?.allowDisabled) {
        throw new Error(`SOURCE_DISABLED: Source '${id}' is staged and not available for public access.`);
      }
      const { getStagedKeiyoushiSource } = await import("./adapters/keiyoushi");
      const staged = getStagedKeiyoushiSource(normalizedId);
      if (!staged) throw new Error(`Source ${id} not found`);
      if (options?.baseUrlOverride && canRewriteSourceBaseUrl(staged)) {
        return scopeSourceBaseUrl(staged, options.baseUrlOverride.trim());
      }
      return staged;
    }

    // Check admin override kill-switch
    if (!options?.allowDisabled) {
      try {
        const { getCoreSourceOverrides } = await import("./admin-source-service");
        const overrides = await getCoreSourceOverrides();
        const override = overrides[normalizedId];
        if (override && override.isEnabled === false) {
          throw new Error(`SOURCE_DISABLED: Source '${id}' is currently disabled by administrator.`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("SOURCE_DISABLED")) {
          throw err;
        }
        // Fail-open on Redis error
      }
    }
    if (manifestUrl) {
      if (sourceMap.has(normalizedId)) {
        throw new Error("SECURITY_REJECTED: Cannot use dynamic manifest with a built-in source identity.");
      }
      try {
        const { getCustomSourceById } = await import("./custom-source-service");
        if (await getCustomSourceById(normalizedId)) {
          throw new Error("SECURITY_REJECTED: Cannot use an external manifest with a registered source identity.");
        }
        if (!externalManifestUrlSchema.safeParse(manifestUrl).success) {
          throw new Error("SECURITY_REJECTED: Invalid external manifest URL.");
        }
        const manifest = await loadExternalManifest(normalizedId, manifestUrl, async () => {
          const data = await fetchDynamicSourceJson(manifestUrl, normalizedId, "external", 256 * 1024);
          const parsed = DynamicSourceManifestSchema.parse(data);
          if (parsed.id !== id) {
            throw new Error(`SECURITY_REJECTED: Manifest identity mismatch. Expected ${id}, got ${parsed.id}`);
          }
          return parsed;
        });
        return new DynamicSourceAdapter(manifest, manifestUrl);
      } catch (err) {
        if (SourceError.isSourceError(err) || (err instanceof Error && err.message.startsWith("SECURITY_REJECTED"))) throw err;
        throw new Error(`Failed to initialize custom source: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    let source = sourceMap.get(normalizedId);
    if (!source) {
      try {
        const { getCustomSourceById } = await import("./custom-source-service");
        const custom = await getCustomSourceById(normalizedId);
        if (custom) {
          if (!options?.allowDisabled && custom.isEnabled === false) {
            throw new Error(`SOURCE_DISABLED: Source '${id}' is currently disabled by administrator.`);
          }
          if (custom.type === "html") {
            const { DynamicHtmlSourceAdapter } = await import("./adapters/dynamic/html-adapter");
            source = new DynamicHtmlSourceAdapter(custom);
          } else {
            source = new DynamicSourceAdapter({
              id: custom.id,
              name: custom.name,
              baseUrl: custom.baseUrl,
              lang: custom.lang,
              version: custom.version,
              capabilities: ["popular", "latest", "search", "detail", "chapters", "pages"],
              endpoints: custom.endpoints,
              nsfw: custom.isNsfw,
            });
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("SOURCE_DISABLED")) {
          throw err;
        }
        // ignore and let next check handle
      }
    }

    if (!source) {
      throw new Error(`Source ${id} not found`);
    }

    const canRewrite = canRewriteSourceBaseUrl(source);
    const explicitOverride = options?.baseUrlOverride?.trim();
    if (explicitOverride) {
      return canRewrite ? scopeSourceBaseUrl(source, explicitOverride) : source;
    }

    // D-001: Check runtime domain resolution without altering source identity
    // or mutating shared singleton adapter instances across concurrent requests.
    try {
      const resolved = await domainResolver.resolveBaseUrl(normalizedId, canRewrite);
      if (canRewrite && resolved && source.baseUrl !== resolved) {
        return scopeSourceBaseUrl(source, resolved);
      }
    } catch {
      // Preserve default adapter baseUrl on resolution error
    }

    return source;
  }

  /**
   * Resolves a source within an isolated execution scope so dynamic baseUrl
   * overrides never mutate shared singleton adapters across concurrent calls.
   */
  async withScopedSource<T>(
    id: string,
    handler: (source: MangaSource) => Promise<T> | T,
    options?: GetSourceOptions & { manifestUrl?: string | null }
  ): Promise<T> {
    const source = await this.getSource(id, options?.manifestUrl, {
      allowDisabled: options?.allowDisabled,
      baseUrlOverride: options?.baseUrlOverride,
    });
    return await handler(source);
  }

  getAllSources(): MangaSource[] {
    return sources;
  }

  getEnabledSources(enabledIds: string[]): MangaSource[] {
    return sources.filter((s) => enabledIds.includes(s.id));
  }
}

export const sourceManager = new SourceManager();
