// Read-only, fixed public metadata endpoints already used by Yomirra.
// No cookies, account, chapter, image, proxy, redirects, or retry traffic.
// Output only field coverage and HTTP status; never log upstream bodies/titles.
const endpoints = [
  ["mangadex", "https://api.mangadex.org/manga?limit=1&contentRating%5B%5D=safe"],
  ["shinigami", "https://api.shinigami.io/v1/manga/list?offset=0&limit=1&sort=popularity"],
  ["komiku", "https://api.komiku.org/manga"],
  ["komiku-ii", "https://01.komiku.asia/api/v2/comics?page=1"],
  ["komiku-ii-facets", "https://01.komiku.asia/api/v2/comics/filters"],
  ["asurascans", "https://api.asurascans.com/api/series?page=1"],
  ["komikindo-facets", "https://komikindo.ch/daftar-manga/"],
  ["komiknesia", "https://api-be.komiknesia.my.id/api/contents?page=1&limit=1"],
  ["doujindesu", "https://doujin.desu.xxx/api/manga?limit=1"],
  ["westmanga-facets", "https://v1.westmanga.my/api/contents/genres"],
];
const MAX_BYTES = 1024 * 1024;
async function boundedText(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("NO_BODY");
  const decoder = new TextDecoder();
  let bytes = 0, body = "";
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return body + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw Error("RESPONSE_LIMIT");
      body += decoder.decode(value, {stream: true});
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
function summarizeJson(value) {
  const root = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const rows = [value, root.data, root.items, root.manga, root.genres].find(Array.isArray);
  const list = rows ?? [];
  const row = list[0] ?? {};
  const counts = {
    rows: list.length,
    genres: list.filter(item => Array.isArray(item?.genres) || Array.isArray(item?.taxonomy?.Genre) || Array.isArray(item?.attributes?.tags) || Array.isArray(item?.manga_genres)).length,
    format: list.filter(item => typeof item?.type === "string" || typeof item?.format === "string" || Array.isArray(item?.taxonomy?.Format)).length,
    status: list.filter(item => item?.status != null || item?.attributes?.status != null).length,
  };
  return {shape: Array.isArray(value) ? "array" : "object", counts,
    firstRowKeys: typeof row === "object" && row !== null ? Object.keys(row).sort().slice(0, 40) : [],
    encryptedEnvelope: root.encrypted === true,
    taxonomyArray: Array.isArray(root.genres),
    taxonomyCount: Array.isArray(root.genres) ? root.genres.length : undefined};
}
for (const [source, url] of endpoints) {
  const observation = {source, status: null, outcome: "UNVERIFIED"};
  try {
    const response = await fetch(url, {redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000), headers: {Accept: "application/json, text/html", "User-Agent": "Yomirra-Catalog-Evidence/1.0 (https://github.com/rzqllh/Yomirra)"}});
    observation.status = response.status;
    if (!response.ok) { await response.body?.cancel(); observation.outcome = "HTTP_ERROR"; }
    else {
      const body = await boundedText(response);
      if (response.headers.get("content-type")?.includes("json")) Object.assign(observation, summarizeJson(JSON.parse(body)));
      else Object.assign(observation, {
        shape: "html",
        genreControls: (body.match(/name=["'](?:genre(?:\[\])?|genres(?:\[\])?)["']/gi) ?? []).length,
        typeControls: (body.match(/name=["'](?:type|format)(?:\[\])?["']/gi) ?? []).length,
        statusControls: (body.match(/name=["']status(?:\[\])?["']/gi) ?? []).length,
        genreLinks: (body.match(/href=["'][^"']*\/genres?\/[^"']+["']/gi) ?? []).length,
      });
      observation.outcome = "SHAPE_OBSERVED";
    }
  } catch (error) {
    observation.error = error?.name === "TimeoutError" ? "TIMEOUT" : error?.message === "RESPONSE_LIMIT" ? "RESPONSE_LIMIT" : "REQUEST_FAILED";
  }
  console.log("FILTER_OBSERVATION " + JSON.stringify(observation));
}
console.log("Scope: structural sample only. Not operator acceptance or catalog completeness.");
