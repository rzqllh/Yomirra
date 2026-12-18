import { afterEach, expect, it, vi } from "vitest";
import { downloadsFallback, prepareDownloadsShell } from "../downloads-shell";
import { DOWNLOADS_SHELL_CACHE_NAME, SAFE_OFFLINE_PAGE_HEADER, SAFE_OFFLINE_PAGE_SCOPE } from "../pwa-cache-policy";

const headers = { "Content-Type": "text/html", [SAFE_OFFLINE_PAGE_HEADER]: SAFE_OFFLINE_PAGE_SCOPE };
const request = (path: string, mode = "navigate") => ({ request: { url: "https://app.test" + path, mode } as Request });

afterEach(() => vi.unstubAllGlobals());

it("refreshes only an anonymous safe document and keeps it apart from user media", async () => {
  const response = new Response("downloads", { headers });
  const put = vi.fn();
  const open = vi.fn(async () => ({ put, match: async () => response }));
  vi.stubGlobal("caches", { open });
  vi.stubGlobal("fetch", vi.fn(async () => response));
  await prepareDownloadsShell();
  expect(fetch).not.toHaveBeenCalled();
  await prepareDownloadsShell(true);
  expect(fetch).toHaveBeenCalledWith("/downloads", expect.objectContaining({ credentials: "omit", redirect: "error" }));
  expect(open).toHaveBeenCalledWith(DOWNLOADS_SHELL_CACHE_NAME);
  expect(put).toHaveBeenCalledWith("/downloads", response);
});

it("never replaces the shell with a challenge, an unmarked document or an RSC payload", async () => {
  const put = vi.fn();
  vi.stubGlobal("caches", { open: async () => ({ put }) });
  for (const candidate of [{}, { ...headers, "x-vercel-mitigated": "challenge" }, { ...headers, "Content-Type": "text/x-component" }]) {
    vi.stubGlobal("fetch", async () => new Response("unexpected", { headers: candidate }));
    await expect(prepareDownloadsShell(true)).rejects.toThrow("Unsafe downloads document");
  }
  expect(put).not.toHaveBeenCalled();
});

it("only restores Downloads or redirects the offline start page", async () => {
  const shell = new Response("downloads", { headers });
  const match = vi.fn().mockResolvedValue(shell);
  vi.stubGlobal("caches", { match });
  for (const path of ["/api/health", "/account", "/admin", "/manga/source/id/read/chapter"]) {
    expect(await downloadsFallback(request(path))).toBeUndefined();
  }
  expect(await downloadsFallback(request("/downloads", "cors"))).toBeUndefined();
  expect(match).not.toHaveBeenCalled();
  expect(await downloadsFallback(request("/downloads"))).toBe(shell);
  expect((await downloadsFallback(request("/")))?.headers.get("location")).toBe("https://app.test/downloads");
  match.mockResolvedValue(undefined);
  expect(await downloadsFallback(request("/"))).toBeUndefined();
});
