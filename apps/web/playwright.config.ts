import { defineConfig, devices } from "@playwright/test";

const e2ePort = process.env.HUNT_E2E_PORT ?? "3001";
const e2eUrl = `http://127.0.0.1:${e2ePort}`;

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: e2eUrl,
    trace: "retain-on-failure",
  },
  workers: 2,
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run dev:e2e -- --port ${e2ePort}`,
    url: e2eUrl,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { HUNT_DEMO_MODE: "true", NEXT_TELEMETRY_DISABLED: "1" },
  },
});
