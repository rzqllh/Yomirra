/** Shared runtime/operator slot and freshness contract; credentials never enter Redis keys or payloads. */
export const CATALOG_POINTER_KEY="yomirra:catalog:active-snapshot:v1";
export const CATALOG_STAGING_POINTER_KEY="yomirra:staging:catalog:active-snapshot:v1";
export const CATALOG_CF_STAGING_POINTER_KEY="yomirra:cf-staging:catalog:active-snapshot:v1";
export const CATALOG_FRESHNESS_KEY_PREFIX="yomirra:catalog:freshness:v1:";
export const MAX_CATALOG_FRESHNESS_MS=7*24*60*60*1000;
export const VALID_TURSO_NAMESPACE_RE=/^(?:yv3(?:pilot|read)_[a-f0-9]{12}_[ab]_|yv3stage_[ab]_|yv3_[ab]_)$/;
const VALID_POINTER_KEY_RE=/^yomirra:(?:staging:|cf-staging:)?catalog:active-snapshot:v1$/;
// These schemas also run in dependency-free operator scripts.
const slotEnvSchema={
  token:{required:true},snapshot:{required:true,pattern:/^[a-f0-9]{64}$/},namespace:{},url:{required:true},
};
const slotPolicySchema={
  YOMIRRA_TURSO_FREE_CONFIRMED:{},YOMIRRA_TURSO_PREVIEW_PILOT:{},YOMIRRA_MANGABAKA_METADATA:{},
  VERCEL_ENV:{},YOMIRRA_TURSO_POINTER_ENABLED:{},
};
function parseStringFields(input,schema){
  if(!input||typeof input!=="object")return null;
  const data={};
  for(const [key,rule] of Object.entries(schema)){
    const value=input[key];
    if(value===undefined&&!rule.required)continue;
    if(typeof value!=="string"||(rule.pattern&&!rule.pattern.test(value)))return null;
    data[key]=value;
  }
  return data;
}
export const isSnapshot=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
export const isOfficialSha1=value=>typeof value==="string"&&/^[a-f0-9]{40}$/.test(value);
const ISO_UTC_RE=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/;
export function resolveCatalogPointerKey(env){
  const raw=env?.YOMIRRA_CATALOG_POINTER_KEY;
  if(raw===undefined||raw==="")return CATALOG_POINTER_KEY;
  return typeof raw==="string"&&VALID_POINTER_KEY_RE.test(raw)?raw:null;
}
export function isReadOnlyTursoJwt(token){
  if(typeof token!=="string")return false;
  const parts=token.split(".");
  if(parts.length!==3||!parts.every(Boolean))return false;
  const [header,payload,signature]=parts.map(part=>Buffer.from(part,"base64url"));
  if(signature.length!==64||![header,payload,signature].every((bytes,index)=>bytes.toString("base64url")===parts[index]))return false;
  try{
    const utf8=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
    const jose=JSON.parse(utf8.decode(header));
    const claims=JSON.parse(utf8.decode(payload));
    return jose?.alg==="EdDSA"&&(jose.typ===undefined||jose.typ==="JWT")&&jose.crit===undefined&&jose.b64===undefined&&claims?.a==="ro";
  }catch{return false;}
}
export function catalogFreshnessKey(snapshot){
  if(!isSnapshot(snapshot))throw Error("Invalid catalog snapshot identifier");
  return CATALOG_FRESHNESS_KEY_PREFIX+snapshot;
}
export function configuredSlot(env,prefix){
  const parsed=parseStringFields({token:env[prefix+"_READ_TOKEN"],snapshot:env[prefix+"_SNAPSHOT"],namespace:env[prefix+"_NAMESPACE"],url:env[prefix+"_URL"]},slotEnvSchema);
  if(!parsed)return null;
  const {token,snapshot,namespace:nsRaw,url}=parsed;
  const namespace=typeof nsRaw==="string"&&nsRaw.trim()?nsRaw.trim():undefined;
  if(namespace&&!VALID_TURSO_NAMESPACE_RE.test(namespace))return null;
  if(!isSnapshot(snapshot)||!isReadOnlyTursoJwt(token))return null;
  try{
    const u=new URL(url.replace(/^(?:libsql|turso):\/\//,"https://"));
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||u.pathname!=="/"||
       !/^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.turso\.io$/.test(u.hostname))return null;
    return {origin:u.origin,token,snapshot,...(namespace?{namespace}:{})};
  }catch{return null;}
}
export function catalogSlots(env){
  const flags=parseStringFields(env,slotPolicySchema);
  if(!flags)return null;
  if(flags.YOMIRRA_TURSO_FREE_CONFIRMED!=="yes")return null;
  if(!resolveCatalogPointerKey(env))return null;
  const primary=configuredSlot(env,"YOMIRRA_TURSO");
  if(!primary)return null;
  if(flags.YOMIRRA_TURSO_PREVIEW_PILOT){
    const namespace=flags.YOMIRRA_TURSO_PREVIEW_PILOT;
    if(flags.YOMIRRA_MANGABAKA_METADATA!=="permitted"||flags.VERCEL_ENV!=="preview"||flags.YOMIRRA_TURSO_POINTER_ENABLED==="yes"||
       !/^yv3pilot_[a-f0-9]{12}_b_$/.test(namespace)||
       !/^https:\/\/yomirra-catalog-76aa8abcf1d9-557b061677e8(?:-[a-z0-9]+)?(?:\.[a-z0-9-]+)?\.turso\.io$/.test(primary.origin))return null;
    return {primary:{...primary,namespace},standby:null,pointer:false};
  }
  if(!primary.namespace&&flags.YOMIRRA_MANGABAKA_METADATA!=="permitted")return null;
  if(flags.YOMIRRA_TURSO_POINTER_ENABLED!=="yes")return {primary,standby:null,pointer:false};
  const standby=configuredSlot(env,"YOMIRRA_TURSO_STANDBY");
  if(!standby||standby.snapshot===primary.snapshot)return null;
  if(!standby.namespace&&flags.YOMIRRA_MANGABAKA_METADATA!=="permitted")return null;
  const distinctOrigins=standby.origin!==primary.origin;
  const distinctNamespaces=Boolean(primary.namespace&&standby.namespace&&primary.namespace!==standby.namespace);
  if(!distinctOrigins&&!distinctNamespaces)return null;
  return {primary,standby,pointer:true};
}
export function selectCatalogSlot(slots,raw){
  if(!slots)return null;
  if(!slots.pointer)return slots.primary;
  if(raw===null||raw===slots.primary.snapshot)return slots.primary;
  if(raw===slots.standby?.snapshot)return slots.standby;
  return null;
}
export function parseCatalogFreshnessAttestation(raw,{snapshot,createdAt,now=Date.now()}={}){
  if(!isSnapshot(snapshot)||typeof raw!=="string"||!raw.trim()||Buffer.byteLength(raw,"utf8")>1024||!Number.isFinite(now))
    throw Error("Malformed catalog freshness attestation");
  let parsed;
  try{parsed=JSON.parse(raw);}catch{throw Error("Malformed catalog freshness attestation");}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("Malformed catalog freshness attestation");
  if(parsed.schema_version!==1||parsed.provider!=="mangabaka"||parsed.license!=="CC-BY-NC-SA-4.0"||
     parsed.source_sha256!==snapshot||!isOfficialSha1(parsed.official_sha1))
    throw Error("Mismatched catalog freshness attestation");
  if(typeof parsed.created_at!=="string"||!ISO_UTC_RE.test(parsed.created_at)||
     (createdAt!==undefined&&parsed.created_at!==createdAt))
    throw Error("Mismatched catalog freshness created_at");
  if(typeof parsed.last_verified_at!=="string"||!ISO_UTC_RE.test(parsed.last_verified_at))
    throw Error("Malformed catalog freshness timestamp");
  const createdAtMs=Date.parse(parsed.created_at);
  const verifiedAtMs=Date.parse(parsed.last_verified_at);
  if(!Number.isFinite(createdAtMs)||!Number.isFinite(verifiedAtMs)||
     !Number.isSafeInteger(parsed.verified_epoch_ms)||parsed.verified_epoch_ms!==verifiedAtMs)
    throw Error("Malformed catalog freshness epoch");
  if(createdAtMs>now||verifiedAtMs>now||verifiedAtMs<createdAtMs)
    throw Error("Future-dated or out-of-order catalog freshness attestation");
  if(now-verifiedAtMs>MAX_CATALOG_FRESHNESS_MS)
    throw Error("Expired catalog freshness attestation");
  return {
    schemaVersion:1,
    provider:"mangabaka",
    license:"CC-BY-NC-SA-4.0",
    sourceSha256:parsed.source_sha256,
    createdAt:parsed.created_at,
    createdAtMs,
    lastVerifiedAt:parsed.last_verified_at,
    verifiedAtMs,
    officialSha1:parsed.official_sha1,
  };
}
export function encodeCatalogFreshnessAttestation({sourceSha256,createdAt,lastVerifiedAt,officialSha1,now=Date.now()}){
  const verifiedEpochMs=Date.parse(String(lastVerifiedAt??""));
  const payload=JSON.stringify({
    schema_version:1,
    provider:"mangabaka",
    license:"CC-BY-NC-SA-4.0",
    source_sha256:sourceSha256,
    created_at:createdAt,
    last_verified_at:lastVerifiedAt,
    verified_epoch_ms:verifiedEpochMs,
    official_sha1:officialSha1,
  });
  const record=parseCatalogFreshnessAttestation(payload,{snapshot:sourceSha256,createdAt,now});
  const ttlMs=MAX_CATALOG_FRESHNESS_MS-(now-record.verifiedAtMs);
  if(!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>MAX_CATALOG_FRESHNESS_MS)
    throw Error("Invalid catalog freshness TTL");
  return {json:payload,record,ttlMs};
}
export function parseReadableCatalogEvidence(raw,{snapshot,digest,createdAt,now=Date.now()}){
  if(!isSnapshot(snapshot)||!isSnapshot(digest)||typeof raw!=="string"||Buffer.byteLength(raw,"utf8")>1024)
    throw Error("Malformed readable freshness receipt");
  const parsed=JSON.parse(raw);
  if(![2,3].includes(parsed?.schema_version)||parsed.provider!=="yomirra"||parsed.snapshot!==snapshot||
     parsed.source_sha256!==digest||parsed.created_at!==createdAt||
     typeof parsed.verified_at!=="string"||!ISO_UTC_RE.test(parsed.verified_at))
    throw Error("Mismatched readable freshness receipt");
  const verifiedAt=Date.parse(parsed.verified_at);
  if(!Number.isSafeInteger(verifiedAt)||verifiedAt!==parsed.verified_epoch_ms||
     !Number.isFinite(Date.parse(createdAt))||verifiedAt<Date.parse(createdAt)||verifiedAt>now||
     now-verifiedAt>=MAX_CATALOG_FRESHNESS_MS)
    throw Error("Invalid or expired readable freshness receipt");
  if(parsed.schema_version===2 && parsed.scope===undefined)return {verifiedAt};
  const {verifiedSources,excludedSources,worksCount}=parsed.scope??{};
  if(parsed.schema_version!==3||!Array.isArray(verifiedSources)||!verifiedSources.length||
     !Array.isArray(excludedSources)||!excludedSources.length||
     !Number.isSafeInteger(worksCount)||worksCount<1)
    throw Error("Invalid readable source scope");
  const ids=[...verifiedSources,...excludedSources];
  if(new Set(ids).size!==ids.length||ids.some(id=>typeof id!=="string"||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)))
    throw Error("Invalid readable source scope");
  return {verifiedAt,scope:{verifiedSources,excludedSources,worksCount}};
}
// Timestamp-only consumers cannot safely authorize a source-restricted snapshot.
export function parseReadableCatalogFreshness(raw,input){
  const evidence=parseReadableCatalogEvidence(raw,input);
  if(evidence.scope)throw Error("Readable freshness is source-restricted");
  return evidence.verifiedAt;
}
export function encodeReadableCatalogFreshness({snapshot,digest,createdAt,verifiedAt,scope,now=Date.now()}){
  const json=JSON.stringify({
    schema_version:scope?3:2,provider:"yomirra",snapshot,source_sha256:digest,created_at:createdAt,scope,
    verified_at:new Date(verifiedAt).toISOString(),verified_epoch_ms:verifiedAt,
  });
  parseReadableCatalogEvidence(json,{snapshot,digest,createdAt,now});
  return {json,ttlMs:MAX_CATALOG_FRESHNESS_MS-(now-verifiedAt)};
}
export const SWITCH_CATALOG_LUA=`
local current=redis.call('GET',KEYS[1])
if not current then current=ARGV[3] end
if current~=ARGV[1] then return 0 end
redis.call('SET',KEYS[1],ARGV[2])
return 1
`;
export const RENEW_CATALOG_FRESHNESS_LUA=`
if ARGV[1]=='1' then
  local current=redis.call('GET',KEYS[1])
  if not current then current=ARGV[3] end
  if current~=ARGV[2] then return {0,'ACTIVE_SNAPSHOT_MISMATCH'} end
end
local existing=redis.call('GET',KEYS[2])
if existing then
  local ok,prev=pcall(cjson.decode,existing)
  if not ok or type(prev)~='table' then return {0,'CORRUPT_EXISTING_ATTESTATION'} end
  if prev.schema_version~=1 or prev.provider~='mangabaka' or prev.license~='CC-BY-NC-SA-4.0' or prev.source_sha256~=ARGV[2] or prev.created_at~=ARGV[4] or prev.official_sha1~=ARGV[5] then
    return {0,'IDENTITY_MISMATCH'}
  end
  local prev_ms=tonumber(prev.verified_epoch_ms)
  local next_ms=tonumber(ARGV[6])
  if not prev_ms or not next_ms or next_ms<=prev_ms then
    return {0,'STALE_OR_CONCURRENT_RENEWAL'}
  end
end
local ttl=tonumber(ARGV[8])
if not ttl or ttl<=0 or ttl>604800000 then return {0,'INVALID_TTL'} end
redis.call('SET',KEYS[2],ARGV[7],'PX',ttl)
return {1,'RENEWED'}
`;
export const RENEW_READABLE_CATALOG_LUA=`
local current=redis.call('GET',KEYS[1])
if not current then current=ARGV[2] end
if current~=ARGV[1] then return 0 end
local existing=redis.call('GET',KEYS[2])
if existing then
  local ok,prev=pcall(cjson.decode,existing)
  if not ok or type(prev)~='table' or (prev.schema_version~=2 and prev.schema_version~=3) or prev.provider~='yomirra' or
    prev.snapshot~=ARGV[1] or prev.source_sha256~=ARGV[3] or prev.created_at~=ARGV[4] then return 0 end
  local prev_ms=tonumber(prev.verified_epoch_ms)
  if not prev_ms or prev_ms>=tonumber(ARGV[5]) then return 0 end
end
local ttl=tonumber(ARGV[7])
if not ttl or ttl<=0 or ttl>604800000 then return 0 end
redis.call('SET',KEYS[2],ARGV[6],'PX',ttl)
return 1
`;
export const RENEW_INACTIVE_READABLE_CATALOG_LUA=`
local current=redis.call('GET',KEYS[1])
if not current then current=ARGV[2] end
if current==ARGV[1] or current~=ARGV[3] then return 0 end
local existing=redis.call('GET',KEYS[2])
if existing then
  local ok,prev=pcall(cjson.decode,existing)
  if not ok or type(prev)~='table' or (prev.schema_version~=2 and prev.schema_version~=3) or prev.provider~='yomirra' or
    prev.snapshot~=ARGV[1] or prev.source_sha256~=ARGV[4] or prev.created_at~=ARGV[5] then return 0 end
  local prev_ms=tonumber(prev.verified_epoch_ms)
  if not prev_ms or prev_ms>=tonumber(ARGV[6]) then return 0 end
end
local ttl=tonumber(ARGV[8])
if not ttl or ttl<=0 or ttl>604800000 then return 0 end
redis.call('SET',KEYS[2],ARGV[7],'PX',ttl)
return 1
`;
