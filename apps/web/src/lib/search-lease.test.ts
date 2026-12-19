// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { claimSearch, finishSearch, reserveSearchCall, saveSearchResult } from "./search-lease";
import { runBrowseSearch } from "./search-runner";

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")(
  "rejects a second claim, limits calls, and fences writes from an expired owner",
  async () => {
    const client = new Client({
      connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt",
      connectionTimeoutMillis: 3000,
    });
    await client.connect();
    try {
      await client.query("BEGIN");
      const id = randomUUID();
      await client.query(
        "INSERT INTO jobs (id, idempotency_key, request_hash, request_json, window_end, deadline_at) VALUES ($1, $2, 'test', $3, now(), now() + interval '1 minute')",
        [id, id, JSON.stringify({ max_api_calls: 1, destination_zip: "10001", marketplace: "EBAY_US" })],
      );
      const first = await claimSearch(client, id, 60);
      expect(first).not.toBeNull();
      if (!first) throw new Error("Missing claim");
      expect(await claimSearch(client, id, 60)).toBeNull();
      expect(await reserveSearchCall(client, first)).toBe(true);
      expect(await reserveSearchCall(client, first)).toBe(false);
      await client.query("UPDATE jobs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [id]);
      const second = await claimSearch(client, id, 60);
      expect(second).not.toBeNull();
      if (!second) throw new Error("Missing replacement claim");
      const observation = {
        listing: {
          item_id: "123456789", title: "Test listing", url: "https://www.ebay.com/itm/123456789",
          attributes: { product_key: "epid:1" },
          brand: null, currency: null, estimated_delivery_end: null, estimated_delivery_start: null,
          price: null, shipping: null, seller_score: null, seller_username: null,
        },
        decision: "unverified" as const,
        conditions: [],
      };
      expect(await saveSearchResult(client, first, observation)).toBe(false);
      const offers = () => client.query("SELECT listing_json ->> 'title' AS title FROM marketplace_offers WHERE marketplace = 'EBAY_US' AND item_id = '123456789'");
      expect((await offers()).rows).toEqual([]);
      expect(await saveSearchResult(client, second, observation)).toBe(true);
      expect(await saveSearchResult(client, second, { ...observation, listing: { ...observation.listing, title: "Repeated" } })).toBe(true);
      expect((await offers()).rows).toEqual([{ title: "Test listing" }]);
      const progress = await client.query("SELECT evaluated, unverified FROM jobs WHERE id = $1", [id]);
      expect(progress.rows).toEqual([{ evaluated: 1, unverified: 1 }]);
      expect(await finishSearch(client, first, "completed")).toBe(false);
      expect(await finishSearch(client, second, "completed")).toBe(true);
      expect(await claimSearch(client, id, 60)).toBeNull();
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  },
);

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")(
  "resumes a balanced Browse job from its persisted leaf cursor",
  async () => {
    const client = new Client({
      connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt",
      connectionTimeoutMillis: 3000,
    });
    await client.connect();
    try {
      await client.query("BEGIN");
      const id = randomUUID();
      await client.query(
        "INSERT INTO jobs (id, idempotency_key, request_hash, request_json, window_end, deadline_at, runner) VALUES ($1, $2, 'test', $3, now(), now() + interval '1 minute', 'nextjs')",
        [id, id, JSON.stringify({
          marketplace: "EBAY_US", category_id: "200", destination_zip: "10001",
          candidate_depth: 20, max_api_calls: 10, currency: "USD", balance_categories: true, sales_windows: [{ days: 30 }],
        })],
      );
      await client.query("UPDATE jobs SET browse_cursor = $2::jsonb WHERE id = $1", [
        id, JSON.stringify({ categories: [{ category: "201", offset: 2 }, { category: "202", offset: 1 }], reason: null }),
      ]);
      const quota = vi.fn(async () => {});
      const visited: string[] = [];
      await runBrowseSearch(client, id, {
        async leafCategories() { throw new Error("Already checkpointed"); },
        async searchCategory(_market, _search, reserve) {
          await reserve();
          visited.push(_search.categoryId + ":" + _search.offset);
          return { next: _search.offset === 2, itemSummaries: [{
            itemId: "v1|123456789|0", title: "Test listing",
            itemWebUrl: "https://www.ebay.com/itm/123456789", price: { value: "12", currency: "USD" },
          }] };
        },
      }, quota);
      const job = await client.query("SELECT state, matched, budget_used FROM jobs WHERE id = $1", [id]);
      expect(job.rows).toEqual([{ state: "completed", matched: 1, budget_used: 3 }]);
      const results = await client.query("SELECT item_id FROM job_results WHERE job_id = $1", [id]);
      expect(results.rows).toEqual([{ item_id: "123456789" }]);
      expect(visited).toEqual(["201:2", "202:1", "201:3"]);
      expect(quota).toHaveBeenCalledTimes(3);
    } finally {
      await client.query("ROLLBACK");
      await client.end();
    }
  },
);
