// @vitest-environment node
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {fixtureTursoJwt} from "../../../../../scripts/__tests__/turso-jwt-fixture.mjs";
const state=vi.hoisted(()=>({get:vi.fn(),allowed:true,ensureReady:vi.fn(async()=>{})}));
vi.mock("@/server/lib/cache/redis",()=>({isRedisConfigured:true,isRedisCommandAllowed:()=>state.allowed,ensureRedisReady:state.ensureReady,redis:{get:state.get}}));
import {currentTursoCatalog,resetCatalogPointerForTests} from "../catalog-pointer";
const primary="a".repeat(64),standby="b".repeat(64);
const primaryToken=fixtureTursoJwt({a:"ro",id:"primary"}),standbyToken=fixtureTursoJwt({a:"ro",id:"standby"});
beforeEach(()=>{
  vi.resetAllMocks();resetCatalogPointerForTests();state.allowed=true;
  for(const [key,value] of Object.entries({
    YOMIRRA_MANGABAKA_METADATA:"permitted",YOMIRRA_TURSO_FREE_CONFIRMED:"yes",
    YOMIRRA_TURSO_POINTER_ENABLED:"yes",YOMIRRA_TURSO_URL:"https://primary-fixture.turso.io",
    YOMIRRA_TURSO_READ_TOKEN:primaryToken,YOMIRRA_TURSO_SNAPSHOT:primary,
    YOMIRRA_TURSO_STANDBY_URL:"https://standby-fixture.turso.io",
    YOMIRRA_TURSO_STANDBY_READ_TOKEN:standbyToken,YOMIRRA_TURSO_STANDBY_SNAPSHOT:standby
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
  expect((await currentTursoCatalog())?.token).toBe(standbyToken);
  vi.advanceTimersByTime(30001);
  expect((await currentTursoCatalog())?.token).toBe(primaryToken);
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
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "no");
  vi.stubEnv("YOMIRRA_TURSO_PREVIEW_PILOT", namespace);
  vi.stubEnv("YOMIRRA_TURSO_URL", "https://yomirra-catalog-76aa8abcf1d9-557b061677e8-org.region.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", primaryToken);
  vi.stubEnv("VERCEL_ENV", "production");
  expect(await currentTursoCatalog()).toBeNull();
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(await currentTursoCatalog()).toMatchObject({ namespace, snapshot: primary });
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", fixtureTursoJwt({ a: "rw" }));
  expect(await currentTursoCatalog()).toBeNull();
  expect(state.get).not.toHaveBeenCalled();
});

it("supports dual namespaces on shared Turso origin with staging pointer isolation and read-only token enforcement", async () => {
  const roToken = fixtureTursoJwt();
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
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", fixtureTursoJwt({ a: "rw" }));
  expect(await currentTursoCatalog()).toBeNull();
});

it("rejects opaque, malformed, and non-ro credentials on both non-namespaced slots", async () => {
  const [header, payload, signature] = primaryToken.split(".");
  const invalid = [
    "opaque-fixture", `${header}.${payload}`, `bad.${payload}.${signature}`,
    `${header}.eA.${signature}`, `${header}.${payload}=.${signature}`,
    `${header}.${payload}.`, `${header}.${payload}.c2ln`, `${header}.${payload}.${signature}+`,
    fixtureTursoJwt({ a: "ro" }, { alg: "none" }), fixtureTursoJwt({ a: "ro" }, { alg: "HS256" }),
    fixtureTursoJwt({ a: "rw" }), fixtureTursoJwt({ readOnly: true }),
  ];
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "no");
  for (const token of invalid) {
    vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", token);
    expect(await currentTursoCatalog()).toBeNull();
  }
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", primaryToken);
  expect(await currentTursoCatalog()).toMatchObject({ snapshot: primary });

  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "yes");
  for (const token of invalid) {
    vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", token);
    expect(await currentTursoCatalog()).toBeNull();
  }
  expect(state.get).not.toHaveBeenCalled();
});

it("logs a structured warning without throwing when Redis pointer lookup fails", async () => {
  const { logger } = await import("@/shared/logger");
  const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
  vi.stubEnv("YOMIRRA_TURSO_FREE_CONFIRMED", "yes");
  vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "yes");
  vi.stubEnv("YOMIRRA_TURSO_URL", "libsql://primary.example.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", primaryToken);
  vi.stubEnv("YOMIRRA_TURSO_SNAPSHOT", primary);
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_URL", "libsql://standby.example.turso.io");
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_READ_TOKEN", primaryToken);
  vi.stubEnv("YOMIRRA_TURSO_STANDBY_SNAPSHOT", "b".repeat(64));
  state.get.mockRejectedValueOnce(new Error("ECONNRESET"));

  expect(await currentTursoCatalog()).toBeNull();
  expect(warnSpy).toHaveBeenCalledWith(
    "Failed to read Turso catalog pointer from Redis",
    expect.objectContaining({ error: "ECONNRESET" }),
  );
  warnSpy.mockRestore();
});
