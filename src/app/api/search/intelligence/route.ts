import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { applyRateLimitHeaders, checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { rankSearchIntelligence } from "@/server/lib/search/search-intelligence-service";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { matchMangaBakaWorks } from "@/server/lib/metadata/mangabaka";
import { discoverLocalMetadataWorks } from "@/server/lib/metadata/local-catalog-index";
import { isTursoCatalogEnabled, lookupTursoCatalog } from "@/server/lib/metadata/turso-catalog";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4 * 1024 * 1024;

const bindingSchema = z.object({
  sourceId: z.string().min(1).max(80),
  mangaId: z.string().min(1).max(500),
  title: z.string().min(1).max(300),
  coverUrl: z.string().max(2000).optional(),
  latestChapter: z.string().max(200).optional(),
  language: z.string().max(32).optional(),
  format: z.string().max(80).optional(),
  score: z.union([z.number(), z.string()]).optional(),
});

const candidateSchema = z.object({
  canonicalKey: z.string().min(1).max(500),
  sourceId: z.string().min(1).max(80),
  mangaId: z.string().min(1).max(500),
  title: z.string().min(1).max(300),
  coverUrl: z.string().max(2000).optional(),
  originalTitle: z.string().max(300).optional(),
  alternativeTitles: z.array(z.string().max(300)).max(20).optional(),
  author: z.string().max(300).optional(),
  description: z.string().max(4000).optional(),
  genres: z.array(z.string().max(80)).max(40).optional(),
  format: z.string().max(80).optional(),
  status: z.string().max(80).optional(),
  score: z.number().optional(),
  sourceBindings: z.array(bindingSchema).max(20).optional(),
});

const tagSchema = z.object({
  raw: z.string().max(100),
  id: z.string().max(100),
  label: z.string().max(100),
  category: z.enum(["genre", "format", "status"]),
  confidence: z.number().min(0).max(1),
  operator: z.enum(["include", "exclude"]).optional(),
});

const bodySchema = z.object({
  query: z.string().max(300),
  tags: z.array(tagSchema).max(12).default([]),
  candidates: z.array(candidateSchema).max(40).default([]),
});

export async function POST(request: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(request, "searchIntelligence");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit, {
      unavailableMessage: "Search intelligence temporarily unavailable",
    });
  }

  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!body.ok && body.status === 413) {
    return applyRateLimitHeaders(
      NextResponse.json({ error: { message: "Search intelligence payload too large" } }, { status: 413 }),
      rateLimit
    );
  }
  const parsed = bodySchema.safeParse(body.ok ? body.data : null);
  if (!parsed.success) {
    return applyRateLimitHeaders(
      NextResponse.json(
        { error: { message: "Invalid search intelligence payload" } },
        { status: 400 }
      ),
      rateLimit
    );
  }

  const hideNsfw = (await getVerifiedRequestReadOptions(request)).hideNsfw !== false;
  const useTurso=isTursoCatalogEnabled();
  const [result,remote,localMatches] = await Promise.all([
    rankSearchIntelligence({ ...parsed.data, hideNsfw }),
    useTurso?lookupTursoCatalog(parsed.data.query,undefined,true):Promise.resolve(null),
    useTurso?Promise.resolve([]):matchMangaBakaWorks(parsed.data.query),
  ]);
  const metadataWorks=useTurso?(remote&&remote.works.length<=3&&remote.works.every(w=>w.contentRating==="safe")?remote.works:[]):localMatches;
  const metadataDiscovery=useTurso?(remote?.discovery??[]):discoverLocalMetadataWorks(parsed.data.query);
  return applyRateLimitHeaders(NextResponse.json({ data: { ...result, ...(metadataWorks.length ? { metadataWorks } : {}), ...(metadataDiscovery.length?{metadataDiscovery}:{}) } }), rateLimit);
}
