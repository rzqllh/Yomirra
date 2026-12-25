import test from "node:test";
import assert from "node:assert/strict";
import { catalogSlots, configuredSlot, resolveCatalogPointerKey, CATALOG_POINTER_KEY } from "../../src/server/lib/metadata/catalog-slots.mjs";
import { fixtureTursoJwt } from "./turso-jwt-fixture.mjs";

const env = {
  YOMIRRA_TURSO_FREE_CONFIRMED: "yes",
  YOMIRRA_TURSO_URL: "libsql://catalog-test.turso.io",
  YOMIRRA_TURSO_READ_TOKEN: fixtureTursoJwt({ a: "ro" }),
  YOMIRRA_TURSO_SNAPSHOT: "a".repeat(64),
  YOMIRRA_TURSO_NAMESPACE: "yv3read_012345abcdef_a_",
};

test("slot schema admits canonical read-only configuration without runtime packages", () => {
  assert.equal(configuredSlot(env, "YOMIRRA_TURSO")?.origin, "https://catalog-test.turso.io");
  assert.equal(catalogSlots(env)?.primary.snapshot, env.YOMIRRA_TURSO_SNAPSHOT);
  assert.equal(resolveCatalogPointerKey({}), CATALOG_POINTER_KEY);
});

test("malformed slot fields and pointer values fail closed", () => {
  assert.equal(configuredSlot({ ...env, YOMIRRA_TURSO_NAMESPACE: 42 }, "YOMIRRA_TURSO"), null);
  assert.equal(configuredSlot({ ...env, YOMIRRA_TURSO_URL: "file:///tmp/a" }, "YOMIRRA_TURSO"), null);
  assert.equal(catalogSlots({ ...env, YOMIRRA_TURSO_FREE_CONFIRMED: true }), null);
  assert.equal(resolveCatalogPointerKey({ YOMIRRA_CATALOG_POINTER_KEY: [CATALOG_POINTER_KEY] }), null);
});
