// @vitest-environment node
import { expect, it, vi, afterEach } from "vitest";
import { GET } from "./route";

const request = () => GET(new Request("http://localhost/api/categories?marketplace=EBAY_US"));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("reports a malformed Redis connection without exposing credentials or contacting eBay", async () => {
  vi.stubEnv("HUNT_AUTH_MODE", "local");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("HUNT_DEMO_MODE", "false");
  vi.stubEnv("EBAY_CLIENT_ID", "fixture");
  vi.stubEnv("EBAY_CLIENT_SECRET", "fixture");
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
  vi.stubEnv("HUNT_REDIS_URL", "https://example.invalid/private");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const response = await request();
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ detail: "category_redis_url_invalid" });
  expect(fetch).not.toHaveBeenCalled();
});
