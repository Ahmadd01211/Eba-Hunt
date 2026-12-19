import { expect, it } from "vitest";
import { evaluateBrowseListing } from "./browse-result";
import { parseSearchRequest } from "./search-input";

const search = parseSearchRequest({
  marketplace: "EBAY_US", category_id: "200", destination_zip: "10001",
  candidate_depth: 20, max_api_calls: 10, currency: "USD", min_price: "10",
  include_sellers: ["good-seller"], sales_windows: [{ days: 30 }],
});
const listing = {
  itemId: "v1|123456789|0", itemWebUrl: "https://www.ebay.com/itm/123456789",
  title: "Example", price: { value: "12", currency: "USD" },
};

it("keeps a result unverified when required seller evidence is missing", () => {
  const result = evaluateBrowseListing(listing, search);
  expect(result?.decision).toBe("unverified");
  expect(result?.listing.item_id).toBe("123456789");
});

it("rejects mismatching sellers and unsafe listing URLs", () => {
  expect(evaluateBrowseListing({ ...listing, seller: { username: "other" } }, search)?.decision).toBe("rejected");
  expect(evaluateBrowseListing({ ...listing, itemWebUrl: "javascript:alert(1)" }, search)).toBeNull();
});

it.each([
  "https://www.ebay.com.example.org/itm/123456789",
  "https://www.ebay.com/itm/123456788",
  "https://www.ebay.com:1234/itm/123456789",
  "https://www.ebay.com/redirect?url=https://example.org",
])("rejects off-site or mismatched links before saving a listing", (itemWebUrl) => {
  expect(evaluateBrowseListing({ ...listing, itemWebUrl }, search)).toBeNull();
});
