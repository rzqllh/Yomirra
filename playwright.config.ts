import { defineConfig, devices } from "@playwright/test";

const audit = process.env.V1_AUDIT === "1";
if (audit && (process.env.YOMIRRA_E2E_MOCK_GEMINI !== "1" || process.env.E2E_ISOLATED_REDIS !== "1" ||
  process.env.E2E_PRODUCTION_BUILD === "1" || process.env.GEMINI_API_KEY || process.env.YOMIRRA_TURSO_WRITE_TOKEN ||
  !["localhost", "127.0.0.1"].includes(new URL(process.env.REDIS_URL ?? "redis://missing").hostname) ||
  !["localhost", "127.0.0.1"].includes(new URL(process.env.BASE_URL ?? "http://localhost:3000").hostname))) {
  throw new Error("V1 audit requires local development, isolated Redis and mock Gemini without live credentials");
}

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30000,
  expect: audit ? { timeout: 15_000 } : {},
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [["list"], ["json", { outputFile: "artifacts/ios27-safari/test-results.json" }]],
  use: {
    baseURL: process.env.BASE_URL || "http://localhost:3000",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: audit ? [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
    { name: "mobile-320", use: { ...devices["iPhone 15 Pro"], viewport: { width: 320, height: 720 } } },
  ] : [
    {
      name: "webkit-mobile-safari",
      use: {
        ...devices["iPhone 15 Pro"],
        defaultBrowserType: "webkit",
      },
    },
    {
      name: "chromium-mobile",
      use: {
        ...devices["Pixel 7"],
        defaultBrowserType: "chromium",
      },
    },
  ],
  webServer: {
    command: process.env.E2E_PRODUCTION_BUILD === "1" ? "node ./node_modules/next/dist/bin/next start" : "node ./node_modules/next/dist/bin/next dev --webpack -p 3000",
    url: "http://localhost:3000/api/health/live",
    reuseExistingServer: !audit,
    timeout: 120000,
  },
});
