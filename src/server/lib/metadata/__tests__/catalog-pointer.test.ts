// @vitest-environment node
import {beforeEach,afterEach,it,expect,vi} from "vitest";
const state=vi.hoisted(()=>({get:vi.fn(),allowed:true,ensureReady:vi.fn(async()=>{})}));
vi.mock("@/server/lib/cache/redis",()=>({isRedisConfigured:true,isRedisCommandAllowed:()=>state.allowed,ensureRedisReady:state.ensureReady,redis:{get:state.get}}));
import {currentTursoCatalog,resetCatalogPointerForTests} from "../catalog-pointer";
const primary="a".repeat(64),standby="b".repeat(64);
beforeEach(()=>{
  vi.resetAllMocks();resetCatalogPointerForTests();state.allowed=true;
  for(const [key,value] of Object.entries({
    YOMIRRA_MANGABAKA_METADATA:"permitted",YOMIRRA_TURSO_FREE_CONFIRMED:"yes",
    YOMIRRA_TURSO_POINTER_ENABLED:"yes",YOMIRRA_TURSO_URL:"https://primary-fixture.turso.io",
    YOMIRRA_TURSO_READ_TOKEN:"primary-secret",YOMIRRA_TURSO_SNAPSHOT:primary,
    YOMIRRA_TURSO_STANDBY_URL:"https://standby-fixture.turso.io",
    YOMIRRA_TURSO_STANDBY_READ_TOKEN:"standby-secret",YOMIRRA_TURSO_STANDBY_SNAPSHOT:standby
  }))vi.stubEnv(key,value);
});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();resetCatalogPointerForTests();});
it("retains original config without opt-in and rejects partial standby config",async()=>{
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED","");
  expect((await currentTursoCatalog())?.snapshot).toBe(primary);
  expect(state.get).not.toHaveBeenCalled();
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED","yes");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN","");
  expect(await currentTursoCatalog()).toBeNull();
});
it("observes atomic slot changes and rollback with bounded refresh",async()=>{
  vi.useFakeTimers();state.get.mockResolvedValueOnce(null).mockResolvedValueOnce(standby).mockResolvedValueOnce(primary);
  expect((await currentTursoCatalog())?.snapshot).toBe(primary);
  expect((await currentTursoCatalog())?.snapshot).toBe(primary);
  expect(state.get).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(30001);
  expect((await currentTursoCatalog())?.token).toBe("standby-secret");
  vi.advanceTimersByTime(30001);
  expect((await currentTursoCatalog())?.token).toBe("primary-secret");
  expect(state.get).toHaveBeenCalledTimes(3);
});
it("fails closed for unknown pointer and unavailable Redis",async()=>{
  state.get.mockResolvedValueOnce("https://untrusted.example");
  expect(await currentTursoCatalog()).toBeNull();
  resetCatalogPointerForTests();state.get.mockRejectedValueOnce(Error("offline"));
  expect(await currentTursoCatalog()).toBeNull();
  state.allowed=false;
  expect(await currentTursoCatalog()).toBeNull();
});
it("accepts regional Turso Cloud hostnames for primary and standby slots",async()=>{
  vi.stubEnv("YOMIRRA_TURSO_URL","libsql://primary-fixture.aws-ap-southeast-1.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_URL","libsql://standby-fixture.aws-ap-southeast-1.turso.io");
  state.get.mockResolvedValueOnce(standby);
  const active=await currentTursoCatalog();
  expect(active?.origin).toBe("https://standby-fixture.aws-ap-southeast-1.turso.io");
  expect(active?.snapshot).toBe(standby);
});

it("accepts an authorized pilot only on Preview with a read-only token", async () => {
  const namespace = "yv3pilot_0123456789ab_b_";
  const token = (access: string) => `fixture.${Buffer.from(JSON.stringify({ a: access })).toString("base64url")}.fixture`;
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "no");
  vi.stubEnv("YOMIRRA_TURSO_PREVIEW_PILOT", namespace);
  vi.stubEnv("YOMIRRA_TURSO_URL", "https://yomirra-catalog-76aa8abcf1d9-557b061677e8-org.region.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", token("ro"));
  vi.stubEnv("VERCEL_ENV", "production");
  expect(await currentTursoCatalog()).toBeNull();
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await currentTursoCatalog()).toMatchObject({ namespace, snapshot: primary });
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", token("rw"));
  expect(await currentTursoCatalog()).toBeNull();
  expect(state.get).not.toHaveBeenCalled();
});

it("supports dual namespaces on shared Turso origin with staging pointer isolation and read-only token enforcement", async () => {
  const token = (access: string) => `fixture.${Buffer.from(JSON.stringify({ a: access })).toString("base64url")}.fixture`;
  const roToken = token("ro");
  vi.stubEnv("YOMIRRA_CATALOG_POINTER_KEY", "yomirra:staging:catalog:active-snapshot:v1");
  vi.stubEnv("YOMIRRA_TURSO_URL", "https://shared-stage.aws-ap-southeast-1.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_URL", "https://shared-stage.aws-ap-southeast-1.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", roToken);
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", roToken);
  vi.stubEnv("YOMIRRA_TURSO_NAMESPACE", "yv3stage_a_");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_NAMESPACE", "yv3stage_b_");

  state.get.mockResolvedValueOnce(standby);
  const resolved = await currentTursoCatalog();
  expect(resolved).toMatchObject({ namespace: "yv3stage_b_", snapshot: standby });
  expect(state.get).toHaveBeenCalledWith("yomirra:staging:catalog:active-snapshot:v1");

  // Rejects arbitrary/untrusted pointer keys or write tokens on namespaced slots
  resetCatalogPointerForTests();
  vi.stubEnv("YOMIRRA_CATALOG_POINTER_KEY", "yomirra:arbitrary:evil");
  expect(await currentTursoCatalog()).toBeNull();

  vi.stubEnv("YOMIRRA_CATALOG_POINTER_KEY", "yomirra:staging:catalog:active-snapshot:v1");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", token("rw"));
  expect(await currentTursoCatalog()).toBeNull();
});

it("rejects non-namespaced rw or malformed JWT tokens while allowing non-namespaced ro JWTs and legacy non-JWT test fixtures", async () => {
  const jwt = (payload: Record<string, unknown>) =>
    `eyJhbGciOiJFZERTQSJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "no");
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", jwt({ a: "rw" }));
  expect(await currentTursoCatalog()).toBeNull();

  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", "bad.jwt.payload");
  expect(await currentTursoCatalog()).toBeNull();

  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", jwt({ a: "ro" }));
  expect(await currentTursoCatalog()).toMatchObject({ snapshot: primary });

  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "yes");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", jwt({ a: "rw" }));
  expect(await currentTursoCatalog()).toBeNull();
});
