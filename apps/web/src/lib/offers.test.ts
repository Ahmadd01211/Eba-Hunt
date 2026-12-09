import { beforeEach, expect, it, vi } from "vitest";
import { offerPage, savedOffers } from "./offers";

vi.mock("server-only", () => ({}));

const { query, redis, searchProductOffers, reserve } = vi.hoisted(() => ({
  query: vi.fn(),
  redis: { get: vi.fn(), mGet: vi.fn(), set: vi.fn(), eval: vi.fn() },
  searchProductOffers: vi.fn(),
  reserve: vi.fn(),
}));
vi.mock("./search-repository", () => ({ database: () => ({ query }) }));
vi.mock("./ebay-categories", () => ({
  getRedis: async () => redis,
  getEbayClient: () => ({ searchProductOffers }),
  reserveEbayQuota: reserve,
}));

const request = {
  marketplace: "EBAY_US", category_id: "200", destination_zip: "10001",
  currency: "USD", candidate_depth: 20, max_api_calls: 10, sales_windows: [{ days: 30 }],
};
const listing = {
  item_id: "123456789", title: "Camera", url: "https://www.ebay.com/itm/123456789",
  currency: "USD", brand: null, price: "10", shipping: "2",
  estimated_delivery_start: "2026-12-10", estimated_delivery_end: "2026-12-12",
  seller_username: null, seller_score: null,
};

beforeEach(() => vi.resetAllMocks());

it("checks ownership and catalog membership before consulting the cache", async () => {
  query.mockResolvedValueOnce({ rows: [] });
  await expect(offerPage("id", "epid:1", 0, true, "account", "browser")).rejects.toMatchObject({ status: 404 });
  expect(query).toHaveBeenCalledWith(expect.stringContaining("account_id IS NOT DISTINCT FROM"), ["id", "account"]);
  query.mockResolvedValueOnce({ rows: [{ request_json: request, products: ["epid:2"] }] });
  await expect(offerPage("id", "epid:1", 0, true, "account", "browser")).rejects.toMatchObject({ status: 404 });
  expect(redis.get).not.toHaveBeenCalled();
});

it("serves cached offers without reserving any live quota", async () => {
  query.mockResolvedValueOnce({ rows: [{ request_json: request, products: ["epid:1"] }] });
  redis.get.mockResolvedValueOnce(JSON.stringify({ listings: [listing], fetched_at: "today", has_more: false }));
  const page = await offerPage("id", "epid:1", 0, true, "account", "browser");
  expect(page.offers.map((offer) => offer.listing.item_id)).toEqual(["123456789"]);
  expect(redis.eval).not.toHaveBeenCalled();
  expect(searchProductOffers).not.toHaveBeenCalled();
});

it("omits shipping and delivery from saved offers observed at another postal code", async () => {
  query.mockResolvedValueOnce({ rows: [{ request_json: request, products: ["epid:1"] }] })
    .mockResolvedValueOnce({ rows: [{
      product_key: "epid:1", listing_json: listing, destination_zip: "90210", observed_at: new Date(0),
    }] });
  redis.mGet.mockResolvedValueOnce([null]);
  const products = await savedOffers("id", "account");
  expect(products["epid:1"].offers[0].listing).toMatchObject({
    price: "10", shipping: null, estimated_delivery_start: null, estimated_delivery_end: null,
  });
});
