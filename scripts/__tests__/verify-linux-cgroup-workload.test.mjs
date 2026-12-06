import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateCgroupSnapshot,
  parseEvents,
  parseStrictNonNegInt,
  validateRoutePayload,
} from "../verify-linux-cgroup-workload.mjs";

const VALID_SNAPSHOT_ID = "a".repeat(64);
const VALID_MEMORY_MAX = 536870912;

function validCatalogItem(overrides = {}) {
  return {
    workId: "work-solo-leveling",
    title: "Solo Leveling",
    isNsfw: false,
    isAvailable: true,
    bindings: [{ sourceId: "asurascans", sourceMangaId: "sl-1", isAvailable: true }],
    primaryBinding: { sourceId: "asurascans", sourceMangaId: "sl-1", isAvailable: true },
    ...overrides,
  };
}

function validCatalogPayload(overrides = {}) {
  return JSON.stringify({
    mode: "active",
    enabled: true,
    available: true,
    source: "turso-v3",
    snapshotId: VALID_SNAPSHOT_ID,
    items: [validCatalogItem()],
    ...overrides,
  });
}

function baseSnapshotInput(overrides = {}) {
  return {
    fsType: "cgroup2fs",
    expectMemoryMaxBytes: VALID_MEMORY_MAX,
    memoryMaxRaw: String(VALID_MEMORY_MAX),
    memoryPeakRaw: "268435456",
    memoryCurrentRaw: "134217728",
    swapMaxRaw: "0",
    eventsText: "low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n",
    healthy: true,
    allRoutesOk: true,
    allPayloadsValid: true,
    ...overrides,
  };
}

test("parseStrictNonNegInt strictly accepts non-negative safe integers only", () => {
  assert.equal(parseStrictNonNegInt("0"), 0);
  assert.equal(parseStrictNonNegInt("536870912"), 536870912);
  assert.equal(parseStrictNonNegInt(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);

  assert.equal(parseStrictNonNegInt(""), null);
  assert.equal(parseStrictNonNegInt("max"), null);
  assert.equal(parseStrictNonNegInt("-1"), null);
  assert.equal(parseStrictNonNegInt("1.5"), null);
  assert.equal(parseStrictNonNegInt(" 10"), null);
  assert.equal(parseStrictNonNegInt("10\n"), null);
  assert.equal(parseStrictNonNegInt("0x10"), null);
  assert.equal(parseStrictNonNegInt("9007199254740992"), null);
  assert.equal(parseStrictNonNegInt(null), null);
  assert.equal(parseStrictNonNegInt(undefined), null);
  assert.equal(parseStrictNonNegInt(123), null);
});

test("parseEvents fails closed on missing, empty, or malformed cgroup memory.events", () => {
  assert.equal(parseEvents(null), null);
  assert.equal(parseEvents(undefined), null);
  assert.equal(parseEvents(""), null);
  assert.equal(parseEvents("   \n\t "), null);
  assert.equal(parseEvents("oom\n"), null);
  assert.equal(parseEvents("low 0\noom max\n"), null);
  assert.equal(parseEvents("low 0\noom -1\n"), null);
  assert.equal(parseEvents("__proto__ 0\noom 0\n"), null);

  assert.deepEqual(parseEvents("low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\n"), {
    low: 0,
    high: 0,
    max: 0,
    oom: 0,
    oom_kill: 0,
  });
  assert.deepEqual(parseEvents("max 2\noom 0\noom_kill 0\noom_group_kill 1\n"), {
    max: 2,
    oom: 0,
    oom_kill: 0,
    oom_group_kill: 1,
  });
});

test("evaluateCgroupSnapshot fails closed when memory.events, memory.peak, or required keys are missing", () => {
  const missingEvents = evaluateCgroupSnapshot(baseSnapshotInput({ eventsText: null }));
  assert.equal(missingEvents.gates.cgroupCountersReadable, false);
  assert.equal(missingEvents.gates.noOomEvents, false);
  assert.equal(missingEvents.allGatesPassed, false);

  const missingPeak = evaluateCgroupSnapshot(baseSnapshotInput({ memoryPeakRaw: null }));
  assert.equal(missingPeak.gates.cgroupCountersReadable, false);
  assert.equal(missingPeak.gates.peakBelowLimit, false);
  assert.equal(missingPeak.allGatesPassed, false);

  for (const incompleteEvents of [
    "low 0\nhigh 0\nmax 0\noom_kill 0\n",
    "low 0\nhigh 0\nmax 0\noom 0\n",
    "low 0\nhigh 0\noom 0\noom_kill 0\n",
  ]) {
    const res = evaluateCgroupSnapshot(baseSnapshotInput({ eventsText: incompleteEvents }));
    assert.equal(res.gates.cgroupCountersReadable, false, `expected unreadable for: ${incompleteEvents}`);
    assert.equal(res.allGatesPassed, false, `expected allGatesPassed=false for: ${incompleteEvents}`);
  }
});

test("evaluateCgroupSnapshot fails noOomEvents when oom, oom_kill, or oom_group_kill is non-zero", () => {
  for (const eventsText of [
    "low 0\nhigh 0\nmax 1\noom 1\noom_kill 0\n",
    "low 0\nhigh 0\nmax 1\noom 0\noom_kill 1\n",
    "low 0\nhigh 0\nmax 1\noom 0\noom_kill 0\noom_group_kill 1\n",
  ]) {
    const res = evaluateCgroupSnapshot(baseSnapshotInput({ eventsText }));
    assert.equal(res.gates.cgroupCountersReadable, true);
    assert.equal(res.gates.noOomEvents, false, `expected noOomEvents=false for: ${eventsText}`);
    assert.equal(res.allGatesPassed, false);
  }
});

test("evaluateCgroupSnapshot enforces swapMax=0, peak < max, cgroup2fs, and allPayloadsValid", () => {
  const valid = evaluateCgroupSnapshot(baseSnapshotInput());
  assert.equal(valid.allGatesPassed, true);
  assert.deepEqual(valid.gates, {
    cgroupV2: true,
    cgroupCountersReadable: true,
    memoryMaxEnforced: true,
    serverHealthy: true,
    allRequestsHttp200: true,
    allPayloadsValid: true,
    noOomEvents: true,
    peakBelowLimit: true,
  });

  const swapEnabled = evaluateCgroupSnapshot(baseSnapshotInput({ swapMaxRaw: "max" }));
  assert.equal(swapEnabled.gates.cgroupCountersReadable, false);
  assert.equal(swapEnabled.allGatesPassed, false);

  const peakAtLimit = evaluateCgroupSnapshot(
    baseSnapshotInput({ memoryPeakRaw: String(VALID_MEMORY_MAX) }),
  );
  assert.equal(peakAtLimit.gates.peakBelowLimit, false);
  assert.equal(peakAtLimit.allGatesPassed, false);

  const notCgroup2 = evaluateCgroupSnapshot(baseSnapshotInput({ fsType: "tmpfs" }));
  assert.equal(notCgroup2.gates.cgroupV2, false);
  assert.equal(notCgroup2.allGatesPassed, false);

  const badPayloads = evaluateCgroupSnapshot(baseSnapshotInput({ allPayloadsValid: false }));
  assert.equal(badPayloads.gates.allPayloadsValid, false);
  assert.equal(badPayloads.allGatesPassed, false);
});

test("validateRoutePayload enforces health, manifest, catalog, and HTML contracts", () => {
  assert.equal(validateRoutePayload("/api/health/live", 200, '{"status":"ok"}').ok, true);
  assert.equal(validateRoutePayload("/api/health/live", 200, '{"status":"degraded"}').ok, false);

  assert.equal(validateRoutePayload("/api/health", 200, '{"status":"ok","redis":"ok"}').ok, true);
  assert.equal(validateRoutePayload("/api/health", 200, '{"status":"degraded","redis":"ok"}').ok, false);
  assert.equal(validateRoutePayload("/api/health", 200, '{"status":"ok","redis":"down"}').ok, false);
  assert.equal(validateRoutePayload("/api/health", 503, '{"status":"degraded","redis":"down"}').ok, false);

  assert.equal(
    validateRoutePayload("/manifest.webmanifest", 200, '{"name":"Yomirra","start_url":"/"}').ok,
    true,
  );
  assert.equal(validateRoutePayload("/manifest.webmanifest", 200, '{"name":"Yomirra"}').ok, false);
  assert.equal(
    validateRoutePayload("/manifest.webmanifest", 200, '{"name":"Yomirra","start_url":"   "}').ok,
    false,
  );

  // Catalog contracts
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true",
      200,
      validCatalogPayload(),
    ).ok,
    true,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular",
      200,
      validCatalogPayload({ mode: "off", enabled: false }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true",
      200,
      validCatalogPayload({ items: [] }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true",
      200,
      validCatalogPayload({ items: [validCatalogItem({ primaryBinding: null })] }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular&onlyAvailable=true",
      200,
      validCatalogPayload({ items: [validCatalogItem({ bindings: [] })] }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular",
      200,
      validCatalogPayload({ items: [validCatalogItem({ isNsfw: true })] }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?q=solo%20leveling&pageSize=10",
      200,
      validCatalogPayload({ items: [] }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?q=fantasy%20academy%20magic&pageSize=5",
      200,
      validCatalogPayload({ items: [], semantic: { enabled: true, applied: true } }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?q=fantasy%20academy%20magic&pageSize=5",
      200,
      validCatalogPayload({ items: [], semantic: { enabled: false, applied: false } }),
    ).ok,
    true,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular",
      200,
      validCatalogPayload({ source: "sqlite-v3" }),
    ).ok,
    false,
  );
  assert.equal(
    validateRoutePayload(
      "/api/catalog/query?page=1&pageSize=6&sort=popular",
      200,
      validCatalogPayload({ snapshotId: "not-a-sha256" }),
    ).ok,
    false,
  );

  // HTML contracts
  const pad = "x".repeat(600);
  for (const htmlRoute of ["/", "/popular", "/library", "/search", "/sources"]) {
    assert.equal(
      validateRoutePayload(htmlRoute, 200, `<!DOCTYPE html><html><body>${pad}</body></html>`).ok,
      true,
    );
    assert.equal(
      validateRoutePayload(htmlRoute, 200, "<!DOCTYPE html><html><body>short</body></html>").ok,
      false,
    );
    assert.equal(validateRoutePayload(htmlRoute, 200, pad).ok, false);
    assert.equal(
      validateRoutePayload(
        htmlRoute,
        200,
        `<!DOCTYPE html><html><body>${pad}Application error: a server-side exception</body></html>`,
      ).ok,
      false,
    );
    assert.equal(
      validateRoutePayload(
        htmlRoute,
        200,
        `<!DOCTYPE html><html><body>${pad}NEXT_HTTP_ERROR_FALLBACK;500</body></html>`,
      ).ok,
      false,
    );
    assert.equal(
      validateRoutePayload(
        htmlRoute,
        200,
        `<!DOCTYPE html><html><body>${pad}NEXT_HTTP_ERROR_FALLBACK;404</body></html>`,
      ).ok,
      false,
    );
  }
});
