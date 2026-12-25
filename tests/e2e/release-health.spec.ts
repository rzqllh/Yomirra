import { expect, test } from "./fixtures";

test("browser and PWA receive valid documents and health JSON", async ({ page, baseURL }) => {
  test.skip(process.env.E2E_PRODUCTION_BUILD !== "1", "Requires a production service worker build");
  const document = await page.goto("/settings");
  expect(document?.headers()["x-vercel-mitigated"]).toBeUndefined();
  expect(document?.status()).toBe(200);
  await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Pengaturan", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Lewati", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toBe(new URL("/sw.js", baseURL).href);

  for (const path of ["/manifest.webmanifest", "/api/health/live", "/api/health"]) {
    const result = await page.evaluate(async (url) => {
      const response = await fetch(url, { cache: "no-store", redirect: "error" });
      return {
        status: response.status,
        mitigation: response.headers.get("x-vercel-mitigated"),
        body: await response.json().catch(() => null),
      };
    }, path);
    expect(result, path).toMatchObject({ status: 200, mitigation: null });
    if (path === "/manifest.webmanifest") {
      expect(result.body).toMatchObject({ start_url: "/", scope: "/" });
    } else {
      expect(result.body?.status, path).toBe("ok");
      if (path === "/api/health") expect(["ok", "slow"]).toContain(result.body.redis);
    }
  }
});
