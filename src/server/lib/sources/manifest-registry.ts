import { SourceManifestSchema, type SourceManifest } from "@/shared/sources/source-manifest";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { BUILT_IN_SOURCE_MANIFESTS } from "./manifests";

export type SourceManifestParseResult =
  | { ok: true; manifest: SourceManifest }
  | { ok: false; errors: string[] };

/** Validate one manifest definition against the strict schema. */
export function parseSourceManifest(input: unknown): SourceManifestParseResult {
  const parsed = SourceManifestSchema.safeParse(input);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => {
      const path = issue.path.join(".") || "(root)";
      return `${path}: ${issue.message}`;
    }),
  };
}

export class SourceManifestRegistryError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid source manifest registry: ${problems.join("; ")}`);
    this.name = "SourceManifestRegistryError";
  }
}

export interface SourceManifestRegistryOptions {
  /**
   * Enablement resolver. Defaults to the shared source registry metadata so
   * enablement has a single source of truth across client and server.
   */
  isEnabled?: (id: string) => boolean;
}

function normalizeManifestId(id: string): string {
  return id.trim().toLowerCase();
}

function defaultIsEnabled(id: string): boolean {
  return getSourceMetadata(id)?.isEnabled === true;
}

/**
 * Typed loader/validator for all source manifests. Construction fails fast on
 * any invalid or duplicate manifest so a bad patch cannot reach routes.
 */
export class SourceManifestRegistry {
  private readonly manifests = new Map<string, SourceManifest>();
  private readonly isEnabled: (id: string) => boolean;

  constructor(inputs: readonly unknown[], options: SourceManifestRegistryOptions = {}) {
    this.isEnabled = options.isEnabled ?? defaultIsEnabled;
    const problems: string[] = [];

    inputs.forEach((input, index) => {
      const rawId = (input as { id?: unknown } | null)?.id;
      const id = typeof rawId === "string" && rawId ? rawId : `#${index}`;
      const result = parseSourceManifest(input);
      if (!result.ok) {
        problems.push(`${id}: ${result.errors.join(", ")}`);
        return;
      }
      if (this.manifests.has(result.manifest.id)) {
        problems.push(`${result.manifest.id}: duplicate manifest id`);
        return;
      }
      this.manifests.set(result.manifest.id, result.manifest);
    });

    if (problems.length > 0) throw new SourceManifestRegistryError(problems);
  }

  get(id: string): SourceManifest | undefined {
    return this.manifests.get(normalizeManifestId(id));
  }

  require(id: string): SourceManifest {
    const manifest = this.get(id);
    if (!manifest) throw new Error(`SOURCE_MANIFEST_NOT_FOUND: ${id}`);
    return manifest;
  }

  has(id: string): boolean {
    return this.manifests.has(normalizeManifestId(id));
  }

  list(): SourceManifest[] {
    return [...this.manifests.values()];
  }

  isSourceEnabled(id: string): boolean {
    return this.isEnabled(normalizeManifestId(id));
  }

  getEnabled(): SourceManifest[] {
    return this.list().filter((manifest) => this.isEnabled(manifest.id));
  }

  getEnabledIds(): string[] {
    return this.getEnabled().map((manifest) => manifest.id);
  }

  get size(): number {
    return this.manifests.size;
  }
}

export const sourceManifestRegistry = new SourceManifestRegistry(BUILT_IN_SOURCE_MANIFESTS);

export function getSourceManifest(id: string): SourceManifest | undefined {
  return sourceManifestRegistry.get(id);
}

export function getEnabledSourceManifests(): SourceManifest[] {
  return sourceManifestRegistry.getEnabled();
}
