import { defineConfig, devices } from "@playwright/test";

const app = "http://localhost:3137";

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "auth-recovery.emulator.ts",
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [["list", { printSteps: true }]],
  outputDir: "artifacts/auth-recovery/results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: app,
    reducedMotion: "reduce",
    serviceWorkers: "block",
    launchOptions: { args: ["--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] },
  },
  webServer: {
    command: "node tests/e2e/auth-recovery-app.mjs",
    env: { YOMIRRA_AUTH_RECOVERY_E2E: "1" },
    port: 3137,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
