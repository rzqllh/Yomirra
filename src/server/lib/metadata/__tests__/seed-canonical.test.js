// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { parseSeedArgs, runSeedCanonical } from "../../../../../scripts/seed-canonical.mjs";
import { MemoryCanonicalStore } from "../../sources/canonical-store";
import { resolveCanonicalCandidate } from "../../sources/canonical-matcher";
import { createTursoWriteClientFromEnv } from "../turso-write";
import { GeminiGateway } from "../../ai/gemini-gateway";

function token(claims) {
  return ["header", JSON.stringify(claims), "signature"]
    .map((part) => Buffer.from(part).toString("base64url"))
    .join(".");
}

const validEnv = {
  YOMIRRA_TURSO_URL: "libsql://seed-test.turso.io",
  YOMIRRA_TURSO_WRITE_TOKEN: token({ a: "rw" }),
};

function makeRuntime({ adapters, manifests, registry }) {
  const upstreamGenerate = vi.fn(async () => {
    throw new Error("live AI must never be called during seeding");
  });

  class SpyDisabledGateway extends GeminiGateway {
    constructor(options) {
      super({ ...options, upstream: { generate: upstreamGenerate }, enabled: false });
    }
  }

  return {
    upstreamGenerate,
    runtime: {
      getEnabledSourceManifests: () => manifests,
      sourceRegistry: registry,
      sourceManager: {
        getSource: async (id) => {
          const adapter = adapters[id];
          if (!adapter) throw new Error(`missing adapter ${id}`);
          return adapter;
        },
      },
      resolveCanonicalCandidate,
      createTursoWriteClientFromEnv,
      TursoCanonicalStore: MemoryCanonicalStore,
      GeminiGateway: SpyDisabledGateway,
    },
  };
}

const sampleManifests = [
  { id: "source-a", language: "id" },
  { id: "source-b", language: "en" },
  { id: "source-nsfw", language: "en" },
];

const sampleRegistry = [
  { id: "source-a", isNsfw: false },
  { id: "source-b", isNsfw: false },
  { id: "source-nsfw", isNsfw: true },
];

function sampleAdapters() {
  return {
    "source-a": {
      getPopular: vi.fn(async () => ({
        mangas: [
          { id: "alpha-1", title: "Alpha Hero", coverUrl: "https://a.test/1.jpg", format: "Manhwa", status: "ONGOING", latestChapter: "Chapter 12" },
          { id: "alpha-2", title: "Beta Quest", coverUrl: "https://a.test/2.jpg", format: "Manga", status: "COMPLETED" },
        ],
        hasNextPage: false,
      })),
      getLatest: vi.fn(async () => ({
        mangas: [
          { id: "alpha-1", title: "Alpha Hero", coverUrl: "https://a.test/1.jpg", format: "Manhwa", status: "ONGOING" },
          { id: "alpha-3", title: "Gamma Story", coverUrl: "https://a.test/3.jpg", format: "Manhua", status: "ONGOING" },
        ],
        hasNextPage: false,
      })),
    },
    "source-b": {
      getPopular: vi.fn(async () => ({
        mangas: [
          { id: "beta-1", title: "Alpha Hero", coverUrl: "https://b.test/1.jpg", format: "Manhwa", status: "ONGOING", latestChapter: "Ch. 12" },
          { id: "beta-2", title: "Delta Blade", coverUrl: "https://b.test/2.jpg", format: "Manhwa", status: "ONGOING" },
        ],
        hasNextPage: false,
      })),
      getLatest: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    },
    "source-nsfw": {
      getPopular: vi.fn(async () => {
        throw new Error("NSFW source must not be scanned");
      }),
    },
  };
}

describe("seed-canonical", () => {
  it("validates CLI arguments strictly", () => {
    expect(parseSeedArgs([])).toEqual({ ok: true, mode: "dry-run", limit: 20, sources: null });
    expect(parseSeedArgs(["--apply", "--limit=5", "--sources=Source-A,source-b"])).toEqual({
      ok: true,
      mode: "apply",
      limit: 5,
      sources: ["source-a", "source-b"],
    });
    for (const bad of [
      ["--unknown"],
      ["--dry-run", "--apply"],
      ["--limit=0"],
      ["--limit=51"],
      ["--limit=abc"],
      ["--sources="],
    ]) {
      expect(parseSeedArgs(bad).ok).toBe(false);
    }
  });

  it("defaults to dry-run, writes nothing, and never logs credentials", async () => {
    const store = new MemoryCanonicalStore();
    const { runtime, upstreamGenerate } = makeRuntime({
      adapters: sampleAdapters(),
      manifests: sampleManifests,
      registry: sampleRegistry,
    });
    const lines = [];
    const code = await runSeedCanonical([], validEnv, {
      runtime,
      createStore: () => store,
      log: (line) => lines.push(line),
    });
    const output = lines.join("\n");
    expect(code).toBe(0);
    expect(output).not.toContain(validEnv.YOMIRRA_TURSO_WRITE_TOKEN);
    expect(output).not.toContain(validEnv.YOMIRRA_TURSO_URL);
    expect(await store.listSeries()).toEqual([]);
    expect(upstreamGenerate).not.toHaveBeenCalled();
    expect(JSON.parse(lines.at(-1))).toMatchObject({
      mode: "dry-run",
      sourcesAttempted: 2,
      failedSources: 0,
      scanned: 5,
      created: 0,
    });
  });

  it("fails closed on --apply when Turso credentials are missing or invalid", async () => {
    const store = new MemoryCanonicalStore();
    const { runtime } = makeRuntime({
      adapters: sampleAdapters(),
      manifests: sampleManifests,
      registry: sampleRegistry,
    });
    for (const badEnv of [
      {},
      { ...validEnv, YOMIRRA_TURSO_WRITE_TOKEN: token({ a: "ro" }) },
      { ...validEnv, YOMIRRA_TURSO_WRITE_TOKEN: token({ a: "rw", exp: 1 }) },
    ]) {
      const code = await runSeedCanonical(["--apply"], badEnv, {
        runtime,
        createStore: () => store,
        log: () => undefined,
      });
      expect(code).toBe(1);
    }
    expect(await store.listSeries()).toEqual([]);
  });

  it("applies idempotently across two runs with zero Gemini calls", async () => {
    const store = new MemoryCanonicalStore();
    const { runtime, upstreamGenerate } = makeRuntime({
      adapters: sampleAdapters(),
      manifests: sampleManifests,
      registry: sampleRegistry,
    });
    const firstLines = [];
    expect(
      await runSeedCanonical(["--apply"], validEnv, {
        runtime,
        createStore: () => store,
        log: (line) => firstLines.push(line),
      }),
    ).toBe(0);
    const firstSummary = JSON.parse(firstLines.at(-1));
    expect(firstSummary.scanned).toBe(5);
    expect(firstSummary.created + firstSummary.matched).toBe(5);
    expect(firstSummary.existing).toBe(0);
    const afterFirst = await store.listSeries();
    expect(afterFirst.length).toBeGreaterThanOrEqual(4);

    const secondLines = [];
    expect(
      await runSeedCanonical(["--apply"], validEnv, {
        runtime,
        createStore: () => store,
        log: (line) => secondLines.push(line),
      }),
    ).toBe(0);
    const secondSummary = JSON.parse(secondLines.at(-1));
    expect(secondSummary.existing).toBe(5);
    expect(secondSummary.created).toBe(0);
    expect(secondSummary.matched).toBe(0);
    expect(await store.listSeries()).toHaveLength(afterFirst.length);
    expect(upstreamGenerate).not.toHaveBeenCalled();
  });

  it("isolates broken sources and honors --limit", async () => {
    const store = new MemoryCanonicalStore();
    const adapters = sampleAdapters();
    adapters["source-b"] = {
      getPopular: vi.fn(async () => {
        throw new Error("503 blocked");
      }),
      getLatest: vi.fn(async () => {
        throw new Error("503 blocked");
      }),
    };
    const { runtime, upstreamGenerate } = makeRuntime({
      adapters,
      manifests: sampleManifests,
      registry: sampleRegistry,
    });
    const lines = [];
    expect(
      await runSeedCanonical(["--apply", "--limit=2"], validEnv, {
        runtime,
        createStore: () => store,
        log: (line) => lines.push(line),
      }),
    ).toBe(0);
    const summary = JSON.parse(lines.at(-1));
    expect(summary).toMatchObject({
      mode: "apply",
      sourcesAttempted: 2,
      failedSources: 1,
      scanned: 2,
      created: 2,
    });
    expect(await store.listSeries()).toHaveLength(2);
    expect(upstreamGenerate).not.toHaveBeenCalled();
  });

  it("returns exit code 2 on invalid arguments without running adapters", async () => {
    const lines = [];
    const code = await runSeedCanonical(["--limit=999"], validEnv, {
      log: (line) => lines.push(line),
    });
    expect(code).toBe(2);
  });
});
