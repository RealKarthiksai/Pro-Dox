import { defineConfig } from "@playwright/test";

const apiPort = process.env.E2E_API_PORT ?? "8787";
const webPort = process.env.E2E_WEB_PORT ?? "3787";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    channel: "chromium",
    trace: "retain-on-failure",
    reducedMotion: "reduce",
  },
  // A production build: Lighthouse performance on `next dev` means nothing.
  webServer: {
    command: `npm run build && npx next start -p ${webPort} -H 127.0.0.1`,
    env: { NEXT_PUBLIC_PRODOX_API: `http://127.0.0.1:${apiPort}` },
    url: `http://127.0.0.1:${webPort}`,
    timeout: 300_000,
    reuseExistingServer: false,
  },
});
