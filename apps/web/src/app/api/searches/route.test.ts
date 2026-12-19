// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { database, readOwnedSearch } from "@/lib/search-repository";
import { POST } from "./route";
import { POST as lookup } from "./[id]/offers/[epid]/route";
import { GET as recover } from "../internal/search-dispatch/route";

const { callbacks, quota } = vi.hoisted(() => ({
  callbacks: [] as (() => Promise<void>)[],
  quota: vi.fn(async (_owner: string | null) => {}),
}));
vi.mock("next/server", async (load) => ({
  ...await load<typeof import("next/server")>(), after: (callback: () => Promise<void>) => callbacks.push(callback),
}));
vi.mock("@/lib/account", () => ({ AccountError: class extends Error {}, currentAccount: async () => "search-test-owner" }));
vi.mock("@/lib/ebay-categories", () => ({
  reserveEbayQuota: quota,
  getEbayClient: () => ({
    async leafCategories() { return { leaves: ["200"], truncated: false }; },
    async searchCategory(_market: unknown, _search: unknown, reserve: () => Promise<void>) {
      await reserve();
      return { total: 0 };
    },
  }),
}));

afterEach(() => vi.unstubAllEnvs());

it.each(["https://other.hunt.test", "http://hunt.test", "null"])("rejects a foreign origin %s for search and offer writes", async (origin) => {
  vi.stubEnv("HUNT_DEMO_MODE", "false");
  const request = () => new Request("https://hunt.test/api/searches", {
    method: "POST", headers: { Origin: origin, "Idempotency-Key": randomUUID() }, body: "{}",
  });
  expect((await POST(request())).status).toBe(403);
  expect((await lookup(request(), { params: Promise.resolve({ id: randomUUID(), epid: "123" }) })).status).toBe(403);
});

it("allows a same-origin submission through an HTTPS reverse proxy", async () => {
  vi.stubEnv("HUNT_DEMO_MODE", "false");
  const response = await POST(new Request("http://localhost:3000/api/searches", {
    method: "POST", headers: {
      Origin: "https://hunt.test", Host: "hunt.test", "X-Forwarded-Proto": "https", "Idempotency-Key": randomUUID(),
    }, body: "{}",
  }));
  expect(response.status).toBe(422);
});

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("starts the persisted, account-scoped job after returning 202 without polling", async () => {
  vi.stubEnv("HUNT_DATABASE_URL", "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt");
  vi.stubEnv("HUNT_DEMO_MODE", "false");
  const key = randomUUID();
  const submit = () => POST(new Request("https://hunt.test/api/searches", {
    method: "POST", headers: { "Idempotency-Key": key, Origin: "https://hunt.test" },
    body: JSON.stringify({
      marketplace: "EBAY_US", category_id: "200", destination_zip: "10001", currency: "USD",
      candidate_depth: 10, max_api_calls: 10, sales_windows: [{ days: 30 }],
    }),
  }));
  const response = await submit();
  expect(response.status).toBe(202);
  const { id } = await response.json();
  try {
    expect(await readOwnedSearch(id, "other")).toBeNull();
    expect(await readOwnedSearch(id, "search-test-owner")).toMatchObject({ state: "queued" });
    expect(callbacks).toHaveLength(1);
    await callbacks.shift()!();
    expect(await readOwnedSearch(id, "search-test-owner")).toMatchObject({ state: "completed" });
    expect(quota.mock.calls).toEqual([["search-test-owner"]]);
    expect(await (await submit()).json()).toMatchObject({ id, state: "completed" });
    expect(callbacks).toHaveLength(0);

    // Simulate an interruption after the page checkpoint but before the final status write.
    await database().query(`
      UPDATE jobs SET state = 'running', lease_owner = 'lost', lease_expires_at = now() - interval '1 minute',
        created_at = now() - interval '100 years' WHERE id = $1
    `, [id]);
    const secret = randomUUID();
    vi.stubEnv("CRON_SECRET", secret);
    vi.stubEnv("HUNT_SEARCH_RETENTION_DAYS", "0");
    vi.stubEnv("HUNT_OFFER_RETENTION_DAYS", "0");
    const url = "https://hunt.test/api/internal/search-dispatch";
    expect((await recover(new Request(url))).status).toBe(401);
    const recovery = await recover(new Request(url, { headers: { Authorization: "Bearer " + secret } }));
    expect(await recovery.json()).toEqual({ processed: true });
    expect(await readOwnedSearch(id, "search-test-owner")).toMatchObject({ state: "completed", budget_used: 1 });
  } finally {
    await database().query("DELETE FROM jobs WHERE id = $1 AND account_id = 'search-test-owner'", [id]);
    await database().end();
  }
});
