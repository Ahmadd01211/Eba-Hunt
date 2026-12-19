import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";

const baseURL = "http://127.0.0.1:3153";
export default defineConfig({
  testDir: "./account-tests",
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 12_000 },
  use: { baseURL, trace: "off", screenshot: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3153",
    url: baseURL + "/api/release",
    reuseExistingServer: false,
    timeout: 90_000,
    env: {
      NEXT_TELEMETRY_DISABLED: "1", HUNT_DEMO_MODE: "false", HUNT_AUTH_MODE: "accounts",
      AUTH_SECRET: randomBytes(32).toString("hex"), AUTH_TRUST_HOST: "true", AUTH_URL: baseURL,
      HUNT_APP_URL: baseURL, HUNT_TEST_MAIL_URL: "http://127.0.0.1:3154/mail",
      HUNT_DATABASE_URL: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt",
      AUTH_GOOGLE_ID: "", AUTH_GOOGLE_SECRET: "", VERCEL: "", VERCEL_URL: "",
      EBAY_CLIENT_ID: "", EBAY_CLIENT_SECRET: "", HUNT_REDIS_URL: "",
      HUNT_ENABLE_HISTORY: "false", RESEND_API_KEY: "", HUNT_MAIL_FROM: "",
    },
  },
});
