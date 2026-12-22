export interface CatalogSlot{origin:string;token:string;snapshot:string;namespace?:string}
export interface CatalogSlots{primary:CatalogSlot;standby:CatalogSlot|null;pointer:boolean}
export interface CatalogFreshnessAttestation{
  schemaVersion:1;
  provider:"mangabaka";
  license:"CC-BY-NC-SA-4.0";
  sourceSha256:string;
  createdAt:string;
  createdAtMs:number;
  lastVerifiedAt:string;
  verifiedAtMs:number;
  officialSha1:string;
}
export const CATALOG_POINTER_KEY:string;
export const CATALOG_STAGING_POINTER_KEY:string;
export const CATALOG_CF_STAGING_POINTER_KEY:string;
export const CATALOG_FRESHNESS_KEY_PREFIX:string;
export const MAX_CATALOG_FRESHNESS_MS:number;
export const VALID_TURSO_NAMESPACE_RE:RegExp;
export const SWITCH_CATALOG_LUA:string;
export const RENEW_CATALOG_FRESHNESS_LUA:string;
export const RENEW_READABLE_CATALOG_LUA:string;
export const RENEW_INACTIVE_READABLE_CATALOG_LUA:string;
export function resolveCatalogPointerKey(env?:Record<string,string|undefined>):string|null;
/** Checks token structure and the declared claim only; does not verify signature or permissions. */
export function isReadOnlyTursoJwt(token:unknown):boolean;
export function isSnapshot(value:unknown):value is string;
export function isOfficialSha1(value:unknown):value is string;
export function catalogFreshnessKey(snapshot:string):string;
export function configuredSlot(env:Record<string,string|undefined>,prefix:string):CatalogSlot|null;
export function catalogSlots(env:Record<string,string|undefined>):CatalogSlots|null;
export function selectCatalogSlot(slots:CatalogSlots|null,raw:unknown):CatalogSlot|null;
export function parseCatalogFreshnessAttestation(
  raw:unknown,
  options:{snapshot:string;createdAt?:string;now?:number}
):CatalogFreshnessAttestation;
export function encodeCatalogFreshnessAttestation(input:{
  sourceSha256:string;
  createdAt:string;
  lastVerifiedAt:string;
  officialSha1:string;
  now?:number;
}):{json:string;record:CatalogFreshnessAttestation;ttlMs:number};
export function parseReadableCatalogFreshness(raw:unknown,input:{
  snapshot:string;digest:string;createdAt:string;now?:number
}):number;
export interface ReadableSourceScope {
  verifiedSources:string[];
  excludedSources:string[];
  worksCount:number;
}
export function parseReadableCatalogEvidence(raw:unknown,input:{
  snapshot:string;digest:string;createdAt:string;now?:number
}):{verifiedAt:number;scope?:ReadableSourceScope};
export function encodeReadableCatalogFreshness(input:{
  snapshot:string;digest:string;createdAt:string;verifiedAt:number;scope?:ReadableSourceScope;now?:number
}):{json:string;ttlMs:number};
