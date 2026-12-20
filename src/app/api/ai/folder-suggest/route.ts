import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getGeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { buildFolderSuggestPrompt } from "@/server/lib/ai/prompts";
import { applyRateLimitHeaders, checkRateLimit, getRateLimitIdentity } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { folderTags, type FolderResult } from "@/shared/lib/folder-suggestions";

const input = z.strictObject({
  folderName: z.string().trim().min(1).max(40),
  items: z.array(z.strictObject({
    id: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    vibeTags: z.array(z.string().trim().min(1).max(48)).max(5),
  })).min(1).max(200),
});

export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, 6, 3600, false, "folder-suggest");
  const json = (data: FolderResult, status = 200) => applyRateLimitHeaders(
    NextResponse.json({ data }, { status, headers: { "Cache-Control": "private, no-store" } }), limit,
  );
  const fallback = { ok: false, fallback: true } as const;
  if (!limit.success) return json(fallback);
  const body = await readBoundedJson(request, 384 * 1024);
  if (!body.ok) return json(fallback, body.status);
  const parsed = input.safeParse(body.data);
  if (!parsed.success) return json(fallback, 400);
  const { items } = parsed.data;
  if (new Set(items.map((item) => item.id)).size !== items.length) return json(fallback, 400);
  try {
    // Keep the prompt and its ephemeral references stable across library order changes.
    items.sort((a, b) => a.title.localeCompare(b.title) ||
      JSON.stringify(a.vibeTags).localeCompare(JSON.stringify(b.vibeTags)));
    const built = buildFolderSuggestPrompt(parsed.data);
    if (!built) return json(fallback);
    const byRef = new Map(items.map((item, index) => ["item-" + (index + 1), item]));
    const result = await getGeminiGateway().generate({
      ...built, taskType: "folder_autosuggest", clientId: getRateLimitIdentity(request),
      acceptOutput: ({ suggestions }) => new Set(suggestions.map((s) => s.id)).size === suggestions.length &&
        suggestions.every((s) => byRef.has(s.id)),
    });
    if (!result.ok) return json(fallback);
    const suggestions = result.data.suggestions.map(({ id, rationale }) => ({
      id: byRef.get(id)!.id, rationale: rationale.replace(/\s+/g, " "),
    }));
    const matchedTags = result.data.suggestions.flatMap(({ id }) => byRef.get(id)!.vibeTags);
    const seeds = folderTags(result.data.folderSeedTags);
    return json({ ok: true, suggestions, folderSeedTags: seeds.length ? seeds : folderTags(matchedTags) });
  } catch {
    return json(fallback);
  }
}
