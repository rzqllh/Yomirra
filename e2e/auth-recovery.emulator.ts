import { randomUUID } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";

const app = "http://localhost:3137";
const auth = "http://127.0.0.1:9099";
const firestore = "http://127.0.0.1:8080";
const documents = `${firestore}/v1/projects/demo-yomirra-release/databases/(default)/documents`;
const ownerKey = "yomirra-local-data-owner-uid";
const guest = "guest-only";
const guestCollection = "Koleksi tamu setelah keluar";
const readingCollections = ["libraryV2", "library", "history", "preferences"];

const test = base.extend<{ browserErrors: void }>({
  browserErrors: [async ({ context, page }, use, testInfo) => {
    const errors: { tab: string; kind: string; message: string }[] = [];
    function record(tab: string, kind: string, message: string) {
      const sanitized = message.split(/\r?\n/, 1)[0]
        .replace(/\b(?:https?|wss?):\/\/[^\s"'<>]+/gi, "[url]")
        .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, "[email]")
        .replace(/\b[A-Za-z0-9_-]{24,}(?:\.[A-Za-z0-9_-]+)*/g, "[id-or-token]")
        .slice(0, 300);
      errors.push({ tab, kind, message: sanitized });
    }
    function watch(target: Page, tab: string) {
      target.on("console", (message) => {
        if (message.type() === "error") record(tab, "console.error", message.text());
      });
      target.on("pageerror", (error) => record(tab, "pageerror", `${error.name}: ${error.message}`));
    }
    watch(page, "primary");
    context.on("page", (opened) => watch(opened, "secondary"));
    await use();
    await testInfo.attach("sanitized-browser-errors", { body: JSON.stringify(errors, null, 2), contentType: "application/json" });
  }, { auto: true }],
});

function libraryItem(id: string) {
  const now = new Date().toISOString();
  return { id, sourceId: "mangadex", mangaId: id, title: id, addedAt: now, updatedAt: now,
    isBookmarked: true, isNsfw: false };
}

function comicFields(id: string) {
  return Object.fromEntries(Object.entries(libraryItem(id)).map(([key, value]) =>
    [key, typeof value === "boolean" ? { booleanValue: value } : { stringValue: value }]));
}

async function createAccount(request: APIRequestContext, label: string, seedLibrary = true) {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = `demo-${randomUUID()}`;
  const response = await request.post(`${auth}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, {
    maxRedirects: 0, data: { email, password, returnSecureToken: true },
  });
  expect(response.status(), "Auth emulator creates a unique fixture account").toBe(200);
  const { localId: uid, idToken } = await response.json() as { localId: string; idToken: string };
  const path = `${documents}/users/${encodeURIComponent(uid)}`;
  const headers = { Authorization: `Bearer ${idToken}` };
  const id = `${label}-cloud-only`;
  if (seedLibrary) {
    const seeded = await request.patch(`${path}/libraryV2/${id}`, { maxRedirects: 0, headers, data: { fields: comicFields(id) } });
    expect(seeded.status(), "Owner credentials can write their Firestore fixture").toBe(200);
  }
  return { email, password, uid, id, path, headers };
}

async function readCloud(request: APIRequestContext, account: Awaited<ReturnType<typeof createAccount>>) {
  const snapshots = await Promise.all(readingCollections.map(async (collection) => {
    const response = await request.get(`${account.path}/${collection}`, { maxRedirects: 0, headers: account.headers });
    expect(response.status(), `Read ${collection} with real owner credentials`).toBe(200);
    const snapshot = await response.json() as { documents?: unknown[]; nextPageToken?: string };
    expect(snapshot.nextPageToken, `Capture every ${collection} document`).toBeUndefined();
    return [collection, snapshot.documents ?? []] as const;
  }));
  return Object.fromEntries(snapshots);
}

async function signIn(page: Page, account: Awaited<ReturnType<typeof createAccount>>) {
  await page.waitForFunction(() => "__recoverySignIn" in window);
  const response = page.waitForResponse((candidate) => candidate.url().startsWith(`${auth}/`) &&
    candidate.url().includes("accounts:signInWithPassword"));
  await page.evaluate(({ email, password }) => {
    const signIn = (window as unknown as { __recoverySignIn(email: string, password: string): Promise<void> }).__recoverySignIn;
    return signIn(email, password);
  }, { email: account.email, password: account.password });
  expect((await response).status(), "Browser sign-in receives real Auth emulator response").toBe(200);
}

async function expectScope(page: Page, owner: string | null, ids: string[], historyCount = 0) {
  await expect.poll(() => page.evaluate(({ ownerKey }) => ({
    owner: localStorage.getItem(ownerKey),
    ids: Object.keys(JSON.parse(localStorage.getItem("yomirra-library") ?? "{}").state?.items ?? {}).sort(),
  }), { ownerKey })).toEqual({ owner, ids: [...ids].sort() });
  await expect(page.getByText(`(${ids.length} komik, ${historyCount} riwayat)`, { exact: false })).toBeVisible();
}

async function applyMerge(page: Page, cloudLibraryCount: number, replace = false) {
  const dialog = page.getByRole("dialog", { name: "Penyelarasan Data Tamu & Akun" });
  await expect(dialog).toBeVisible({ timeout: 25_000 });
  await expect(dialog.getByText(`${cloudLibraryCount} komik di cloud`, { exact: true })).toBeVisible();
  if (replace) {
    await dialog.getByRole("button", { name: /Gunakan Data Cloud/ }).click();
    await dialog.getByRole("checkbox", { name: /Saya mengerti/ }).check();
  }
  await dialog.getByRole("button", { name: "Terapkan & Lanjutkan" }).click();
  await expect(dialog).toHaveCount(0, { timeout: 25_000 });
}

async function collectionNames(page: Page) {
  return page.evaluate(() => (JSON.parse(localStorage.getItem("yomirra-collections") ?? "{}").state?.collections ?? [])
    .map((collection: { name: string }) => collection.name));
}

async function createCollection(page: Page, name: string) {
  await page.goto("/bookmark?tab=collection", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Buat Koleksi" }).click();
  const dialog = page.getByRole("dialog", { name: "Koleksi Baru" });
  await dialog.getByRole("textbox", { name: "Nama Koleksi" }).fill(name);
  await dialog.getByRole("button", { name: "Buat", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("guest, account switching and reconnect preserve isolated reading scopes", async ({ baseURL, context, page, request }) => {
  expect(baseURL).toBe(app);
  const accountA = await createAccount(request, "account-a");
  const accountB = await createAccount(request, "account-b");
  const emptyAccount = await createAccount(request, "empty-account", false);
  const replaceAccount = await createAccount(request, "replace-account");
  const legacyId = "replace-legacy-only";
  const replaceCollection = "Koleksi dari cloud";
  const string = (value: string) => ({ stringValue: value });
  const fixtures = {
    [`library/${legacyId}`]: comicFields(legacyId),
    [`history/mangadex::${replaceAccount.id}::chapter`]: {
      sourceId: string("mangadex"), mangaId: string(replaceAccount.id), chapterId: string("chapter"),
      mangaTitle: string(replaceAccount.id), readAt: { integerValue: "1000" },
    },
    "preferences/sources": {
      disabledSources: { arrayValue: { values: [string("mangadex")] } },
      policyVersion: { integerValue: "1" },
    },
    "preferences/collections": {
      collections: { arrayValue: { values: [{ mapValue: { fields: {
        id: string("cloud-collection"), name: string(replaceCollection), sortOrder: { integerValue: "0" },
      } } }] } },
      membershipsByManga: { mapValue: { fields: {
        [replaceAccount.id]: { arrayValue: { values: [string("cloud-collection")] } },
      } } },
      readingStatusByManga: { mapValue: { fields: { [replaceAccount.id]: string("reading") } } },
    },
    "preferences/canonicalSources": {
      values: { mapValue: { fields: { [replaceAccount.id]: string("mangadex") } } },
    },
  };
  await Promise.all(Object.entries(fixtures).map(async ([path, fields]) => {
    const response = await request.patch(`${replaceAccount.path}/${path}`, {
      maxRedirects: 0, headers: replaceAccount.headers, data: { fields },
    });
    expect(response.status(), `Seed the demo replacement fixture at ${path}`).toBe(200);
  }));
  const accounts = [accountA, accountB, emptyAccount, replaceAccount];
  const cloudBefore = await Promise.all(accounts.map((account) => readCloud(request, account)));
  expect(cloudBefore[2]).toEqual({ libraryV2: [], library: [], history: [], preferences: [] });
  let firestoreOffline = false;
  let deniedFirestoreRequests = 0;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === firestore && firestoreOffline) {
      deniedFirestoreRequests++;
      return route.abort("internetdisconnected");
    }
    if (url.origin === auth || url.origin === firestore) return route.continue();
    if (url.origin === app && (["/account", "/bookmark", "/sources", "/api/sources"].includes(url.pathname) ||
        url.pathname.startsWith("/_next/"))) return route.continue();
    return route.abort();
  });
  await page.addInitScript(({ app, guest, item }) => {
    if (location.origin !== app || localStorage.getItem("auth-recovery-fixture")) return;
    localStorage.setItem("auth-recovery-fixture", "initialized");
    localStorage.setItem("yomirra-onboarding", JSON.stringify({ state: { hasCompletedOnboarding: true }, version: 0 }));
    localStorage.setItem("yomirra-library", JSON.stringify({ state: { items: { [guest]: item } }, version: 1 }));
  }, { app, guest, item: libraryItem(guest) });

  await test.step("guest merges with A, without uploading guest data", async () => {
    await page.goto("/account", { waitUntil: "domcontentloaded", timeout: 100_000 });
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible({ timeout: 40_000 });
    await expectScope(page, null, [guest]);
    await signIn(page, accountA);
    await applyMerge(page, 1);
    await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
    await expectScope(page, accountA.uid, [guest, accountA.id]);
  });

  await test.step("other tab drops A on logout and recovers A on same-account return", async () => {
    const tab = await context.newPage();
    await tab.goto("/account", { waitUntil: "domcontentloaded" });
    await expect(tab.getByText(accountA.email, { exact: true })).toBeVisible();
    await expectScope(tab, accountA.uid, [guest, accountA.id]);
    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expectScope(page, null, [guest]);
    await expect(tab.getByRole("heading", { name: "Akun berubah di tab lain" })).toBeVisible();
    await expect(tab.getByRole("button", { name: "Masuk dengan Google" })).toHaveCount(0);
    await expect(tab.getByText(accountA.email, { exact: true })).toHaveCount(0);
    await expect(tab.getByText("(2 komik, 0 riwayat)", { exact: false })).toHaveCount(0);
    await tab.reload({ waitUntil: "domcontentloaded" });
    await expectScope(tab, null, [guest]);

    await createCollection(page, guestCollection);
    await expect.poll(() => collectionNames(page)).toEqual([guestCollection]);
    await page.goto("/account", { waitUntil: "domcontentloaded" });

    await signIn(page, accountA);
    await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
    await expectScope(page, accountA.uid, [guest, accountA.id]);
    await expect.poll(() => collectionNames(page)).toEqual([]);
    await tab.reload({ waitUntil: "domcontentloaded" });
    await expect(tab.getByText(accountA.email, { exact: true })).toBeVisible();
    await expect(tab.getByRole("dialog")).toHaveCount(0);
    await expectScope(tab, accountA.uid, [guest, accountA.id]);
    await tab.close();
    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expectScope(page, null, [guest]);
    await expect.poll(() => collectionNames(page)).toEqual([guestCollection]);
  });

  await test.step("B fails closed while Firestore is disconnected, then retries", async () => {
    firestoreOffline = true;
    await signIn(page, accountB);
    const unavailable = page.getByRole("dialog", { name: "Gagal Membaca Data Cloud" });
    await expect(unavailable).toBeVisible({ timeout: 35_000 });
    expect(deniedFirestoreRequests).toBeGreaterThan(0);
    await expectScope(page, null, [guest]);
    firestoreOffline = false;
    await unavailable.getByRole("button", { name: "Coba Lagi" }).click();
    await applyMerge(page, 1);
    await expect(page.getByText(accountB.email, { exact: true })).toBeVisible();
    await expectScope(page, accountB.uid, [guest, accountB.id]);
  });

  await test.step("same-account sign-in restores A without importing B", async () => {
    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expectScope(page, null, [guest]);
    await signIn(page, accountA);
    await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectScope(page, accountA.uid, [guest, accountA.id]);
  });

  await test.step("direct A to B and back restore each account without a guest merge", async () => {
    await signIn(page, accountB);
    await expect(page.getByText(accountB.email, { exact: true })).toBeVisible();
    await expect(page.getByText(accountA.email, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectScope(page, accountB.uid, [guest, accountB.id]);

    await signIn(page, accountA);
    await expect(page.getByText(accountA.email, { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expectScope(page, accountA.uid, [guest, accountA.id]);
  });

  await test.step("guest signs into empty cloud and keeps data local", async () => {
    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expectScope(page, null, [guest]);

    await signIn(page, emptyAccount);
    await applyMerge(page, 0);
    await expect(page.getByText(emptyAccount.email, { exact: true })).toBeVisible();
    await expectScope(page, emptyAccount.uid, [guest]);

    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expectScope(page, null, [guest]);
  });

  await test.step("Cloud Replace restores all seeded account domains and preserves the guest scope", async () => {
    await signIn(page, replaceAccount);
    await applyMerge(page, 2, true);
    await expect(page.getByText(replaceAccount.email, { exact: true })).toBeVisible();
    await expectScope(page, replaceAccount.uid, [replaceAccount.id, legacyId], 1);
    await expect.poll(() => collectionNames(page)).toEqual([replaceCollection]);
    await expect.poll(() => page.evaluate(({ comic }) => ({
      disabled: JSON.parse(localStorage.getItem("yomirra-source-preferences") ?? "{}").state?.disabledSources,
      canonicalSource: JSON.parse(localStorage.getItem("yomirra-settings") ?? "{}").state?.perTitleSourcePreferences?.[comic],
      membership: JSON.parse(localStorage.getItem("yomirra-collections") ?? "{}").state?.membershipsByManga?.[comic],
      status: JSON.parse(localStorage.getItem("yomirra-collections") ?? "{}").state?.readingStatusByManga?.[comic],
      guestBackup: Boolean(JSON.parse(localStorage.getItem(localStorage.getItem("yomirra_last_guest_backup_key") ?? "") ?? "{}").library?.["guest-only"]),
    }), { comic: replaceAccount.id })).toEqual({
      disabled: ["mangadex"], canonicalSource: "mangadex",
      membership: ["cloud-collection"], status: "reading", guestBackup: true,
    });
    await page.getByRole("button", { name: "Keluar", exact: true }).click();
    await expectScope(page, null, [guest]);
    await expect.poll(() => collectionNames(page)).toEqual([guestCollection]);
  });

  await test.step("an older tab cannot discard or transfer A's pending collection and source preference", async () => {
    await signIn(page, accountA);
    await expectScope(page, accountA.uid, [guest, accountA.id]);
    const staleTab = await context.newPage();
    await staleTab.goto("/account", { waitUntil: "domcontentloaded" });
    await expect(staleTab.getByText(accountA.email, { exact: true })).toBeVisible();
    await expectScope(staleTab, accountA.uid, [guest, accountA.id]);

    const pendingCollection = "Koleksi A belum terkirim";
    const blockedBefore = deniedFirestoreRequests;
    firestoreOffline = true;
    await createCollection(page, pendingCollection);
    await expect.poll(() => collectionNames(page)).toEqual([pendingCollection]);
    await page.goto("/sources", { waitUntil: "domcontentloaded" });
    const sourceToggle = page.getByRole("checkbox", { name: "Tampilkan Shinigami di Jelajah" });
    await expect(sourceToggle).toBeChecked();
    await sourceToggle.uncheck();
    const readingPreferences = () => page.evaluate(() => ({
      sources: JSON.parse(localStorage.getItem("yomirra-source-preferences") ?? "{}").state,
      collections: JSON.parse(localStorage.getItem("yomirra-collections") ?? "{}").state,
    }));
    await expect.poll(readingPreferences).toMatchObject({
      sources: { disabledSources: expect.arrayContaining(["shinigami"]), sourcePreferencesDirty: true },
      collections: { collectionsDirty: true },
    });
    await expect.poll(() => deniedFirestoreRequests).toBeGreaterThan(blockedBefore);

    await staleTab.getByRole("button", { name: "Keluar", exact: true }).click();
    await expect(staleTab.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await page.goto("/account", { waitUntil: "domcontentloaded" });
    await expectScope(page, null, [guest]);
    await expect.poll(() => collectionNames(page)).toEqual([guestCollection]);

    await signIn(page, accountB);
    await expectScope(page, accountB.uid, [guest, accountB.id]);
    await expect.poll(() => collectionNames(page)).toEqual([]);
    expect((await readingPreferences()).sources.disabledSources).not.toContain("shinigami");

    await signIn(page, accountA);
    await expectScope(page, accountA.uid, [guest, accountA.id]);
    await expect.poll(() => collectionNames(page)).toEqual([pendingCollection]);
    await expect.poll(readingPreferences).toMatchObject({
      sources: { disabledSources: expect.arrayContaining(["shinigami"]), sourcePreferencesDirty: true },
      collections: { collectionsDirty: true },
    });
    await staleTab.close();
  });

  await test.step("all four cloud reading scopes are unchanged", async () => {
    const cloudAfter = await Promise.all(accounts.map((account) => readCloud(request, account)));
    expect(cloudAfter).toEqual(cloudBefore);
  });
});

test("independent devices reconcile a newer panel and recover after SDK session loss", async ({ baseURL, browser, page, request }) => {
  expect(baseURL).toBe(app);
  const account = await createAccount(request, "device");
  const device = await browser.newContext({ baseURL: app, serviceWorkers: "block" });
  const other = await device.newPage();
  const cursor = (tab: Page) => tab.evaluate(() => Object.values(
    JSON.parse(localStorage.getItem("yomirra-history") ?? "{}").state?.items ?? {}));
  const read = (tab: Page, index: number) => tab.evaluate(({ id, index }) =>
    (window as unknown as { __recoveryRead(id: string, index: number): Promise<void> }).__recoveryRead(id, index),
    { id: account.id, index });
  const expected = (pageIndex: number) => [expect.objectContaining({
    sourceId: "mangadex", mangaId: account.id, chapterId: "chapter", pageIndex,
  })];
  const sync = async (tab: Page) => {
    await tab.getByRole("button", { name: "Sinkronkan sekarang" }).click();
    await expect(tab.getByText("Sinkronisasi selesai", { exact: true }).first()).toBeVisible();
  };
  try {
    for (const tab of [page, other]) {
      await tab.context().route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === firestore || url.origin === auth) return route.continue();
        if (url.origin === app && (url.pathname === "/account" || url.pathname.startsWith("/_next/"))) return route.continue();
        return route.abort();
      });
      await tab.addInitScript(() => localStorage.setItem("yomirra-onboarding",
        JSON.stringify({ state: { hasCompletedOnboarding: true }, version: 0 })));
      await tab.goto("/account", { waitUntil: "domcontentloaded", timeout: 100_000 });
      await expect(tab.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible({ timeout: 40_000 });
      await signIn(tab, account);
      await expect(tab.getByText(account.email, { exact: true })).toBeVisible();
      await expectScope(tab, account.uid, [account.id]);
    }
    await read(page, 2);
    await sync(page);
    await page.context().setOffline(true);
    await expect(page.getByRole("heading", { name: "Kamu sedang offline" })).toBeVisible();
    await read(other, 7);
    await sync(other);
    await expect.poll(async () => (await readCloud(request, account)).history).toMatchObject([
      { fields: { pageIndex: { integerValue: "7" } } },
    ]);
    expect(await cursor(page)).toEqual(expected(2));
    await page.context().setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    // The offline fallback unmounted Account; reconnect must recover automatically.
    await expect(page.getByRole("button", { name: "Sinkronkan sekarang" })).toBeEnabled();
    await expect.poll(() => cursor(page), { timeout: 30_000 }).toEqual(expected(7));
    for (const tab of [page, other]) {
      await expect.poll(() => cursor(tab)).toEqual(expected(7));
      await expectScope(tab, account.uid, [account.id], 1);
    }
    await page.evaluate(() => (window as unknown as { __recoverySessionLost(): Promise<void> }).__recoverySessionLost());
    await expect(page.getByRole("button", { name: "Masuk dengan Google" })).toBeVisible();
    await expect(page.getByText(account.email, { exact: true })).toHaveCount(0);
    await expectScope(page, null, []);
    expect(await cursor(page)).toEqual([]);
    await expectScope(other, account.uid, [account.id], 1);
    await signIn(page, account);
    await expectScope(page, account.uid, [account.id], 1);
    expect(await cursor(page)).toEqual(expected(7));
    const snapshot = await readCloud(request, account);
    expect(snapshot.history).toHaveLength(1);
    expect(snapshot.libraryV2).toHaveLength(1);
  } finally {
    await device.close();
  }
});
