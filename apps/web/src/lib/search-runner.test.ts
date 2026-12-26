// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEbayClient, EbayError } from "./ebay-client";
import { runBrowseSearch } from "./search-runner";

const input = {
  marketplace: "EBAY_US", category_id: "200", destination_zip: "10001",
  candidate_depth: 10, max_api_calls: 10, currency: "USD", sales_windows: [{ days: 30 }],
};
const item = {
  itemId: "v1|123456781|0", title: "Camera", price: { value: "20", currency: "USD" },
  itemWebUrl: "https://www.ebay.com/itm/123456781",
};

describe.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("leased search processing", () => {
  let db: Client;
  let id: string;
  const quota = vi.fn(async (_account: string | null) => {});
  const leafCategories = async () => ({ leaves: ["200"], truncated: false });
  const empty = { leafCategories, async searchCategory() { return { total: 0 }; } };

  beforeEach(async () => {
    db = new Client({ connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt", connectionTimeoutMillis: 3000 });
    await db.connect();
    await db.query("BEGIN");
    id = randomUUID();
  });
  afterEach(async () => {
    await db.query("ROLLBACK");
    await db.end();
  });
  async function seed(request: unknown = input, cursor: unknown = null, seconds = 60) {
    await db.query(`
      INSERT INTO jobs (id, idempotency_key, account_id, request_hash, request_json, window_end, deadline_at, runner, browse_cursor)
      VALUES ($1, $2, 'owner', 'test', $3, now(), now() + ($4 * interval '1 second'), 'nextjs', $5)
    `, [id, id, request, seconds, cursor]);
  }
  async function job() {
    return (await db.query("SELECT state, lease_owner, matched, unverified, budget_used, truncated, reason_codes FROM jobs WHERE id = $1", [id])).rows[0];
  }

  async function warmCatalog() {
    await seed();
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [item] }; },
    }, quota);
    await db.query("UPDATE jobs SET account_id = 'other' WHERE id = $1", [id]);
    id = randomUUID();
  }

  it("rechecks another account's fresh listing without contacting eBay or renewing its age", async () => {
    await warmCatalog();
    await db.query("UPDATE marketplace_offers SET observed_at = now() - interval '30 minutes' WHERE item_id = '123456781'");
    await seed({ ...input, candidate_depth: 1, max_price: "25" });
    const source = vi.fn(() => empty);
    await runBrowseSearch(db, id, source, quota);
    expect(await job()).toMatchObject({ matched: 1, budget_used: 0 });
    expect(source).not.toHaveBeenCalled();
    const saved = await db.query(`SELECT result_json, r.updated_at = o.observed_at AS original
      FROM job_results r JOIN marketplace_offers o USING (item_id) WHERE job_id = $1`, [id]);
    expect(saved.rows[0].original).toBe(true);
    expect(saved.rows[0].result_json.conditions).toContainEqual(expect.objectContaining({name: "maximum_price", state: "pass"}));
  });

  it.each([{ max_price: "15" }, { destination_zip: "90210" }, { category_id: "201" },
    { item_condition: "new" }, { include_brands: ["Sony"] }])("excludes unsuitable cached listings %o", async filters => {
    await warmCatalog();
    await seed({ ...input, ...filters });
    await runBrowseSearch(db, id, empty, quota);
    expect(await job()).toMatchObject({ state: "completed", matched: 0, unverified: 0 });
  });

  it("keeps a partial cache hit while fetching missing items and deduplicating live results", async () => {
    await warmCatalog();
    await seed();
    await runBrowseSearch(db, id, { leafCategories, async searchCategory() {
      expect((await job()).matched).toBe(1);
      return { itemSummaries: [item, { ...item, itemId: "v1|123456782|0", itemWebUrl: "https://www.ebay.com/itm/123456782" }] };
    } }, quota);
    expect(await job()).toMatchObject({ state: "completed", matched: 2 });
  });

  it("refreshes expired listings from the provider", async () => {
    await warmCatalog();
    await db.query("UPDATE marketplace_offers SET observed_at = now() - interval '2 hours' WHERE item_id = '123456781'");
    await seed({ ...input, candidate_depth: 1 });
    await runBrowseSearch(db, id, { leafCategories, async searchCategory() {
      return { itemSummaries: [{ ...item, title: "Updated" }] };
    } }, quota);
    expect((await db.query("SELECT listing_json ->> 'title' AS title FROM marketplace_offers WHERE item_id = '123456781'")).rows[0].title).toBe("Updated");
  });

  it("keeps a recovered catalog key when a newer summary omits it", async () => {
    await warmCatalog();
    await db.query("UPDATE marketplace_offers SET product_key='epid:333', observed_at=now()-interval '2 hours' WHERE item_id='123456781'");
    await seed();
    await runBrowseSearch(db, id, { leafCategories, async searchCategory() {
      return { itemSummaries: [{ ...item, title: "Refreshed" }] };
    } }, quota);
    expect((await db.query("SELECT product_key, listing_json FROM marketplace_offers WHERE item_id='123456781'")).rows[0])
      .toMatchObject({product_key:"epid:333", listing_json:{title:"Refreshed",attributes:{product_key:"epid:333"}}});
  });

  it("replaces a saved match when fresh evidence fails the current price filter", async () => {
    await warmCatalog();
    await seed({ ...input, max_price: "25" });
    await runBrowseSearch(db, id, { leafCategories, async searchCategory() {
      return { itemSummaries: [{ ...item, price: { value: "30", currency: "USD" } }] };
    } }, quota);
    expect(await job()).toMatchObject({ matched: 0 });
    expect((await db.query("SELECT rejected, evaluated FROM jobs WHERE id = $1", [id])).rows[0])
      .toMatchObject({ rejected: 1, evaluated: 1 });
  });

  it.each([
    [{ bad: true }, null],
    [input, { categories: [{ category: "200", offset: -1 }], reason: null }],
    [input, { categories: [], reason: "unsanitized" }],
  ])("terminates malformed stored input or cursor without retrying", async (request, cursor) => {
    await seed(request, cursor);
    expect(await runBrowseSearch(db, id, empty, quota)).toBe(true);
    expect(await job()).toMatchObject({ state: "failed", lease_owner: null, reason_codes: ["invalid_search_request"] });
    expect(await runBrowseSearch(db, id, empty, quota)).toBe(false);
  });

  it("stops an expired job before provider access", async () => {
    await seed(input, null, -1);
    await runBrowseSearch(db, id, empty, quota);
    expect(await job()).toMatchObject({ state: "partial", reason_codes: ["deadline_exceeded"], budget_used: 0 });
  });

  it("stops when the deadline passes during a request, without scheduling a retry", async () => {
    await seed();
    const now = vi.spyOn(Date, "now");
    let attempts = 0;
    try {
      await runBrowseSearch(db, id, {
        leafCategories, async searchCategory() {
          attempts++;
          now.mockReturnValue(Date.now() + 120000);
          throw new DOMException("Timed out", "TimeoutError");
        },
      }, quota);
      expect(await job()).toMatchObject({ state: "partial", reason_codes: ["deadline_exceeded"] });
      expect(attempts).toBe(1);
    } finally {
      now.mockRestore();
    }
  });

  it.each(["ebay_account_quota_reached", "ebay_global_quota_reached"])("reports %s without contacting the provider", async (reason) => {
    await seed();
    const transport = vi.fn<typeof fetch>();
    await runBrowseSearch(db, id, createEbayClient("id", "secret", transport), async () => { throw new EbayError(429, reason); });
    expect(await job()).toMatchObject({ state: "partial", reason_codes: [reason] });
    expect(transport).not.toHaveBeenCalled();
  });

  it("reports more results when total exceeds the last page and next is absent", async () => {
    await seed({ ...input, candidate_depth: 1 });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [item], total: 30 }; },
    }, quota);
    expect(await job()).toMatchObject({ state: "partial", reason_codes: ["candidate_depth_reached"] });
  });

  it("does not report an empty successful search when provider rows are unusable", async () => {
    await seed();
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [{ ...item, itemWebUrl: "https://evil.test/" }] }; },
    }, quota);
    expect(await job()).toMatchObject({ state: "failed", reason_codes: ["discovery_unavailable"] });
  });

  it.each([true, false])("distinguishes candidate truncation from exactly filling the last page (more = %s)", async (more) => {
    await seed({ ...input, candidate_depth: 1 });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [item], next: more }; },
    }, quota);
    expect(await job()).toMatchObject({
      matched: 1, state: more ? "partial" : "completed", truncated: more,
      reason_codes: more ? ["candidate_depth_reached"] : [],
    });
  });

  it("retries a transient request once, charging every attempt to the owner", async () => {
    await seed(input, { categories: [{ category: "200", offset: 0 }], reason: null });
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: "token", expires_in: 3600 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ total: 0 }));
    await runBrowseSearch(db, id, createEbayClient("id", "secret", transport), quota);
    expect(await job()).toMatchObject({ state: "completed", budget_used: 3 });
    expect(quota.mock.calls).toEqual([["owner"], ["owner"], ["owner"]]);
  });

  it.each([[503, 2, "discovery_unavailable"], [403, 1, "discovery_unavailable"], [429, 1, "ebay_rate_limited"]])(
    "bounds repeated HTTP %s errors", async (status, attempts, reason) => {
      await seed(input, { categories: [{ category: "200", offset: 0 }], reason: null });
      const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ access_token: "token", expires_in: 3600 }))
        .mockImplementation(async () => new Response(null, { status: Number(status) }));
      await runBrowseSearch(db, id, createEbayClient("id", "secret", transport), quota);
      expect(await job()).toMatchObject({ state: "failed", reason_codes: [reason], budget_used: Number(attempts) + 1 });
    },
  );

  it("fails closed when quota storage is down without making a network request", async () => {
    await seed();
    const transport = vi.fn<typeof fetch>();
    await runBrowseSearch(db, id, createEbayClient("id", "secret", transport), async () => { throw new Error("offline"); });
    expect(await job()).toMatchObject({ state: "failed", reason_codes: ["ebay_quota_unavailable"] });
    expect(transport).not.toHaveBeenCalled();
  });

  it("enriches required evidence and persists only the listing with its destination", async () => {
    await seed({ ...input, include_brands: ["Acme"] });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory(_market, _search, reserve) {
        await reserve();
        return { itemSummaries: [item] };
      },
      async itemDetails(_market, itemId, reserve) {
        await reserve();
        return { itemId, epid: "11", localizedAspects: [{ name: "Brand", value: "Acme" }],
          shippingOptions: [{ shippingCost: { value: "2", currency: "USD" } }] };
      },
    }, quota);
    expect(await job()).toMatchObject({ state: "completed", matched: 1, budget_used: 2 });
    const rows = await db.query("SELECT destination_zip, product_key, listing_json FROM marketplace_offers WHERE marketplace = 'EBAY_US' AND item_id = '123456781'");
    expect(rows.rows).toMatchObject([{ destination_zip: "10001", product_key: "epid:11",
      listing_json: { price: "20", shipping: "2", brand: "Acme" } }]);
    expect(rows.rows[0].listing_json).not.toHaveProperty("decision");
  });

  it("avoids a detail call for a viable summary missing only optional catalog metadata", async () => {
    await seed();
    const itemDetails = vi.fn(async () => ({}));
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [item] }; }, itemDetails,
    }, quota);
    expect(await job()).toMatchObject({ state: "completed", matched: 1 });
    expect(itemDetails).not.toHaveBeenCalled();
  });

  it("preserves seller and brand evidence when the details contain only missing fields", async () => {
    await seed({ ...input, include_brands: ["Acme"], include_sellers: ["GoodSeller"], minimum_seller_score: 10 });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() {
        return { itemSummaries: [{ ...item, seller: { username: "GoodSeller" },
          localizedAspects: [{ name: "Brand", value: "Acme" }] }] };
      },
      async itemDetails() { return { itemId: item.itemId, seller: { feedbackScore: 99 }, localizedAspects: [{ name: "Model", value: "Example" }] }; },
    }, quota);
    expect(await job()).toMatchObject({ state: "completed", matched: 1 });
  });

  it("retains the unverified summary if enrichment would exceed the budget", async () => {
    await seed({ ...input, include_brands: ["Acme"], max_api_calls: 1 });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory(_market, _search, reserve) { await reserve(); return { itemSummaries: [item] }; },
      async itemDetails(_market, _id, reserve) { await reserve(); return {}; },
    }, quota);
    expect(await job()).toMatchObject({ state: "partial", reason_codes: ["api_budget_exhausted"], unverified: 1, budget_used: 1 });
    expect(quota).toHaveBeenCalledTimes(1);
  });

  it("rejects unrelated enrichment and keeps the original summary", async () => {
    await seed({ ...input, include_brands: ["Acme"] });
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory() { return { itemSummaries: [item] }; },
      async itemDetails() { return { itemId: "v1|123456782|0", localizedAspects: [{ name: "Brand", value: "Acme" }] }; },
    }, quota);
    expect(await job()).toMatchObject({ state: "partial", reason_codes: ["enrichment_unavailable"], unverified: 1 });
  });

  it("recovers an expired lease from its last page without recounting committed observations", async () => {
    await seed({ ...input, balance_categories: true });
    const provider = {
      leafCategories, async searchCategory(_market: unknown, { offset }: { offset: number }) {
        if (offset === 0) return { itemSummaries: [item], next: true };
        await db.query("UPDATE jobs SET lease_expires_at = now() - interval '1 second' WHERE id = $1", [id]);
        throw new EbayError(400, "Interrupted");
      },
    };
    expect(await runBrowseSearch(db, id, provider, quota)).toBe(false);
    const visited: number[] = [];
    await runBrowseSearch(db, id, {
      leafCategories, async searchCategory(_market, { offset }) { visited.push(offset); return { itemSummaries: [item] }; },
    }, quota);
    expect(visited).toEqual([1]);
    expect(await job()).toMatchObject({ state: "completed", matched: 1 });
  });
});
