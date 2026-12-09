import { expect, it } from "vitest";
import { parseSearchRequest, searchRequestHash } from "./search-input";

const base = {
  marketplace: "EBAY_US", category_id: "200", destination_zip: "10001",
  candidate_depth: 20, max_api_calls: 10, currency: "USD", sales_windows: [{ days: 30 }],
};

it("normalizes defaults and produces the same hash for equivalent retries", () => {
  const request = parseSearchRequest(base);
  expect(searchRequestHash(request)).toBe("d37d41047d538306e3ebebb14b4ee4bdb169e053dc01d19a247d88468435d849");
  expect(request.sales_windows).toEqual([{ days: 30, minimum: null, maximum: null }]);
  expect(searchRequestHash(request)).toBe(searchRequestHash(parseSearchRequest({
    ...base, min_price: null, balance_categories: false, include_brands: [],
  })));
});

it("rejects invalid filters before a job can be written", () => {
  for (const invalid of [
    { ...base, max_api_calls: 0 },
    { ...base, min_price: "10", max_price: "9" },
    { ...base, delivery_days: 5 },
    { ...base, sales_windows: [{ days: 30 }, { days: 30 }] },
    { ...base, exclude_sellers: ["seller", "SELLER"] },
    { ...base, unexpected: true },
  ]) expect(() => parseSearchRequest(invalid)).toThrow();
});
