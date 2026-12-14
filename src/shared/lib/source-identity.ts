export interface KomikuIIIdentityParts {
  raw: string;
  decoded: string;
  kind: "compound" | "numeric" | "slug";
  numericId?: string;
  slug?: string;
}

export function decodeMangaIdOnce(mangaId: string): string {
  const trimmed = mangaId.trim();
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

export function parseKomikuIIIdentity(mangaId: string): KomikuIIIdentityParts {
  const decoded = decodeMangaIdOnce(mangaId);
  const compound = /^([1-9]\d*)::([^:\s][^:]*)$/.exec(decoded);
  if (compound) {
    return {
      raw: mangaId,
      decoded,
      kind: "compound",
      numericId: compound[1],
      slug: compound[2].trim().toLowerCase(),
    };
  }

  if (/^[1-9]\d*$/.test(decoded)) {
    return {
      raw: mangaId,
      decoded,
      kind: "numeric",
      numericId: decoded,
    };
  }

  return {
    raw: mangaId,
    decoded,
    kind: "slug",
    slug: decoded.toLowerCase(),
  };
}

/**
 * Indexes unambiguous Komiku II compound anchors (`numericId::slug`) keyed by
 * raw alias (`numericId` and `slug`, plus lowercased `slug` / compound key).
 * Marks an alias as `null` whenever two distinct compounds collide on it.
 */
export function buildKomikuIIAliasIndex(
  refs: Iterable<{ sourceId: string; mangaId: string }>
): Map<string, string | null> {
  const aliases = new Map<string, string | null>();
  const recordAlias = (alias: string, compoundRaw: string, normalizedCompound: string) => {
    const existing = aliases.get(alias);
    if (existing === undefined) {
      aliases.set(alias, compoundRaw);
      return;
    }
    if (existing === null) return;
    const existingParts = parseKomikuIIIdentity(existing);
    const existingNormalized = `${existingParts.numericId}::${existingParts.slug}`;
    if (existingNormalized !== normalizedCompound) {
      aliases.set(alias, null);
    }
  };

  for (const { sourceId, mangaId } of refs) {
    if (sourceId !== "komiku-ii" || !mangaId) continue;
    const parts = parseKomikuIIIdentity(mangaId);
    if (parts.kind !== "compound" || !parts.numericId || !parts.slug) continue;
    const normalizedCompound = `${parts.numericId}::${parts.slug}`;
    const rawSlug = parts.decoded.slice(parts.decoded.indexOf("::") + 2).trim();
    recordAlias(parts.numericId, parts.decoded, normalizedCompound);
    recordAlias(parts.slug, parts.decoded, normalizedCompound);
    if (rawSlug !== parts.slug) {
      recordAlias(rawSlug, parts.decoded, normalizedCompound);
    }
  }

  return aliases;
}

export function resolveKomikuIIAliasKey(
  mangaId: string,
  aliases: ReadonlyMap<string, string | null>
): string | null {
  const parts = parseKomikuIIIdentity(mangaId);
  if (parts.kind === "compound") {
    return `${parts.numericId}::${parts.slug}`;
  }
  const key = parts.kind === "numeric" ? parts.numericId! : parts.slug!;
  const resolved = aliases.get(key);
  if (!resolved) return null;
  const resolvedParts = parseKomikuIIIdentity(resolved);
  return resolvedParts.kind === "compound"
    ? `${resolvedParts.numericId}::${resolvedParts.slug}`
    : null;
}

export function areSameSourceMangaIds(
  sourceId: string,
  aMangaId: string,
  bMangaId: string,
  contextMangaIds: Iterable<string> = []
): boolean {
  if (!aMangaId || !bMangaId) return false;
  if (aMangaId === bMangaId) return true;
  const decodedA = decodeMangaIdOnce(aMangaId);
  const decodedB = decodeMangaIdOnce(bMangaId);
  if (decodedA === decodedB) return true;
  if (sourceId !== "komiku-ii") return false;

  const parsedA = parseKomikuIIIdentity(decodedA);
  const parsedB = parseKomikuIIIdentity(decodedB);
  if (parsedA.kind === "slug" && parsedB.kind === "slug") {
    return parsedA.slug === parsedB.slug;
  }
  if (parsedA.kind === "compound" && parsedB.kind === "compound") {
    return parsedA.numericId === parsedB.numericId && parsedA.slug === parsedB.slug;
  }

  const refs: Array<{ sourceId: string; mangaId: string }> = [
    { sourceId, mangaId: aMangaId },
    { sourceId, mangaId: bMangaId },
  ];
  for (const candidate of contextMangaIds) {
    refs.push({ sourceId, mangaId: candidate });
  }
  const aliases = buildKomikuIIAliasIndex(refs);
  const anchorA = resolveKomikuIIAliasKey(aMangaId, aliases);
  const anchorB = resolveKomikuIIAliasKey(bMangaId, aliases);
  return Boolean(anchorA && anchorB && anchorA === anchorB);
}
