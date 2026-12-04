export function computeAsciiCharMasks(
  title: string,
  aliases?: readonly string[],
  authors?: readonly string[],
): { asciiCharMask: number; exact1CharMask: number };
export function serializeCatalogSearchText(title: string, aliases: readonly string[], authors: readonly string[]): string;
export function serializeCatalogFlatFields(
  aliases?: readonly string[],
  authors?: readonly string[],
): { normAliasesFlat: string; normAuthorsFlat: string };
export function backfillCatalogSearchText(db: V3SqliteMigrator): void;

export const SCHEMA_V3_VERSION: 3;

export const V3_TABLE_STATEMENTS: readonly string[];
export const V3_INDEX_STATEMENTS: readonly string[];
export const V3_TABLES_SQL: string;
export const V3_INDEXES_SQL: string;
export const V3_SCHEMA_SQL: string;
export const V3_FTS_TABLE_SQL: string;
export const V3_FTS_TRIGGER_STATEMENTS: readonly string[];
export function prefixFtsDdl(sql: string, namespace?: string): string;
export function applyV3FtsIndex(db: V3SqliteExecutor): void;

export interface V3SqliteStatement {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): unknown;
}

export interface V3SqliteExecutor {
  exec(sql: string): unknown;
}

export interface V3SqliteMigrator extends V3SqliteExecutor {
  prepare(sql: string): V3SqliteStatement;
}

export interface MigrateV3SchemaOptions {
  backfillNormalizedTitle?: boolean;
}

export interface MigrateV3SchemaResult {
  addedColumns: string[];
  backfilledTitles: number;
  createdIndexes: string[];
}

export interface ApplyV3SchemaOptions {
  withIndexes?: boolean;
  foreignKeys?: boolean;
}

export function applyV3Tables(
  db: V3SqliteExecutor,
  options?: Pick<ApplyV3SchemaOptions, "foreignKeys">
): void;

export function applyV3Indexes(db: V3SqliteExecutor): void;

export function applyV3Schema(
  db: V3SqliteExecutor,
  options?: ApplyV3SchemaOptions
): void;

export function migrateV3Schema(
  db: V3SqliteMigrator,
  options?: MigrateV3SchemaOptions
): MigrateV3SchemaResult;

export interface SynopsisInput {
  verifiedFirstPartyDescription?: boolean;
  synopsis_verified?: string | null;
  synopsisVerified?: string | null;
  description?: string | null;
}

export function extractVerifiedSynopsis(record: SynopsisInput | null | undefined): string | null;
