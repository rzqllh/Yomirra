// @vitest-environment node
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { deleteApp as deleteAdminApp, getApps, initializeApp as initializeAdminApp } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { deleteApp, initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from "firebase/auth";
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { GET as getDetail } from "@/app/api/sources/[sourceId]/manga/[mangaId]/route";
import { GET as getChapters } from "@/app/api/sources/[sourceId]/manga/[mangaId]/chapters/route";
import { GET as getPages } from "@/app/api/sources/[sourceId]/manga/[mangaId]/chapters/[chapterId]/pages/route";
import { GET as getImage } from "@/app/api/proxy/image/route";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { normalizeKomikuIIMangaDetail } from "@/server/lib/sources/adapters/komiku-ii/normalizer";
import { DEFAULT_CAPABILITIES } from "@/shared/sources/source-capabilities";
import type { MangaSource } from "@/shared/sources/source-types";
import { DELETE, POST } from "../route";

vi.mock("@/server/lib/cache/redis", () => ({ redis: null, isRedisConfigured: false, isRedisCommandAllowed: () => false }));
vi.mock("@/server/lib/security/outbound-policy", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/lib/security/outbound-policy")>(), safeFetch: vi.fn(),
}));
vi.mock("@/server/lib/metadata/turso-catalog", () => ({ isTursoCatalogEnabled: () => false }));
vi.mock("@/server/lib/metadata/local-catalog-index", () => ({ applyLocalCanonicalMetadata: (value: unknown) => value }));
vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: async () => ({ success: true, headers: {} }),
  applyRateLimitHeaders: (response: Response) => response,
}));
vi.mock("@/server/lib/sources/source-manager", () => ({
  sourceManager: { withScopedSource: (_id: string, execute: (source: MangaSource) => unknown) => execute(source) },
}));

const detail = normalizeKomikuIIMangaDetail({ id: 123, slug: "synthetic", title: "Fixture", coverUrl: "", genres: ["Ecchi"] });
const params = { sourceId: "komiku-ii", mangaId: detail.id, chapterId: "chapter-1" };
const source: MangaSource = {
  id: params.sourceId, name: "Fixture", isEnabled: true, isInstalled: true, isNsfw: false, isDynamic: false,
  capabilities: { ...DEFAULT_CAPABILITIES, detail: true, chapters: true, pages: true },
  getPopular: vi.fn(), getLatest: vi.fn(), search: vi.fn(), getFilters: vi.fn(),
  getDetail: async () => detail,
  getChapters: async () => [{ id: params.chapterId, mangaId: params.mangaId, number: 1, title: "One", date: "" }],
  getPages: async () => ({ chapterId: params.chapterId, pages: [{ index: 0, url: "https://images.example.test/page.jpg" }] }),
};
const origin = "https://yomirra.example.test";
const path = `/api/sources/${params.sourceId}/manga/${params.mangaId}`;
const handlers = { params: Promise.resolve(params) };
const request = (route: string, cookie = "") => new NextRequest(`${origin}${route}`, { headers: { cookie } });
const chaptersPath = `${path}/chapters`;
const pagesPath = `${chaptersPath}/${params.chapterId}/pages`;

it.skipIf(process.env.YOMIRRA_FIREBASE_EMULATOR_TEST !== "1")("enforces detail, chapter list, and pages scope across demo session expiry, deletion, and revocation", async () => {
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST !== "127.0.0.1:9099" || getApps().length !== 0) {
    throw new Error("Refusing to run outside an isolated loopback Firebase Auth test");
  }
  const projectId = "demo-yomirra-release";
  const email = `reader-${randomUUID()}@example.test`;
  const password = randomUUID();
  const adminApp = initializeAdminApp({ projectId });
  const admin = getAdminAuth(adminApp);
  const app = initializeApp({ projectId, apiKey: "emulator-only-key" }, "reader-fixture");
  const auth = getAuth(app);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_KEY", "{}");
  vi.stubEnv("YOMIRRA_PRIVATE_BETA_EMAIL", email);
  let uid: string | undefined;
  try {
    const guest = await getDetail(request(path), handlers);
    expect(guest.status).toBe(403);
    expect(await guest.json()).toMatchObject({ error: { code: "CONTENT_RESTRICTED", stage: "detail" } });
    const guestChapters = await getChapters(request(chaptersPath), handlers);
    expect(guestChapters.status).toBe(403);
    expect(await guestChapters.json()).toMatchObject({ error: { code: "CONTENT_RESTRICTED" } });
    expect((await getPages(request(pagesPath), handlers)).status).toBe(403);

    const preference = "yomirra-show-nonexplicit=true";
    const bareDetail = await getDetail(request(path, preference), handlers);
    expect(bareDetail.status).toBe(200);
    expect(bareDetail.headers.get("Cache-Control")).toBe("private, no-store");
    for (const route of [chaptersPath, pagesPath]) {
      const bare = route === chaptersPath
        ? await getChapters(request(route, preference), handlers)
        : await getPages(request(route, preference), handlers);
      expect(bare.status).toBe(200);
      expect(bare.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect((await getDetail(request(`${path}?showNonExplicit=false`, preference), handlers)).status).toBe(403);
    const ordinary = await getDetail(request(`${path}?showNonExplicit=true`, preference), handlers);
    expect(ordinary.status).toBe(200);
    expect(ordinary.headers.get("Cache-Control")).toBe("private, no-store");
    const ordinaryChapters = await getChapters(request(`${chaptersPath}?showNonExplicit=true`, preference), handlers);
    expect(ordinaryChapters.status).toBe(200);
    expect(ordinaryChapters.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await ordinaryChapters.json()).toMatchObject({ data: [{ id: params.chapterId, mangaId: params.mangaId }] });
    expect((await getPages(request(`${pagesPath}?showNonExplicit=true`, preference), handlers)).status).toBe(200);

    uid = (await admin.createUser({ email, password, emailVerified: true })).uid;
    await admin.setCustomUserClaims(uid, { age_verified: true });
    const { user } = await signInWithEmailAndPassword(auth, email, password);
    const token = await user.getIdToken();
    const sessionResponse = await POST(new NextRequest(`${origin}/api/auth/adult-session`, {
      method: "POST", headers: { origin, Authorization: `Bearer ${token}` },
    }));
    expect(sessionResponse.status).toBe(200);
    const session = sessionResponse.cookies.get(ADULT_SESSION_COOKIE);
    expect(Boolean(session?.value && session.httpOnly)).toBe(true);
    expect(session?.maxAge).toBe(3600);
    const optIn = "yomirra-hide-nsfw=false";
    const cookies = `${optIn}; ${ADULT_SESSION_COOKIE}=${session!.value}`;
    const owner = await getDetail(request(`${path}?hideNsfw=false`, cookies), handlers);
    expect(owner.status).toBe(200);
    expect(owner.headers.get("Cache-Control")).toBe("private, no-store");
    const ownerChapters = await getChapters(request(`${chaptersPath}?hideNsfw=false`, cookies), handlers);
    expect(ownerChapters.status).toBe(200);
    expect(ownerChapters.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await ownerChapters.json()).toMatchObject({ data: [{ id: params.chapterId, mangaId: params.mangaId }] });
    const pages = await getPages(request(`${pagesPath}?hideNsfw=false`, cookies), handlers);
    expect(pages.status).toBe(200);
    expect(pages.headers.get("Cache-Control")).toBe("private, no-store");
    const ticketUrl = new URL((await pages.json()).data.pages[0].url, origin);
    expect(ticketUrl.searchParams.has("ticket")).toBe(true);
    const redeem = (cookie: string) => getImage(new NextRequest(ticketUrl, { headers: { cookie } }));
    vi.mocked(safeFetch).mockResolvedValueOnce(new Response(null, { headers: { "Content-Type": "image/png" } }));
    const image = await redeem(cookies);
    expect(image.status).toBe(200);
    expect(image.headers.get("Cache-Control")).toBe("private, no-store");
    expect(safeFetch).toHaveBeenCalledTimes(1);
    vi.mocked(safeFetch).mockClear();

    const expiryClock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_660_000);
    try {
      expect((await getDetail(request(`${path}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
      expect((await getChapters(request(`${chaptersPath}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
      expect((await getPages(request(`${pagesPath}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
      expect((await redeem(cookies)).status).toBe(403);
    } finally {
      expiryClock.mockRestore();
    }

    const deletion = await DELETE(new NextRequest(`${origin}/api/auth/adult-session`, {
      method: "DELETE", headers: { origin, cookie: cookies },
    }));
    expect(deletion.status).toBe(200);
    expect(deletion.cookies.get(ADULT_SESSION_COOKIE)).toMatchObject({ maxAge: 0, value: "", path: "/" });
    expect((await getChapters(request(`${chaptersPath}?hideNsfw=false`, optIn), handlers)).status).toBe(403);
    expect((await redeem(optIn)).status).toBe(403);

    await setTimeout(1100);
    await admin.revokeRefreshTokens(uid);
    expect((await getDetail(request(`${path}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
    expect((await getChapters(request(`${chaptersPath}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
    expect((await getPages(request(`${pagesPath}?hideNsfw=false`, cookies), handlers)).status).toBe(403);
    expect((await redeem(cookies)).status).toBe(403);
    expect(safeFetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    try {
      if (uid) await admin.deleteUser(uid);
    } finally {
      await Promise.all([deleteApp(app), deleteAdminApp(adminApp)]);
    }
  }
}, 30_000);
