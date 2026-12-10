import { describe, expect, it, vi } from "vitest";
import { normalizeTitle } from "@/shared/lib/normalize-title.mjs";
import { encodeCatalogPayload } from "../../metadata/catalog-payload.mjs";
import { getBuiltinSqlite } from "../incremental-sync";
import {
  prefixFtsDdl,
  serializeCatalogFlatFields,
  serializeCatalogSearchText,
  V3_FTS_TABLE_SQL,
  V3_FTS_TRIGGER_STATEMENTS,
  V3_INDEX_STATEMENTS,
  V3_TABLE_STATEMENTS,
} from "../schema-v3.mjs";
import {
  buildMultiSourceCandidate,
  collectActiveCatalogCandidates,
  evaluateCanonicalCorroboration,
  expandAliasVariants,
  extractParentheticalAltTitles,
  readPreviewCatalogObservation,
  resolveCanonicalWorkFromSqlite,
  resolveCanonicalWorkFromTurso,
  stripEditionBonusSuffix,
  trimTrailingDelimiters,
} from "../source-enrichment";

const id = "00000000-0000-4000-8000-000000000001";
const chapterId = "00000000-0000-4000-8000-000000000002";
const date = "2026-12-02T00:00:00.000Z";
const work = {
  type: "manga", id,
  attributes: {
    title: { en: "Test work" }, originalLanguage: "ja", contentRating: "safe",
    status: "ongoing", updatedAt: date, description: { en: "Unverified" },
    tags: [{ id: "00000000-0000-4000-8000-000000000003", attributes: { group: "genre", name: { en: "Action" } } }],
  },
};

describe("source-native catalog enrichment", () => {
  it("imports observed preview metadata while keeping taxonomy completeness and synopsis unknown", () => {
    const chapter = { id: chapterId, mangaId: id, language: "id", date, chapterNumber: "12", pageCount: 20 };
    const record = { id, strand: "latest", title: "Observed title", contentRating: "safe", format: "Manhwa",
      status: "ONGOING", description: "Unlicensed synopsis", genres: ["Action"], chapters: [chapter] };
    const observation = { preview: "https://yomirra-fixture-rzqllhs-projects.vercel.app",
      provider: "mangadex", observedAt: date, records: [record] };
    const [verified] = readPreviewCatalogObservation(observation).candidates;
    expect(verified.work).toMatchObject({ format: "manhwa", status: "ongoing", taxonomyKnown: false });
    expect(verified.work.synopsisVerified).toBeUndefined();
    expect(verified.taxonomyTerms).toMatchObject([{ label: "Action", category: "raw", sourceProvenance: "mangadex" }]);
    expect(verified.bindings).toMatchObject([{ sourceMangaId: id, confidence: "CONFIRMED" }]);
    expect(verified.chapters).toMatchObject([{ sourceChapterId: chapterId, chapterNumber: 12 }]);

    const [unverified] = readPreviewCatalogObservation({ ...observation,
      records: [{ ...record, chapters: [{ ...chapter, mangaId: chapterId }] }],
    }).candidates;
    expect(unverified.bindings).toEqual([]);
    expect(() => readPreviewCatalogObservation({ ...observation, preview: "https://unrelated.vercel.app" }))
      .toThrow("INVALID_PREVIEW_OBSERVATION");
  });

  it("keeps priority and confirms a binding only with a matching internal readable release", async () => {
    const request = vi.fn(async (url: URL) => url.pathname === "/manga"
      ? { result: "ok", data: [work] }
      : { result: "ok", data: [{
        type: "chapter", id: chapterId,
        attributes: { pages: 12, translatedLanguage: "en", readableAt: date, chapter: "12", externalUrl: null },
        relationships: [{ type: "manga", id }],
      }] });

    const result = await collectActiveCatalogCandidates(request, { limit: 2 });

    expect(request.mock.calls.map(([url]) => url.pathname)).toEqual(["/manga", "/manga", `/manga/${id}/feed`]);
    expect(request.mock.calls[0][0].searchParams.has("order[latestUploadedChapter]")).toBe(true);
    expect(result.candidates).toHaveLength(1);
    const [candidate] = result.candidates;
    expect(candidate.work).toMatchObject({ workId: `mangadex:${id}`, status: "ongoing", taxonomyKnown: false, format: "unknown", chapterCount: 0 });
    expect(candidate.work.synopsisVerified).toBeUndefined();
    expect(candidate.work.description).toBeUndefined();
    expect(candidate.bindings?.[0]).toMatchObject({ confidence: "CONFIRMED", sourceMangaId: id, isAvailable: true });
    expect(candidate.chapters?.[0]).toMatchObject({ sourceChapterId: chapterId, chapterNumber: 12, language: "en" });
    expect(candidate.taxonomyTerms?.[0]).toMatchObject({ label: "Action", sourceProvenance: "mangadex" });
  });

  it("keeps absent taxonomy unknown and a chapter from another work unavailable", async () => {
    const request = vi.fn(async (url: URL) => url.pathname === "/manga"
      ? { result: "ok", data: [{ ...work, attributes: { ...work.attributes, tags: undefined } }] }
      : { result: "ok", data: [{
        type: "chapter", id: chapterId,
        attributes: { pages: 12, translatedLanguage: "en", readableAt: date, externalUrl: null },
        relationships: [{ type: "manga", id: chapterId }],
      }] });
    const { candidates } = await collectActiveCatalogCandidates(request, { limit: 1 });
    expect(candidates[0].work.taxonomyKnown).toBe(false);
    expect(candidates[0].bindings).toEqual([]);
    expect(candidates[0].chapters).toEqual([]);
  });

  it("stops after upstream denial and preserves previously collected evidence", async () => {
    const request = vi.fn(async (url: URL) => {
      if (url.searchParams.has("order[latestUploadedChapter]")) return { result: "ok", data: [work] };
      throw new Error("HTTP_429");
    });
    const result = await collectActiveCatalogCandidates(request, { limit: 2 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].bindings).toEqual([]);
    expect(result.failure).toBe("HTTP_429");
  });
});

describe("Q10 canonical corroboration and multi-source candidates", () => {
  const baseCanonical = {
    provider: "mangabaka" as const,
    externalId: 101,
    title: "Top Tier Providence",
    aliases: ["Ding Ji Qi Yun", "顶级气运"],
    authors: ["Bi Yeon", "Ren Wo Xiao"],
    format: "manhua" as const,
    contentRating: "safe" as const,
  };

  it("corroborates via reversed East Asian author name and reconciles scanlator format mismatch", () => {
    const res = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", authors: ["Yeon-Bi"], format: "manhwa" },
      baseCanonical,
      1,
    );
    expect(res.corroborated).toBe(true);
    expect(res.formatReconciled).toBe(true);
    expect(res.authorConflict).toBe(false);
    expect(res.signals).toContain("author-overlap");
  });

  it("rejects single-title-only matches and conflicting Latin authors", () => {
    const singleTitleOnly = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", format: "manhua" },
      baseCanonical,
      1,
    );
    expect(singleTitleOnly.corroborated).toBe(false);

    const conflictingAuthor = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", aliases: ["Ding Ji Qi Yun"], authors: ["Completely Different"], format: "manhua" },
      baseCanonical,
      2,
    );
    expect(conflictingAuthor.corroborated).toBe(false);
    expect(conflictingAuthor.authorConflict).toBe(true);
  });

  it("resolves canonical works from SQLite lookup with strict Q10 checks", () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
      CREATE TABLE lookup (key TEXT NOT NULL, work_id INTEGER NOT NULL);
    `);
    const w1 = {
      provider: "mangabaka" as const,
      externalId: 101,
      title: "Top Tier Providence",
      aliases: ["Ding Ji Qi Yun", "顶级气运"],
      authors: ["Yoo-Hee"],
      format: "manhua" as const,
      contentRating: "suggestive" as const,
    };
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(1, encodeCatalogPayload(w1));
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:top tier providence", 1);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:ding ji qi yun", 1);

    // Format mismatch + spaceless author match succeeds with format reconciliation
    const matched = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      authors: ["Yoohee"],
      format: "manhwa",
    });
    expect(matched).toMatchObject({
      matched: true,
      workId: "mangabaka:101",
      externalId: 101,
      confidence: "CONFIRMED",
      formatReconciled: true,
    });

    // Author conflict fails closed
    const authorConflict = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      aliases: ["Ding Ji Qi Yun"],
      authors: ["Jane Doe"],
      format: "manhua",
    });
    expect(authorConflict).toEqual({ matched: false, reason: "uncorroborated" });

    // Single normalized title only fails closed
    const titleOnly = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      format: "manhua",
    });
    expect(titleOnly).toEqual({ matched: false, reason: "uncorroborated" });

    // Non-Latin exact script + multi-title + format corroborates across studio/pinyin spelling variance,
    // and placeholder authors ("Field Kosong", "?") never cause false conflicts.
    const w2 = {
      provider: "mangabaka" as const,
      externalId: 202,
      title: "The Devil Butler",
      aliases: ["Magic Emperor", "Devil Housekeeper", "魔皇大管家"],
      authors: ["Bao Ke Ai", "Ye Xiao"],
      format: "manhua" as const,
      contentRating: "safe" as const,
    };
    const w2Pre = {
      ...w2,
      externalId: 203,
      title: "The Devil Butler (Pre-serialization)",
    };
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(2, encodeCatalogPayload(w2));
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(3, encodeCatalogPayload(w2Pre));
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:magic emperor", 2);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:devil housekeeper", 2);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:magic emperor", 3);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:devil housekeeper", 3);
    const disambiguated = resolveCanonicalWorkFromSqlite(db, {
      title: "Magic Emperor",
      aliases: ["Devil Housekeeper", "魔皇大管家"],
      authors: ["Field Kosong", "No two comics (studio)"],
      format: "manhua",
    });
    expect(disambiguated).toMatchObject({
      matched: true,
      workId: "mangabaka:202",
      confidence: "CONFIRMED",
    });

    db.close();
  });

  it("builds multi-source candidates with verified taxonomy, adult warning downgrade, and excluded synopsisVerified", () => {
    const candidate = buildMultiSourceCandidate({
      sourceId: "shinigami",
      sourceMangaId: "sh-1",
      strand: "latest",
      observedAt: date,
      title: "Observed Series",
      format: "Manhwa",
      status: "Ongoing",
      contentRating: "safe",
      rawGenres: ["Action", "Smut"],
      fromDetailEndpoint: true,
      canonicalMatch: {
        workId: "mangabaka:555",
        externalId: 555,
        title: "Observed Series",
        aliases: ["Alt"],
        authors: ["Author One"],
        format: "manhwa",
        contentRating: "safe",
      },
      verifiedChapter: {
        sourceChapterId: "ch-10",
        chapterNumber: 10,
        pageCount: 15,
      },
    });

    expect(candidate.work.workId).toBe("mangabaka:555");
    expect(candidate.work.provider).toBe("mangabaka");
    expect(candidate.work.taxonomyKnown).toBe(true);
    expect(candidate.work.contentRating).toBe("erotica");
    expect(candidate.work.synopsisVerified).toBeUndefined();
    expect(candidate.taxonomyTerms?.some((t) => t.termId === "canonical:action" && t.category === "genre")).toBe(true);
    expect(candidate.chapters).toMatchObject([{ sourceId: "shinigami", sourceChapterId: "ch-10", chapterNumber: 10 }]);
    expect(candidate.bindings).toMatchObject([{ sourceId: "shinigami", sourceMangaId: "sh-1", confidence: "CONFIRMED" }]);
  });

  it("resolves canonical works via bounded indexed Turso lookups without scanning", async () => {
    const executedSql: string[] = [];
    const transport = {
      async execute(specs: { sql: string; args?: (string | number | null)[] }[]) {
        for (const s of specs) executedSql.push(s.sql);
        const first = specs[0];
        if (first.sql.includes("source_bindings")) {
          if (first.args?.[0] === "shinigami" && first.args?.[1] === "sh-bound") {
            return [
              {
                rows: [
                  {
                    work_id: "mangabaka:777",
                    external_id: 777,
                    title: "Bound Canonical Title",
                    aliases_json: JSON.stringify(["Alt Seven"]),
                    authors_json: JSON.stringify(["Writer Seven"]),
                    format: "manhwa",
                    content_rating: "safe",
                  },
                ],
              },
            ];
          }
          return [{ rows: [] }];
        }
        return [
          {
            rows: [
              {
                work_id: "mangabaka:888",
                external_id: 888,
                title: "Top Tier Providence",
                aliases_json: JSON.stringify(["Ding Ji Qi Yun"]),
                authors_json: JSON.stringify(["Cheng Shi"]),
                format: "manhua",
                content_rating: "safe",
              },
            ],
          },
        ];
      },
    };

    const byBinding = await resolveCanonicalWorkFromTurso(transport, "yv3stage_b_", {
      sourceId: "shinigami",
      sourceMangaId: "sh-bound",
      title: "Different Scan Title",
    });
    expect(byBinding).toMatchObject({
      matched: true,
      workId: "mangabaka:777",
      externalId: 777,
      matchSignals: ["existing-source-binding"],
    });

    const byTitleAndAuthor = await resolveCanonicalWorkFromTurso(transport, "yv3stage_b_", {
      sourceId: "asurascans",
      sourceMangaId: "top-tier-new",
      title: "Top Tier Providence",
      authors: ["Cheng Shi"],
      format: "manhwa",
    });
    expect(byTitleAndAuthor).toMatchObject({
      matched: true,
      workId: "mangabaka:888",
      formatReconciled: true,
    });
    expect(executedSql.every((sql) => /\bLIMIT\s+(?:2|48|64)\b/.test(sql))).toBe(true);

    const badNs = await resolveCanonicalWorkFromTurso(transport, "yv3stage_b_; DROP TABLE works", {
      title: "Top Tier Providence",
    });
    expect(badNs).toEqual({ matched: false, reason: "invalid-namespace" });
  });

  it("extracts valid parenthetical alt titles while rejecting year/edition/format tags", () => {
    expect(
      extractParentheticalAltTitles("Lazy Prince Becomes a Genius (Reformation of the Deadbeat Noble)"),
    ).toEqual(["Reformation of the Deadbeat Noble", "Lazy Prince Becomes a Genius"]);

    for (const tagged of [
      "Solo Leveling (2022)",
      "Title (Remake)",
      "Title (Colored)",
      "Title (Official)",
      "The Devil Butler (Pre-serialization)",
      "Title (Promo)",
      "Title (Pilot)",
      "Title (One-Shot)",
      "Short (Alt)",
    ]) {
      expect(extractParentheticalAltTitles(tagged)).toEqual([]);
    }

    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
      CREATE TABLE lookup (key TEXT NOT NULL, work_id INTEGER NOT NULL);
    `);
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(
      6459,
      encodeCatalogPayload({
        provider: "mangabaka",
        externalId: 6459,
        title: "The Lazy Lord Masters the Sword",
        aliases: ["나태 공자, 노력 천재 되다", "Reformation of the Deadbeat Noble"],
        authors: ["Deung-Byeol Lee", "doip"],
        format: "manhwa",
        contentRating: "safe",
      }),
    );
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:reformation of the deadbeat noble", 6459);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:나태 공자 노력 천재 되다", 6459);

    const matched = resolveCanonicalWorkFromSqlite(db, {
      title: "Lazy Prince Becomes a Genius (Reformation of the Deadbeat Noble)",
      authors: ["doip", "이등별"],
      format: "manhwa",
    });
    expect(matched).toMatchObject({
      matched: true,
      workId: "mangabaka:6459",
      confidence: "CONFIRMED",
    });
    db.close();
  });

  it("splits Latin comma-separated aliases while keeping full strings and preserving Korean comma aliases", () => {
    expect(expandAliasVariants(["나태 공자, 노력 천재 되다"])).toEqual(["나태 공자, 노력 천재 되다"]);

    expect(
      expandAliasVariants([
        "A Fourth-Class Human in a Fallen World, How to Survive in a Ruined World as a Grade 4 Human",
      ]),
    ).toEqual([
      "A Fourth-Class Human in a Fallen World, How to Survive in a Ruined World as a Grade 4 Human",
      "A Fourth-Class Human in a Fallen World",
      "How to Survive in a Ruined World as a Grade 4 Human",
    ]);

    expect(expandAliasVariants(["I, Robot"])).toEqual(["I, Robot"]);
  });

  it("trims stray trailing commas and semicolons on authors and aliases", () => {
    expect(trimTrailingDelimiters("BONGUN,")).toBe("BONGUN");
    expect(trimTrailingDelimiters("Writer Name;, ")).toBe("Writer Name");

    const candidate = buildMultiSourceCandidate({
      sourceId: "shinigami",
      sourceMangaId: "sh-bongun",
      strand: "latest",
      observedAt: date,
      title: "All-Rounder",
      aliases: ["All-Rounder Alt,"],
      authors: ["JRobin", "BONGUN,"],
      format: "manhwa",
      fromDetailEndpoint: false,
    });
    expect(candidate.work.authors).toEqual(["JRobin", "BONGUN"]);
    expect(candidate.work.aliases).toEqual(["All-Rounder Alt"]);
  });

  it("supports 1-char phonetic Latin author match when format & exact title match, without weakening conflicts", () => {
    const heavyKnight = {
      provider: "mangabaka" as const,
      externalId: 3691,
      title: "The Exiled Heavy Knight Knows How to Game the System",
      aliases: ["Tsuihou Sareta Tensei Juukishi wa Game Chishiki de Musou Suru"],
      authors: ["Lee Brocco", "Nekoko"],
      format: "manga" as const,
      contentRating: "safe" as const,
    };

    const phoneticOk = evaluateCanonicalCorroboration(
      {
        title: "Tsuihou sareta Tensei Juukishi wa Game Chishiki de Musou suru",
        authors: ["Necoco"],
        format: "manga",
      },
      heavyKnight,
      1,
    );
    expect(phoneticOk).toMatchObject({
      corroborated: true,
      formatReconciled: false,
      authorConflict: false,
    });
    expect(phoneticOk.signals).toContain("author-phonetic-overlap");

    // Format mismatch must NOT reconcile via phonetic author match alone.
    const phoneticFormatMismatch = evaluateCanonicalCorroboration(
      {
        title: "Tsuihou sareta Tensei Juukishi wa Game Chishiki de Musou suru",
        authors: ["Necoco"],
        format: "manhwa",
      },
      heavyKnight,
      1,
    );
    expect(phoneticFormatMismatch.corroborated).toBe(false);

    // Distinct short or unrelated names must still reject.
    const shortReject = evaluateCanonicalCorroboration(
      { title: "Some Title", authors: ["Yuki"], format: "manga" },
      { ...heavyKnight, title: "Some Title", authors: ["Yuuki"] },
      1,
    );
    expect(shortReject.corroborated).toBe(false);
    expect(shortReject.authorConflict).toBe(true);

    const distinctReject = evaluateCanonicalCorroboration(
      { title: "Some Title", authors: ["Alice"], format: "manga" },
      { ...heavyKnight, title: "Some Title", authors: ["Bob"] },
      1,
    );
    expect(distinctReject.corroborated).toBe(false);
    expect(distinctReject.authorConflict).toBe(true);
  });

  it("breaks multi-candidate corroboration ties only on strict dominance and rejects exact ties", () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
      CREATE TABLE lookup (key TEXT NOT NULL, work_id INTEGER NOT NULL);
    `);

    const primaryKings = {
      provider: "mangabaka" as const,
      externalId: 24944,
      title: "The King's Avatar",
      aliases: ["Quanzhi Gaoshou", "Full-Time Expert", "全职高手"],
      authors: ["Chang Pan Yong Zhe", "Hudie Lan"],
      format: "manhua" as const,
      contentRating: "safe" as const,
    };
    const rebootKings = {
      provider: "mangabaka" as const,
      externalId: 42289,
      title: "The King's Avatar",
      aliases: ["Quanzhi Gaoshou", "全职高手"],
      authors: ["Hudie Lan", "TAKU"],
      format: "manhua" as const,
      contentRating: "safe" as const,
    };
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(24944, encodeCatalogPayload(primaryKings));
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(42289, encodeCatalogPayload(rebootKings));
    for (const t of ["the king s avatar", "quanzhi gaoshou", "full time expert", "全职高手"]) {
      db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run(`title:${t}`, 24944);
    }
    for (const t of ["the king s avatar", "quanzhi gaoshou", "全职高手"]) {
      db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run(`title:${t}`, 42289);
    }

    const kingsResolved = resolveCanonicalWorkFromSqlite(db, {
      title: "The King's Avatar",
      aliases: ["Quanzhi Gaoshou", "Full-Time Expert", "全职高手"],
      authors: ["Chang Pan Yong Zhe"],
      format: "manhua",
    });
    expect(kingsResolved).toMatchObject({
      matched: true,
      workId: "mangabaka:24944",
    });

    // Exact dominance tie must remain ambiguous-multiple.
    const tieA = {
      provider: "mangabaka" as const,
      externalId: 8781,
      title: "Daily Life of a Couple",
      aliases: ["ある日彼氏が"],
      authors: ["Fuyuki Kiyu"],
      format: "manga" as const,
      contentRating: "safe" as const,
    };
    const tieB = { ...tieA, externalId: 187914 };
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(8781, encodeCatalogPayload(tieA));
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(187914, encodeCatalogPayload(tieB));
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:daily life of a couple", 8781);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:daily life of a couple", 187914);

    const tied = resolveCanonicalWorkFromSqlite(db, {
      title: "Aru Hi Kareshi",
      aliases: ["Daily Life of a Couple", "ある日彼氏が"],
      authors: ["Kiyu Fuyuki"],
      format: "manga",
    });
    expect(tied).toEqual({ matched: false, reason: "ambiguous-multiple" });
    db.close();
  });

  it("avoids >24 FTS5 truncation and runs Step 2 across aliases when Step 1 yields only uncorroborated namesakes", async () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");
    const ns = "yv3stage_b_";
    const tableNames = ["works", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"];
    const tableRe = new RegExp(`\\b(${tableNames.join("|")})\\b`, "g");
    const db = new sqlite.DatabaseSync(":memory:");
    for (const ddl of [...V3_TABLE_STATEMENTS, ...V3_INDEX_STATEMENTS]) {
      db.exec(
        ddl
          .replace(tableRe, (_, name) => `${ns}${name}`)
          .replace(/\bidx_[a-z0-9_]+\b/g, (name) => `${ns}${name}`),
      );
    }
    db.exec(`${prefixFtsDdl(V3_FTS_TABLE_SQL, ns)};`);
    for (const trg of V3_FTS_TRIGGER_STATEMENTS) {
      db.exec(`${prefixFtsDdl(trg, ns)};`);
    }

    const insertWork = db.prepare(`
      INSERT INTO "${ns}works" (
        work_id, provider, external_id, title, normalized_title, search_text_json,
        norm_aliases_flat, norm_authors_flat, aliases_json, authors_json,
        format, status, content_rating, is_nsfw, popular_score, chapter_count,
        taxonomy_known, updated_at, snapshot_id
      ) VALUES (?, 'mangabaka', ?, ?, ?, ?, ?, ?, ?, ?, 'manhwa', 'ongoing', 'safe', 0, 100, 0, 1, '2026-12-01T00:00:00.000Z', 'snap')
    `);

    const insertRow = (extId: number, title: string, aliases: string[], authors: string[]) => {
      const nt = normalizeTitle(title);
      const flat = serializeCatalogFlatFields(aliases, authors);
      insertWork.run(
        `mangabaka:${extId}`,
        extId,
        title,
        nt,
        serializeCatalogSearchText(title, aliases, authors),
        flat.normAliasesFlat,
        flat.normAuthorsFlat,
        JSON.stringify(aliases),
        JSON.stringify(authors),
      );
    };

    // Row 1: uncorroborated Step 1 namesake with conflicting author
    insertRow(
      90001,
      "Lazy Prince Becomes a Genius (Reformation of the Deadbeat Noble)",
      [],
      ["Completely Different Author"],
    );

    // Rows 2-31: 30 noisy FTS5 hits containing "reformation", "deadbeat", "noble"
    for (let i = 1; i <= 30; i += 1) {
      insertRow(
        91000 + i,
        `Chronicles of Reformation for the Deadbeat Noble Volume ${i}`,
        [],
        [`Noisy Author ${i}`],
      );
    }

    // Row 32 (past LIMIT 24): authoritative hit matched via norm_aliases_flat
    insertRow(
      6459,
      "The Lazy Lord Masters the Sword",
      ["나태 공자, 노력 천재 되다", "Reformation of the Deadbeat Noble"],
      ["Deung-Byeol Lee", "doip"],
    );

    const transport = {
      async execute(specs: { sql: string; args?: (string | number | null)[] }[]) {
        return specs.map(({ sql, args = [] }) => ({
          rows: db.prepare(sql).all(...args),
        }));
      },
    };

    const resolved = await resolveCanonicalWorkFromTurso(transport, ns, {
      sourceId: "komiku-ii",
      sourceMangaId: "496485::lazy-prince-becomes-a-genius",
      title: "Lazy Prince Becomes a Genius (Reformation of the Deadbeat Noble)",
      aliases: ["나태 공자, 노력 천재 되다"],
      authors: ["doip", "이등별"],
      format: "manhwa",
    });

    expect(resolved).toMatchObject({
      matched: true,
      workId: "mangabaka:6459",
      externalId: 6459,
      confidence: "CONFIRMED",
    });
    db.close();
  });

  it("strips Japanese digital/bonus edition suffixes safely and preserves script minimum lengths", () => {
    expect(
      stripEditionBonusSuffix("Kimi to Sakura no Hanataba wo - Denshi Gentei Egaki Oroshi Tokuten-tsuki"),
    ).toBe("Kimi to Sakura no Hanataba wo");
    expect(stripEditionBonusSuffix("君と桜の花束を　電子限定描きおろし特典つき")).toBe("君と桜の花束を");
    expect(stripEditionBonusSuffix("君と桜の花束を - Denshi Gentei")).toBe("君と桜の花束を");
    expect(stripEditionBonusSuffix("Kimi to Sakura - Denshi Gentei / 電子限定版")).toBe("Kimi to Sakura");
    expect(stripEditionBonusSuffix("君と桜の花束を 電子限定 / Denshi Gentei")).toBe("君と桜の花束を");
    expect(stripEditionBonusSuffix("Kimi to Sakura, - Denshi Gentei")).toBe("Kimi to Sakura");
    expect(stripEditionBonusSuffix("恋雨 - 電子限定")).toBe("恋雨");

    expect(stripEditionBonusSuffix("Kimi to Sakura")).toBeNull();
    expect(stripEditionBonusSuffix("Denshi Gentei")).toBeNull();
    expect(stripEditionBonusSuffix("電子限定版")).toBeNull();
    expect(stripEditionBonusSuffix("abc - Denshi Gentei")).toBeNull();
    expect(stripEditionBonusSuffix("あ - 電子限定")).toBeNull();

    expect(expandAliasVariants(["君と桜の花束を　電子限定描きおろし特典つき"])).toEqual([
      "君と桜の花束を　電子限定描きおろし特典つき",
      "君と桜の花束を",
    ]);
  });

  it("resolves compact-name phonetic authors and digital-bonus stripped titles in SQLite & Turso FTS5 while rejecting uncorroborated/conflicting cases", async () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");

    const fireMageCanonical = {
      provider: "mangabaka" as const,
      externalId: 608839,
      title: "The World's Strongest Fire Mage",
      aliases: ["Sekai Saikyou no Honoo Mahoutsukai", "The World's Strongest Fire Mage", "世界最強の炎魔法使い"],
      authors: ["Kuunerudeburu (Imashime)", "Mukasa"],
      format: "manga" as const,
      contentRating: "safe" as const,
    };
    const sakuraCanonical = {
      provider: "mangabaka" as const,
      externalId: 576488,
      title: "A Bouquet of Cherry Blossoms for You",
      aliases: ["A Bouquet of Cherry Blossoms for You", "Kimi to Sakura no Hanataba o", "Kimi to Sakura no Hanataba wo", "君と桜の花束を"],
      authors: ["saku"],
      format: "manga" as const,
      contentRating: "safe" as const,
    };

    const dbSqlite = new sqlite.DatabaseSync(":memory:");
    dbSqlite.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
      CREATE TABLE lookup (key TEXT NOT NULL, work_id INTEGER NOT NULL);
    `);
    for (const workItem of [fireMageCanonical, sakuraCanonical]) {
      dbSqlite.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(workItem.externalId, encodeCatalogPayload(workItem));
      const keys = new Set(
        [workItem.title, ...workItem.aliases]
          .map((t) => normalizeTitle(t))
          .filter((t): t is string => Boolean(t)),
      );
      for (const nt of keys) {
        dbSqlite.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run(`title:${nt}`, workItem.externalId);
      }
    }

    const ns = "yv3stage_b_";
    const tableNames = ["works", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"];
    const tableRe = new RegExp(`\\b(${tableNames.join("|")})\\b`, "g");
    const dbTurso = new sqlite.DatabaseSync(":memory:");
    for (const ddl of [...V3_TABLE_STATEMENTS, ...V3_INDEX_STATEMENTS]) {
      dbTurso.exec(
        ddl
          .replace(tableRe, (_, name) => `${ns}${name}`)
          .replace(/\bidx_[a-z0-9_]+\b/g, (name) => `${ns}${name}`),
      );
    }
    dbTurso.exec(`${prefixFtsDdl(V3_FTS_TABLE_SQL, ns)};`);
    for (const trg of V3_FTS_TRIGGER_STATEMENTS) {
      dbTurso.exec(`${prefixFtsDdl(trg, ns)};`);
    }
    const insertTursoWork = dbTurso.prepare(`
      INSERT INTO "${ns}works" (
        work_id, provider, external_id, title, normalized_title, search_text_json,
        norm_aliases_flat, norm_authors_flat, aliases_json, authors_json,
        format, status, content_rating, is_nsfw, popular_score, chapter_count,
        taxonomy_known, updated_at, snapshot_id
      ) VALUES (?, 'mangabaka', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ongoing', 'safe', 0, 100, 0, 1, '2026-12-01T00:00:00.000Z', 'snap')
    `);
    for (const workItem of [fireMageCanonical, sakuraCanonical]) {
      const nt = normalizeTitle(workItem.title);
      const flat = serializeCatalogFlatFields(workItem.aliases, workItem.authors);
      insertTursoWork.run(
        `mangabaka:${workItem.externalId}`,
        workItem.externalId,
        workItem.title,
        nt,
        serializeCatalogSearchText(workItem.title, workItem.aliases, workItem.authors),
        flat.normAliasesFlat,
        flat.normAuthorsFlat,
        JSON.stringify(workItem.aliases),
        JSON.stringify(workItem.authors),
        workItem.format,
      );
    }
    const transport = {
      async execute(specs: { sql: string; args?: (string | number | null)[] }[]) {
        return specs.map(({ sql, args = [] }) => ({
          rows: dbTurso.prepare(sql).all(...args),
        }));
      },
    };

    const fireMageCandidate = {
      sourceId: "komiku-ii",
      sourceMangaId: "514808::sekai-saikyou-no-honnou-mahoutsukai",
      title: "Sekai Saikyou no Honnou Mahoutsukai",
      aliases: ["世界最強の炎魔法使い", "The World’s Strongest Fire Wizard"],
      authors: ["Kuneru Deburu"],
      format: "manga",
    };
    const fireMageSqlite = resolveCanonicalWorkFromSqlite(dbSqlite, fireMageCandidate);
    expect(fireMageSqlite).toMatchObject({
      matched: true,
      workId: "mangabaka:608839",
      externalId: 608839,
      confidence: "CONFIRMED",
      formatReconciled: false,
    });
    expect(fireMageSqlite.matchSignals).toEqual(
      expect.arrayContaining(["author-phonetic-overlap", "non-latin-exact-alias"]),
    );

    const fireMageTurso = await resolveCanonicalWorkFromTurso(transport, ns, fireMageCandidate);
    expect(fireMageTurso).toMatchObject({
      matched: true,
      workId: "mangabaka:608839",
      externalId: 608839,
      confidence: "CONFIRMED",
      formatReconciled: false,
    });
    expect(fireMageTurso.matchSignals).toEqual(
      expect.arrayContaining(["author-phonetic-overlap", "non-latin-exact-alias"]),
    );

    const sakuraCandidate = {
      sourceId: "komiku-ii",
      sourceMangaId: "508282::kimi-to-sakura-no-hanataba-wo-denshi-gentei-egaki-oroshi-tokuten-tsuki",
      title: "Kimi to Sakura no Hanataba wo - Denshi Gentei Egaki Oroshi Tokuten-tsuki",
      aliases: ["君と桜の花束を　電子限定描きおろし特典つき"],
      authors: ["saku"],
      format: "manga",
    };
    const sakuraSqlite = resolveCanonicalWorkFromSqlite(dbSqlite, sakuraCandidate);
    expect(sakuraSqlite).toMatchObject({
      matched: true,
      workId: "mangabaka:576488",
      externalId: 576488,
      confidence: "CONFIRMED",
      formatReconciled: false,
    });
    expect(sakuraSqlite.matchSignals).toEqual(
      expect.arrayContaining(["author-overlap", "non-latin-exact-alias", "multi-title-hits:2"]),
    );

    const sakuraTurso = await resolveCanonicalWorkFromTurso(transport, ns, sakuraCandidate);
    expect(sakuraTurso).toMatchObject({
      matched: true,
      workId: "mangabaka:576488",
      externalId: 576488,
      confidence: "CONFIRMED",
      formatReconciled: false,
    });
    expect(sakuraTurso.matchSignals).toEqual(
      expect.arrayContaining(["author-overlap", "non-latin-exact-alias", "multi-title-hits:2"]),
    );

    // Negative (a): conflicting Latin author with edit distance > 1 must reject as authorConflict / uncorroborated.
    const conflictingAuthorCandidate = {
      ...fireMageCandidate,
      authors: ["Different Author"],
    };
    const conflictingEval = evaluateCanonicalCorroboration(conflictingAuthorCandidate, fireMageCanonical, 1);
    expect(conflictingEval).toMatchObject({ corroborated: false, authorConflict: true });
    expect(resolveCanonicalWorkFromSqlite(dbSqlite, conflictingAuthorCandidate)).toEqual({
      matched: false,
      reason: "uncorroborated",
    });
    expect(await resolveCanonicalWorkFromTurso(transport, ns, conflictingAuthorCandidate)).toEqual({
      matched: false,
      reason: "uncorroborated",
    });

    // Generic single studio tokens must stay excluded from compact-name phonetic matching.
    const genericStudioConflict = evaluateCanonicalCorroboration(
      { title: "The World's Strongest Fire Mage", authors: ["Studio"], format: "manga" },
      { ...fireMageCanonical, authors: ["Studios"] },
      1,
    );
    expect(genericStudioConflict).toMatchObject({ corroborated: false, authorConflict: true });

    // Negative (b): bonus-edition stripped title without corroborating author/non-Latin/multi-title must reject as uncorroborated.
    const singleStrippedTitleCandidate = {
      title: "Kimi to Sakura no Hanataba wo - Denshi Gentei Egaki Oroshi Tokuten-tsuki",
      aliases: [],
      authors: [],
      format: "manga",
    };
    expect(evaluateCanonicalCorroboration(singleStrippedTitleCandidate, sakuraCanonical, 1)).toMatchObject({
      corroborated: false,
      authorConflict: false,
    });
    expect(resolveCanonicalWorkFromSqlite(dbSqlite, singleStrippedTitleCandidate)).toEqual({
      matched: false,
      reason: "uncorroborated",
    });
    expect(await resolveCanonicalWorkFromTurso(transport, ns, singleStrippedTitleCandidate)).toEqual({
      matched: false,
      reason: "uncorroborated",
    });

    dbSqlite.close();
    dbTurso.close();
  });

  it("Gap A: upgrades both 'unknown' and 'safe' content ratings when taxonomy flags NSFW tags", () => {
    const baseRecord = {
      sourceId: "komikindo",
      sourceMangaId: "k-1",
      strand: "popular" as const,
      observedAt: "2026-12-07T00:00:00.000Z",
      title: "Sample Mixed Title",
      fromDetailEndpoint: true,
    };

    const unknownWithEcchi = buildMultiSourceCandidate({
      ...baseRecord,
      contentRating: "unknown",
      rawGenres: ["Action", "Ecchi"],
    });
    expect(unknownWithEcchi.work.contentRating).toBe("suggestive");

    const unknownWithAdult = buildMultiSourceCandidate({
      ...baseRecord,
      sourceId: "komiknesia",
      contentRating: "unknown",
      rawGenres: ["Romance", "Adult", "Smut"],
    });
    expect(unknownWithAdult.work.contentRating).toBe("erotica");

    const safeWith18Plus = buildMultiSourceCandidate({
      ...baseRecord,
      sourceId: "westmanga",
      contentRating: "safe",
      rawGenres: ["Drama", "18+"],
    });
    expect(safeWith18Plus.work.contentRating).toBe("pornographic");

    // Never weaken an existing stricter provider rating.
    const alreadyPornographic = buildMultiSourceCandidate({
      ...baseRecord,
      contentRating: "pornographic",
      rawGenres: ["Ecchi"],
    });
    expect(alreadyPornographic.work.contentRating).toBe("pornographic");
  });

  it.each([
    ["komikindo", "safe", "erotica", "erotica"],
    ["komikindo", "pornographic", "suggestive", "pornographic"],
    ["komikindo", "unknown", "unknown", "unknown"],
    ["doujindesu", "safe", "safe", "suggestive"],
  ] as const)("preserves restrictive evidence for %s (%s, %s)", (sourceId, canonicalRating, contentRating, expected) => {
    const candidate = buildMultiSourceCandidate({
      sourceId,
      sourceMangaId: "fixture",
      strand: "popular",
      observedAt: "2026-12-07T00:00:00.000Z",
      title: "Sample Title",
      fromDetailEndpoint: true,
      contentRating,
      canonicalMatch: {
        workId: "mangabaka:1",
        externalId: 1,
        title: "Sample Title",
        aliases: [],
        authors: [],
        format: "manga",
        contentRating: canonicalRating,
      },
    });
    expect(candidate.work.contentRating).toBe(expected);
  });
});
