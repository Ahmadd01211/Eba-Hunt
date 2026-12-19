import { afterEach, expect, it, vi } from "vitest";
import { createSearch, getCategories, getSearch } from "./api";
import type { SearchRequest } from "./api-types";

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it("can compare sample cameras and restore the last result without any network request", async () => {
  const fetch = vi.fn(() => { throw new Error("Unwanted network access"); });
  vi.stubGlobal("fetch", fetch);
  const categories = await getCategories("EBAY_US", true);
  expect(categories[0].category.categoryName).toBe("Digital cameras");
  const input: SearchRequest = {
    marketplace: "EBAY_US", category_id: categories[0].category.categoryId, currency: "USD",
    destination_zip: "10001", max_api_calls: 50, candidate_depth: 25,
    balance_categories: false, brand_filter: "any", item_condition: "any",
    min_price: null, max_price: null, seller_score_operator: "gte", minimum_seller_score: 100, delivery_days: 7, delivery_operator: "lte",
    sales_windows: [{ days: 30, minimum: null, maximum: null }],
  };
  const result = await createSearch(input, "sample", true);
  expect(result.results).toHaveLength(14);
  expect(result.results?.some(row => row.decision === "rejected")).toBe(true);
  expect(result.results?.some(row => row.decision === "unverified")).toBe(true);
  expect((await getSearch(result.id, true)).progress).toEqual(result.progress);
  const limited = await createSearch({ ...input, max_price: 400 }, "limited", true);
  expect(limited.results?.every(row => Number(row.listing.price) <= 400)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
});
