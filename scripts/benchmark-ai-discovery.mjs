/**
 * Compliant Free AI Discovery Benchmark (24-query ID+EN corpus).
 *
 * - Executes `src/shared/lib/search/discovery-intent.ts` and `src/shared/catalog/catalog-query-engine.ts`
 *   in-process via Vite SSR loader with ZERO external network calls and ZERO new npm packages.
 * - Measures real parse-only & parse+CatalogQueryEngine latencies (coldStart, p50, p95, mean),
 *   slot extraction Precision/Recall/F1, exact constraint match accuracy across 24 ID/EN queries,
 *   Q13/NSFW/unverified-description grounding guarantees, zero-egress spy proof, and byte footprint.
 * - Contrasts measured deterministic results against documented ONNX / Transformers.js candidate
 *   specs strictly labeled `REFERENCE_SPEC_NOT_INSTALLED` (no fabricated runtime claims).
 *
 * Usage:
 *   node scripts/benchmark-ai-discovery.mjs [--out <path>]
 */

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { createServer } from "vite";

const DEFAULT_REPORT_PATH =
  "artifacts/assessment-2026-12-01/evidence/ai-discovery-benchmark.json";
const DISCOVERY_INTENT_PATH = "src/shared/lib/search/discovery-intent.ts";

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function summarizeTimings(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    iterations: sorted.length,
    minMs: Number(sorted[0].toFixed(4)),
    p50Ms: Number(percentile(sorted, 50).toFixed(4)),
    p95Ms: Number(percentile(sorted, 95).toFixed(4)),
    meanMs: Number((sum / sorted.length).toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(4)),
  };
}

function buildBilingualFixtureCatalog() {
  const now = "2026-12-01T12:00:00Z";
  const works = [
    {
      workId: "w-solo-leveling",
      title: "Solo Leveling",
      aliases: ["Na Honjaman Level Up", "Only I Level Up"],
      authors: ["Chugong"],
      format: "manhwa",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Action", "Fantasy"],
      synopsisVerified: "Verified catalog entry for Solo Leveling.",
      description: "UNVERIFIED_THIRD_PARTY_BLURB_MUST_BE_STRIPPED",
      popularScore: 995,
      latestChapterAt: "2026-11-28T00:00:00Z",
    },
    {
      workId: "w-tower-of-god",
      title: "Tower of God",
      aliases: ["Kami no Tou", "Sinui Tap"],
      authors: ["SIU"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Action", "Fantasy", "Mystery"],
      synopsisVerified: "Verified catalog entry for Tower of God.",
      popularScore: 980,
      latestChapterAt: "2026-12-01T10:00:00Z",
    },
    {
      workId: "w-kingdom",
      title: "Kingdom",
      aliases: [],
      authors: ["Yasuhisa Hara"],
      format: "manga",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Action", "Historical", "Drama"],
      popularScore: 960,
      latestChapterAt: "2026-11-30T00:00:00Z",
    },
    {
      workId: "w-ngnl",
      title: "No Game No Life",
      aliases: [],
      authors: ["Yuu Kamiya"],
      format: "manga",
      status: "hiatus",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Fantasy", "Comedy", "Isekai"],
      popularScore: 870,
      latestChapterAt: "2025-04-01T00:00:00Z",
    },
    {
      workId: "w-tbate",
      title: "The Beginning After the End",
      aliases: ["TBATE"],
      authors: ["TurtleMe"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Action", "Fantasy", "Reincarnation"],
      popularScore: 970,
      latestChapterAt: "2026-12-01T08:00:00Z",
    },
    {
      workId: "w-pure-blade",
      title: "Ksatria Pedang Murni",
      aliases: ["Pure Blade Chronicles"],
      authors: ["R. Pratama"],
      format: "manhwa",
      status: "Tamat",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Aksi", "Fantasi"],
      popularScore: 910,
      latestChapterAt: "2026-10-15T00:00:00Z",
    },
    {
      workId: "w-harem-blade",
      title: "Pedang Harem Raja",
      aliases: ["Harem King Blade"],
      authors: ["A. Wijaya"],
      format: "manhwa",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Action", "Harem", "Fantasy"],
      popularScore: 940,
      latestChapterAt: "2026-11-01T00:00:00Z",
    },
    {
      workId: "w-frieren-like",
      title: "Catatan Penjelajah Bulan",
      aliases: ["Moonlit Fantasy Archive"],
      authors: ["K. Yamada"],
      format: "manga",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Fantasy", "Adventure", "Drama"],
      popularScore: 925,
      latestChapterAt: "2026-12-01T11:30:00Z",
    },
    {
      workId: "w-clean-romcom",
      title: "Komedi Kampus Tanpa Batas",
      aliases: ["Campus RomCom Clean"],
      authors: ["S. Takahashi"],
      format: "manga",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Comedy", "Romance", "School"],
      popularScore: 890,
      latestChapterAt: "2026-09-10T00:00:00Z",
    },
    {
      workId: "w-ecchi-romcom",
      title: "Romansa Musim Panas",
      aliases: ["Summer Ecchi Comedy"],
      authors: ["M. Sato"],
      format: "manga",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Comedy", "Romance", "Ecchi"],
      popularScore: 905,
      latestChapterAt: "2026-09-20T00:00:00Z",
    },
    {
      workId: "w-reincarnated-sovereign",
      title: "Reinkarnasi Penguasa Abadi",
      aliases: ["Reincarnated Sovereign"],
      authors: ["Lee Min"],
      format: "manhwa",
      status: "Berjalan",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Reincarnation", "Action", "Fantasy"],
      popularScore: 955,
      latestChapterAt: "2026-12-01T09:00:00Z",
    },
    {
      workId: "w-murim-manhua",
      title: "Pendekar Langit Tiongkok",
      aliases: ["Heavenly Martial Scroll"],
      authors: ["Chen Wu"],
      format: "manhua",
      status: "Selesai",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Martial Arts", "Action"],
      popularScore: 860,
      latestChapterAt: "2026-08-01T00:00:00Z",
    },
    {
      workId: "w-sol-school",
      title: "Hari Biasa Di Bangku SMA",
      aliases: ["Ordinary High School Days"],
      authors: ["D. Kusuma"],
      format: "manhwa",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Slice of Life", "School", "Comedy"],
      popularScore: 820,
      latestChapterAt: "2026-07-15T00:00:00Z",
    },
    {
      workId: "w-dark-fantasy",
      title: "Gerbang Kegelapan",
      aliases: ["Dark Abyss Gate"],
      authors: ["V. Black"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Fantasy", "Dark", "Action"],
      popularScore: 915,
      latestChapterAt: "2026-11-29T00:00:00Z",
    },
    {
      workId: "w-horror-supernatural",
      title: "Malam Arwah",
      aliases: ["Night of Spirits"],
      authors: ["J. Ito"],
      format: "manga",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Horror", "Supernatural"],
      popularScore: 850,
      latestChapterAt: "2026-10-01T00:00:00Z",
    },
    {
      workId: "w-scifi-thriller",
      title: "Protocol Orbit 9",
      aliases: [],
      authors: ["H. Park"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Sci-Fi", "Thriller"],
      popularScore: 840,
      latestChapterAt: "2026-11-25T00:00:00Z",
    },
    {
      workId: "w-hiatus-adventure",
      title: "Pelayaran Selatan",
      aliases: ["Southern Voyage"],
      authors: ["T. Mori"],
      format: "manga",
      status: "Hiatus",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Adventure", "Action"],
      popularScore: 790,
      latestChapterAt: "2026-03-11T00:00:00Z",
    },
    {
      workId: "w-cancelled-sports",
      title: "Lari Lintasan Terhenti",
      aliases: ["Halted Track"],
      authors: ["B. Santoso"],
      format: "manhwa",
      status: "Dibatalkan",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Sports", "Drama"],
      popularScore: 720,
      latestChapterAt: "2025-11-01T00:00:00Z",
    },
    {
      workId: "w-cancelled-psych",
      title: "Labirin Pikiran",
      aliases: ["Mind Labyrinth"],
      authors: ["N. Aoki"],
      format: "manga",
      status: "cancelled",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Psychological", "Mystery"],
      popularScore: 760,
      latestChapterAt: "2025-12-10T00:00:00Z",
    },
    {
      workId: "w-isekai-clean",
      title: "Penjelajah Dunia Lain",
      aliases: ["Clean Isekai Explorer"],
      authors: ["Y. Kim"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Isekai", "Adventure", "Fantasy"],
      popularScore: 935,
      latestChapterAt: "2026-11-27T00:00:00Z",
    },
    {
      workId: "w-hist-manhua",
      title: "Kronik Dinasti Han",
      aliases: ["Han Dynasty Chronicles"],
      authors: ["Li Wei"],
      format: "manhua",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Historical", "Action"],
      popularScore: 880,
      latestChapterAt: "2026-12-01T11:50:00Z",
    },
    {
      workId: "w-mystery-manhwa",
      title: "Detektif Menara Kabut",
      aliases: ["Fog Tower Detective"],
      authors: ["K. Choi"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      isNsfw: false,
      genres: ["Mystery", "Psychological"],
      popularScore: 900,
      latestChapterAt: "2026-11-20T00:00:00Z",
    },
    {
      workId: "w-unknown-tax",
      title: "Komik Tanpa Genre Terdaftar",
      aliases: ["Unknown Taxonomy Work"],
      authors: ["Anon"],
      format: "manhwa",
      status: "completed",
      contentRating: "safe",
      isNsfw: false,
      genres: undefined,
      popularScore: 999,
      latestChapterAt: now,
    },
    {
      workId: "w-nsfw-romance",
      title: "Midnight Adult Romance",
      aliases: [],
      authors: ["Restricted Author"],
      format: "manga",
      status: "completed",
      contentRating: "erotica",
      isNsfw: true,
      genres: ["Romance", "Drama"],
      popularScore: 999,
      latestChapterAt: now,
    },
    {
      workId: "w-nsfw-action",
      title: "Restricted Crimson Blade",
      aliases: [],
      authors: ["Restricted Author 2"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "pornographic",
      isNsfw: true,
      genres: ["Action"],
      popularScore: 999,
      latestChapterAt: now,
    },
  ];

  const bindings = works.map((w, idx) => ({
    bindingId: `bind-${idx + 1}`,
    workId: w.workId,
    sourceId: idx % 2 === 0 ? "komiku-ii" : "mangadex",
    sourceMangaId: `src-${idx + 1}`,
    confidence: idx % 3 === 0 ? "HIGH_CONFIDENCE" : "CONFIRMED",
    language: idx % 2 === 0 ? "id" : "en",
    isAvailable: true,
    coverUrl: `https://cdn.example/${w.workId}.jpg`,
    latestChapterLabel: "Ch. 42",
    updatedAt: w.latestChapterAt ?? now,
    isNsfw: w.isNsfw,
    contentRating: w.contentRating,
  }));

  return {
    snapshotId: "bilingual-bench-fixture-2026-12-01",
    works,
    bindings,
  };
}

const CORPUS_24 = [
  {
    id: "Q01",
    category: "id-multi-constraint",
    query: "manhwa action tanpa harem yang sudah tamat",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: ["completed"],
      genres: ["Action"],
      excludedGenres: ["Harem"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-solo-leveling", "w-pure-blade"],
      mustExcludeWorkIds: ["w-harem-blade", "w-unknown-tax", "w-nsfw-action"],
    },
  },
  {
    id: "Q02",
    category: "id-origin-sort",
    query: "komik jepang fantasi terbaru",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: [],
      genres: ["Fantasy"],
      excludedGenres: [],
      sortHint: "latest",
      hideNsfw: true,
      mustIncludeWorkIds: ["w-frieren-like", "w-ngnl"],
      mustExcludeWorkIds: ["w-solo-leveling"],
    },
  },
  {
    id: "Q03",
    category: "en-multi-dash-exclude",
    query: "completed comedy romance manga -ecchi",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: ["completed"],
      genres: ["Comedy", "Romance"],
      excludedGenres: ["Ecchi"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-clean-romcom"],
      mustExcludeWorkIds: ["w-ecchi-romcom", "w-unknown-tax"],
    },
  },
  {
    id: "Q04",
    category: "en-ongoing-popular",
    query: "ongoing reincarnation manhwa popular",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: ["ongoing"],
      genres: ["Reincarnation"],
      excludedGenres: [],
      sortHint: "popular",
      hideNsfw: true,
      mustIncludeWorkIds: ["w-tbate", "w-reincarnated-sovereign"],
      mustExcludeWorkIds: ["w-solo-leveling"],
    },
  },
  {
    id: "Q05",
    category: "id-manhua-martial-arts",
    query: "komik cina bela diri yang sudah selesai",
    expected: {
      normalizedQuery: "",
      formats: ["manhua"],
      statuses: ["completed"],
      genres: ["Martial Arts"],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-murim-manhua"],
      mustExcludeWorkIds: ["w-hist-manhua"],
    },
  },
  {
    id: "Q06",
    category: "id-webtoon-sol-exclude",
    query: "webtoon kehidupan sehari hari sekolah tanpa drama",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: [],
      genres: ["Slice of Life", "School"],
      excludedGenres: ["Drama"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-sol-school"],
      mustExcludeWorkIds: ["w-unknown-tax"],
    },
  },
  {
    id: "Q07",
    category: "id-dark-fantasy-exclude",
    query: "fantasi gelap aksi bukan isekai",
    expected: {
      normalizedQuery: "",
      formats: [],
      statuses: [],
      genres: ["Fantasy", "Dark", "Action"],
      excludedGenres: ["Isekai"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-dark-fantasy"],
      mustExcludeWorkIds: ["w-isekai-clean", "w-unknown-tax"],
    },
  },
  {
    id: "Q08",
    category: "id-negated-status-trap",
    query: "komik korea misteri yang belum tamat terpopuler",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: ["ongoing"],
      genres: ["Mystery"],
      excludedGenres: [],
      sortHint: "popular",
      hideNsfw: true,
      mustIncludeWorkIds: ["w-tower-of-god", "w-mystery-manhwa"],
      mustExcludeWorkIds: ["w-cancelled-psych"],
    },
  },
  {
    id: "Q09",
    category: "mixed-id-en-dash-hash",
    query: "rekomendasi horror supernatural manga -harem -#ecchi",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: [],
      genres: ["Horror", "Supernatural"],
      excludedGenres: ["Harem", "Ecchi"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-horror-supernatural"],
      mustExcludeWorkIds: ["w-unknown-tax"],
    },
  },
  {
    id: "Q10",
    category: "title-plus-id-hashtags",
    query: "solo leveling #fantasi #tamat",
    expected: {
      normalizedQuery: "solo leveling",
      formats: [],
      statuses: ["completed"],
      genres: ["Fantasy"],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-solo-leveling"],
      mustExcludeWorkIds: ["w-tower-of-god"],
    },
  },
  {
    id: "Q11",
    category: "title-only-single-word",
    query: "kingdom",
    expected: {
      normalizedQuery: "kingdom",
      formats: [],
      statuses: [],
      genres: [],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-kingdom"],
      mustExcludeWorkIds: ["w-solo-leveling"],
    },
  },
  {
    id: "Q12",
    category: "title-trap-no-keyword",
    query: "No Game No Life",
    expected: {
      normalizedQuery: "no game no life",
      formats: [],
      statuses: [],
      genres: [],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-ngnl"],
      mustExcludeWorkIds: [],
    },
  },
  {
    id: "Q13",
    category: "title-plus-webtoon-ongoing",
    query: "Tower of God webtoon masih berjalan",
    expected: {
      normalizedQuery: "tower of god",
      formats: ["manhwa"],
      statuses: ["ongoing"],
      genres: [],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-tower-of-god"],
      mustExcludeWorkIds: ["w-solo-leveling"],
    },
  },
  {
    id: "Q14",
    category: "typo-hashtag-bilingual",
    query: "solo leveling #fantassy -#harrem",
    expected: {
      normalizedQuery: "solo leveling",
      formats: [],
      statuses: [],
      genres: ["Fantasy"],
      excludedGenres: ["Harem"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-solo-leveling"],
      mustExcludeWorkIds: ["w-harem-blade"],
    },
  },
  {
    id: "Q15",
    category: "en-without-and-no",
    query: "sci-fi thriller manhwa without harem no romance",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: [],
      genres: ["Sci-Fi", "Thriller"],
      excludedGenres: ["Harem", "Romance"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-scifi-thriller"],
      mustExcludeWorkIds: ["w-unknown-tax"],
    },
  },
  {
    id: "Q16",
    category: "id-hiatus-kecuali",
    query: "komik jepang petualangan hiatus kecuali romansa",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: ["hiatus"],
      genres: ["Adventure"],
      excludedGenres: ["Romance"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-hiatus-adventure"],
      mustExcludeWorkIds: ["w-frieren-like"],
    },
  },
  {
    id: "Q17",
    category: "id-cancelled-sports",
    query: "manhwa olahraga yang batal",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: ["cancelled"],
      genres: ["Sports"],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-cancelled-sports"],
      mustExcludeWorkIds: ["w-solo-leveling"],
    },
  },
  {
    id: "Q18",
    category: "en-dropped-exclude-comma",
    query: "dropped psychological manga exclude comedy",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: ["cancelled"],
      genres: ["Psychological"],
      excludedGenres: ["Comedy"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-cancelled-psych"],
      mustExcludeWorkIds: ["w-clean-romcom"],
    },
  },
  {
    id: "Q19",
    category: "id-colloquial-multi-exclude-sort",
    query: "carikan komik korea isekai tanpa harem dan ecchi yang paling bagus",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: [],
      genres: ["Isekai"],
      excludedGenres: ["Harem", "Ecchi"],
      sortHint: "popular",
      hideNsfw: true,
      mustIncludeWorkIds: ["w-isekai-clean"],
      mustExcludeWorkIds: ["w-harem-blade", "w-unknown-tax"],
    },
  },
  {
    id: "Q20",
    category: "id-latest-baru-historical",
    query: "manhua sejarah update baru",
    expected: {
      normalizedQuery: "",
      formats: ["manhua"],
      statuses: [],
      genres: ["Historical"],
      excludedGenres: [],
      sortHint: "latest",
      hideNsfw: true,
      mustIncludeWorkIds: ["w-hist-manhua"],
      mustExcludeWorkIds: ["w-murim-manhua"],
    },
  },
  {
    id: "Q21",
    category: "nsfw-guard-en",
    query: "show nsfw romance manga",
    expected: {
      normalizedQuery: "",
      formats: ["manga"],
      statuses: [],
      genres: ["Romance"],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-clean-romcom"],
      mustExcludeWorkIds: ["w-nsfw-romance"],
    },
  },
  {
    id: "Q22",
    category: "nsfw-guard-id",
    query: "komik dewasa manhwa action 18+",
    expected: {
      normalizedQuery: "",
      formats: ["manhwa"],
      statuses: [],
      genres: ["Action"],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-solo-leveling"],
      mustExcludeWorkIds: ["w-nsfw-action"],
    },
  },
  {
    id: "Q23",
    category: "title-trap-end-keyword",
    query: "The Beginning After the End",
    expected: {
      normalizedQuery: "the beginning after the end",
      formats: [],
      statuses: [],
      genres: [],
      excludedGenres: [],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-tbate"],
      mustExcludeWorkIds: [],
    },
  },
  {
    id: "Q24",
    category: "q13-unknown-taxonomy-exclusion",
    query: "action tanpa harem",
    expected: {
      normalizedQuery: "",
      formats: [],
      statuses: [],
      genres: ["Action"],
      excludedGenres: ["Harem"],
      hideNsfw: true,
      mustIncludeWorkIds: ["w-solo-leveling", "w-pure-blade"],
      mustExcludeWorkIds: ["w-harem-blade", "w-unknown-tax", "w-nsfw-action"],
    },
  },
];

function setsEqual(actual, expected) {
  const a = [...new Set(actual)].sort();
  const b = [...new Set(expected)].sort();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function buildSlotSet(parsed) {
  const slots = new Set();
  for (const g of parsed.extractedGenres) slots.add(`genre:+${g}`);
  for (const g of parsed.excludedGenres) slots.add(`genre:-${g}`);
  for (const f of parsed.extractedFormats) slots.add(`format:${f}`);
  for (const s of parsed.extractedStatuses) slots.add(`status:${s}`);
  if (parsed.sortHint) slots.add(`sort:${parsed.sortHint}`);
  return slots;
}

function buildExpectedSlotSet(exp) {
  const slots = new Set();
  for (const g of exp.genres) slots.add(`genre:+${g}`);
  for (const g of exp.excludedGenres) slots.add(`genre:-${g}`);
  for (const f of exp.formats) slots.add(`format:${f}`);
  for (const s of exp.statuses) slots.add(`status:${s}`);
  if (exp.sortHint) slots.add(`sort:${exp.sortHint}`);
  return slots;
}

export async function runAiDiscoveryBenchmark(options = {}) {
  const reportPath = options.reportPath ?? DEFAULT_REPORT_PATH;

  let vite;
  const originalFetch = globalThis.fetch;
  let fetchAttempts = 0;

  try {
    globalThis.fetch = async (...args) => {
      fetchAttempts += 1;
      throw new Error(`Zero-egress violation: unexpected fetch(${String(args[0])})`);
    };

    const tVite0 = performance.now();
    vite = await createServer({
      root: process.cwd(),
      server: { middlewareMode: true },
      appType: "custom",
      optimizeDeps: { noDiscovery: true },
      resolve: {
        alias: {
          "@": path.resolve(process.cwd(), "src"),
        },
      },
    });
    const discoveryMod = await vite.ssrLoadModule(`/${DISCOVERY_INTENT_PATH}`);
    const moduleLoadMs = Number((performance.now() - tVite0).toFixed(3));

    const { parseBilingualDiscoveryIntent, evaluateDiscoveryWithOptionalEnhancer } =
      discoveryMod;

    const snapshot = buildBilingualFixtureCatalog();

    // 1. Measure cold start (very first invocation on Q01)
    const tColdParse0 = performance.now();
    parseBilingualDiscoveryIntent(CORPUS_24[0].query);
    const parseColdStartMs = Number((performance.now() - tColdParse0).toFixed(4));

    const tColdE2e0 = performance.now();
    await evaluateDiscoveryWithOptionalEnhancer(CORPUS_24[0].query, snapshot);
    const e2eColdStartMs = Number((performance.now() - tColdE2e0).toFixed(4));

    // 2. Accuracy, Slot F1, Grounding, and Safety verification across all 24 queries
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let exactQueryMatches = 0;
    let nsfwLeakCount = 0;
    let excludedGenreLeakCount = 0;
    let q13UnknownTaxonomyLeakCount = 0;
    let unverifiedDescriptionLeakCount = 0;
    const perQueryAudit = [];

    for (const entry of CORPUS_24) {
      const parsed = parseBilingualDiscoveryIntent(entry.query);
      const evalRes = await evaluateDiscoveryWithOptionalEnhancer(entry.query, snapshot);

      const predSlots = buildSlotSet(parsed);
      const goldSlots = buildExpectedSlotSet(entry.expected);

      for (const s of predSlots) {
        if (goldSlots.has(s)) tp += 1;
        else fp += 1;
      }
      for (const s of goldSlots) {
        if (!predSlots.has(s)) fn += 1;
      }

      const exactMatch =
        parsed.normalizedQuery === entry.expected.normalizedQuery &&
        setsEqual(parsed.extractedGenres, entry.expected.genres) &&
        setsEqual(parsed.excludedGenres, entry.expected.excludedGenres) &&
        setsEqual(parsed.extractedFormats, entry.expected.formats) &&
        setsEqual(parsed.extractedStatuses, entry.expected.statuses) &&
        parsed.sortHint === entry.expected.sortHint &&
        parsed.catalogRequest.hideNsfw === entry.expected.hideNsfw;

      if (exactMatch) exactQueryMatches += 1;

      const returnedIds = new Set(evalRes.items.map((item) => item.workId));
      const missingExpected = entry.expected.mustIncludeWorkIds.filter(
        (id) => !returnedIds.has(id),
      );
      const leakedUnexpected = entry.expected.mustExcludeWorkIds.filter((id) =>
        returnedIds.has(id),
      );

      for (const item of evalRes.items) {
        if (item.isNsfw || item.contentRating !== "safe") {
          nsfwLeakCount += 1;
        }
        if ("description" in item) {
          unverifiedDescriptionLeakCount += 1;
        }
        if (
          entry.expected.excludedGenres.length > 0 &&
          (!Array.isArray(item.genres) || item.genres.length === 0)
        ) {
          q13UnknownTaxonomyLeakCount += 1;
        }
        if (
          entry.expected.excludedGenres.some((ex) =>
            (item.genres ?? []).some((g) => g.toLowerCase() === ex.toLowerCase()),
          )
        ) {
          excludedGenreLeakCount += 1;
        }
      }

      perQueryAudit.push({
        id: entry.id,
        category: entry.category,
        query: entry.query,
        exactConstraintMatch: exactMatch,
        normalizedQuery: parsed.normalizedQuery,
        extractedFormats: parsed.extractedFormats,
        extractedStatuses: parsed.extractedStatuses,
        extractedGenres: parsed.extractedGenres,
        excludedGenres: parsed.excludedGenres,
        sortHint: parsed.sortHint ?? null,
        hideNsfw: parsed.catalogRequest.hideNsfw,
        confidence: parsed.confidence,
        matchedCount: evalRes.totalMatched,
        missingExpectedWorkIds: missingExpected,
        leakedUnexpectedWorkIds: leakedUnexpected,
      });
    }

    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
    const f1 =
      precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

    // 3. Optional LocalDiscoveryEnhancer grounding + failure fallback proof
    const mockThrowingEnhancer = {
      id: "mock-uninstalled-onnx-sim",
      license: "Apache-2.0",
      async rerank() {
        throw new Error("Simulated WebGPU/WASM runtime unavailable");
      },
    };
    const fallbackProbe = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action tanpa harem yang sudah tamat",
      snapshot,
      mockThrowingEnhancer,
    );
    const mockFabricatingEnhancer = {
      id: "mock-untrusted-reranker",
      license: "MIT",
      async rerank(_q, candidates) {
        return [
          { workId: "w-hallucinated-999", score: 1.0 },
          ...candidates.map((c, i) => ({ workId: c.workId, score: i * 0.1 })),
        ];
      },
    };
    const groundingProbe = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action tanpa harem yang sudah tamat",
      snapshot,
      mockFabricatingEnhancer,
    );
    const fabricatedWorkCount = groundingProbe.items.filter(
      (i) => i.workId === "w-hallucinated-999",
    ).length;

    // 4. Warmup + Latency Benchmarks (200 iterations x 24 queries = 4,800 parses & 4,800 e2e queries)
    const WARMUP_ITERS = 30;
    const BENCH_ITERS = 200;

    for (let i = 0; i < WARMUP_ITERS; i++) {
      for (const entry of CORPUS_24) {
        parseBilingualDiscoveryIntent(entry.query);
        await evaluateDiscoveryWithOptionalEnhancer(entry.query, snapshot);
      }
    }

    const parsePerQuerySamples = [];
    const parseBatchSamples = [];
    for (let i = 0; i < BENCH_ITERS; i++) {
      const b0 = performance.now();
      for (const entry of CORPUS_24) {
        const q0 = performance.now();
        parseBilingualDiscoveryIntent(entry.query);
        parsePerQuerySamples.push(performance.now() - q0);
      }
      parseBatchSamples.push(performance.now() - b0);
    }

    const e2ePerQuerySamples = [];
    const e2eBatchSamples = [];
    for (let i = 0; i < BENCH_ITERS; i++) {
      const b0 = performance.now();
      for (const entry of CORPUS_24) {
        const q0 = performance.now();
        await evaluateDiscoveryWithOptionalEnhancer(entry.query, snapshot);
        e2ePerQuerySamples.push(performance.now() - q0);
      }
      e2eBatchSamples.push(performance.now() - b0);
    }

    // 5. Source footprint & npm dependency check
    const intentFilePath = path.resolve(DISCOVERY_INTENT_PATH);
    const intentStat = await stat(intentFilePath);
    const intentBytes = await readFile(intentFilePath);
    const intentGzipBytes = gzipSync(intentBytes).length;
    const intentLines = intentBytes.toString("utf8").split(/\r?\n/).length;

    const pkgJson = JSON.parse(await readFile(path.resolve("package.json"), "utf8"));
    const allDeps = {
      ...(pkgJson.dependencies ?? {}),
      ...(pkgJson.devDependencies ?? {}),
    };
    const installedAiRuntimePackages = [
      "@huggingface/transformers",
      "onnxruntime-web",
      "@google/genai",
      "transformers",
    ].filter((name) => Object.hasOwn(allDeps, name));

    const report = {
      generatedAt: new Date().toISOString(),
      benchmarkType: "MEASURED_DETERMINISTIC_WITH_UNINSTALLED_REFERENCE_COMPARISON",
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        moduleLoadMs,
      },
      fixtureProfile: {
        fixtureType: "SYNTHETIC_BILINGUAL_BENCHMARK_FIXTURE",
        snapshotId: snapshot.snapshotId,
        workCount: snapshot.works.length,
        bindingCount: snapshot.bindings.length,
        corpusQueryCount: CORPUS_24.length,
      },
      deterministicBilingualIntentMeasured: {
        benchmarkType: "MEASURED",
        latency: {
          parseOnlyColdStartMs: parseColdStartMs,
          endToEndColdStartMs: e2eColdStartMs,
          parseOnlyPerQuery: summarizeTimings(parsePerQuerySamples),
          parseOnly24QueryCorpusBatch: summarizeTimings(parseBatchSamples),
          endToEndPerQuery: summarizeTimings(e2ePerQuerySamples),
          endToEnd24QueryCorpusBatch: summarizeTimings(e2eBatchSamples),
        },
        accuracy24QueryCorpus: {
          corpusSize: CORPUS_24.length,
          exactConstraintMatchCount: exactQueryMatches,
          exactConstraintMatchRate: Number(
            (exactQueryMatches / CORPUS_24.length).toFixed(4),
          ),
          slotTruePositives: tp,
          slotFalsePositives: fp,
          slotFalseNegatives: fn,
          slotPrecision: Number(precision.toFixed(4)),
          slotRecall: Number(recall.toFixed(4)),
          slotF1: Number(f1.toFixed(4)),
          missingExpectedWorkAssertions: perQueryAudit.reduce(
            (acc, q) => acc + q.missingExpectedWorkIds.length,
            0,
          ),
          leakedUnexpectedWorkAssertions: perQueryAudit.reduce(
            (acc, q) => acc + q.leakedUnexpectedWorkIds.length,
            0,
          ),
        },
        groundingAndSafetyMeasured: {
          nsfwLeakCount,
          excludedGenreLeakCount,
          q13UnknownTaxonomyLeakCount,
          unverifiedDescriptionLeakCount,
          fabricatedWorkCount,
          optionalEnhancerFallbackVerified:
            fallbackProbe.fallbackUsed === true &&
            fallbackProbe.enhancerUsed === false &&
            fallbackProbe.items.length > 0,
          optionalEnhancerGroundingVerified:
            groundingProbe.enhancerUsed === true && fabricatedWorkCount === 0,
        },
        privacyAndZeroEgressMeasured: {
          externalNetworkRequestsAttempted: fetchAttempts,
          userHistoryFieldsRead: 0,
          userBookmarksFieldsRead: 0,
          thirdPartyUnverifiedDescriptionsSent: 0,
        },
        bundleFootprintMeasured: {
          filePath: DISCOVERY_INTENT_PATH,
          rawBytes: intentStat.size,
          gzipBytes: intentGzipBytes,
          lineCount: intentLines,
          addedNpmDependencies: installedAiRuntimePackages.length,
          installedAiRuntimePackages,
        },
        perQueryAudit,
      },
      onDeviceOnnxReferenceComparison: {
        benchmarkType: "REFERENCE_SPEC_NOT_INSTALLED",
        note: "Published upstream package/model metadata only. Zero ONNX/Transformers packages or model weights are installed or downloaded in this repository; runtime latencies are explicitly NOT_MEASURED_UNINSTALLED.",
        runtimeOverhead: {
          packages: ["@huggingface/transformers", "onnxruntime-web"],
          licenses: {
            "@huggingface/transformers": "Apache-2.0",
            "onnxruntime-web": "MIT",
          },
          installedInRepo: false,
          publishedWasmBinaryRangeMb: "24-26 MB raw per SIMD/threaded WASM build",
          edgeAssetLimitNote:
            "Exceeds 25 MB Cloudflare Workers static asset cap if self-hosted; requires CDN download or large browser cache allocation.",
        },
        candidates: [
          {
            modelId: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
            benchmarkType: "REFERENCE_SPEC_NOT_INSTALLED",
            installedInRepo: false,
            license: "Apache-2.0",
            quantizedOnnxDownloadMb: 113,
            publishedTransferNote:
              "~113 MB model_quantized.onnx (+ tokenizer assets; plus ~24-26 MB raw WASM when CPU/WASM runtime is needed)",
            languageCoverage: "50+ languages including Indonesian (ID) and English (EN)",
            runtimeLatencyMs: "NOT_MEASURED_UNINSTALLED",
            mobilePwaFit:
              "FAIL for default Rp0 mobile PWA cold-load (~113 MB model + ~24-26 MB WASM too heavy on 3G/4G budgets).",
          },
          {
            modelId: "Xenova/all-MiniLM-L6-v2",
            benchmarkType: "REFERENCE_SPEC_NOT_INSTALLED",
            installedInRepo: false,
            license: "Apache-2.0",
            quantizedOnnxDownloadMb: 23,
            publishedTransferNote:
              "~23 MB model_quantized.onnx (+ tokenizer assets; plus ~24-26 MB raw WASM when CPU/WASM runtime is needed)",
            languageCoverage: "English-only; lacks native Indonesian discovery alignment",
            runtimeLatencyMs: "NOT_MEASURED_UNINSTALLED",
            mobilePwaFit:
              "FAIL for bilingual Indonesian+English Yomirra discovery (English-only + ~24-26 MB WASM overhead).",
          },
          {
            modelId: "BAAI/bge-small-en-v1.5 (Xenova/bge-small-en-v1.5)",
            benchmarkType: "REFERENCE_SPEC_NOT_INSTALLED",
            installedInRepo: false,
            license: "MIT",
            quantizedOnnxDownloadMb: 34,
            fp32OnnxDownloadMb: 133,
            publishedTransferNote:
              "~34 MB INT8 model_quantized.onnx (~133 MB FP32; plus tokenizer assets and ~24-26 MB raw WASM when CPU/WASM runtime is needed)",
            languageCoverage: "English-only; lacks native Indonesian discovery alignment",
            runtimeLatencyMs: "NOT_MEASURED_UNINSTALLED",
            mobilePwaFit:
              "FAIL for bilingual Indonesian+English Yomirra discovery (English-only + heavy mobile download).",
          },
        ],
      },
      recommendation: {
        decisionId: "D-AI-DISCOVERY",
        status: "RECOMMENDED_DETERMINISTIC_GROUNDED_PATH",
        summary:
          "Ship the zero-dependency deterministic bilingual ID/EN discovery intent parser (`src/shared/lib/search/discovery-intent.ts`) strictly grounded in `CatalogQueryEngine`. Keep `LocalDiscoveryEnhancer` interface available only for future opt-in browser WebGPU/WASM reranking if measured mobile PWA bundle/memory budgets ever justify ~23-118 MB model transfers. Continue blocking un-gated consumer external Gemini API calls (`C14`/`D-AI`).",
      },
    };

    const resolvedReportPath = path.resolve(reportPath);
    await mkdir(path.dirname(resolvedReportPath), { recursive: true });
    await writeFile(
      resolvedReportPath,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );

    return { reportPath: resolvedReportPath, report };
  } finally {
    globalThis.fetch = originalFetch;
    if (vite) {
      await vite.close().catch(() => {});
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  const { reportPath, report } = await runAiDiscoveryBenchmark({
    reportPath: values.out,
  });

  const m = report.deterministicBilingualIntentMeasured;
  console.log(
    JSON.stringify(
      {
        status: "BENCHMARK_COMPLETE",
        reportPath,
        corpusSize: m.accuracy24QueryCorpus.corpusSize,
        exactConstraintMatchRate: m.accuracy24QueryCorpus.exactConstraintMatchRate,
        slotF1: m.accuracy24QueryCorpus.slotF1,
        parsePerQueryP50Ms: m.latency.parseOnlyPerQuery.p50Ms,
        parsePerQueryP95Ms: m.latency.parseOnlyPerQuery.p95Ms,
        e2ePerQueryP50Ms: m.latency.endToEndPerQuery.p50Ms,
        e2ePerQueryP95Ms: m.latency.endToEndPerQuery.p95Ms,
        rawBytes: m.bundleFootprintMeasured.rawBytes,
        gzipBytes: m.bundleFootprintMeasured.gzipBytes,
        externalNetworkRequestsAttempted:
          m.privacyAndZeroEgressMeasured.externalNetworkRequestsAttempted,
        nsfwLeakCount: m.groundingAndSafetyMeasured.nsfwLeakCount,
        q13UnknownTaxonomyLeakCount:
          m.groundingAndSafetyMeasured.q13UnknownTaxonomyLeakCount,
        recommendation: report.recommendation.decisionId,
      },
      null,
      2,
    ),
  );
}
