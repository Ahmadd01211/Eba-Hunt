import type { components } from "./api-types.generated";
import type { parseSearchRequest } from "./search-input";

type Result = components["schemas"]["ListingResult"];
type Search = ReturnType<typeof parseSearchRequest>;
type Condition = components["schemas"]["ConditionResult"];

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function evaluateBrowseListing(value: unknown, search: Search): Result | null {
  const item = object(value);
  const id = /^v1\|(\d{9,15})\|\d+$/.exec(string(item.itemId) ?? "")?.[1];
  const title = string(item.title);
  const url = string(item.itemWebUrl);
  if (!id || !title || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
  } catch {
    return null;
  }

  const priceObject = object(item.price);
  const priceText = string(priceObject.value);
  const price = priceText && /^\d+(?:\.\d+)?$/.test(priceText) && Number.isFinite(Number(priceText)) ? priceText : null;
  const currency = string(priceObject.currency);
  const comparable = currency === search.currency;
  const seller = object(item.seller);
  const sellerName = string(seller.username);
  const sellerScore = typeof seller.feedbackScore === "number" && Number.isSafeInteger(seller.feedbackScore)
    && seller.feedbackScore >= 0 ? seller.feedbackScore : null;
  const conditions: Condition[] = [];
  function check(name: string, eligible: boolean | null, reason: string) {
    conditions.push({ name, state: eligible === null ? "unresolved" : eligible ? "pass" : "fail", reason });
  }
  check("currency", comparable ? true : null, comparable ? "currency_matches" : "currency_not_comparable");
  if (search.min_price !== null) {
    check("minimum_price", comparable && price !== null ? Number(price) >= Number(search.min_price) : null, "price_compared");
  }
  if (search.max_price !== null) {
    check("maximum_price", comparable && price !== null ? Number(price) <= Number(search.max_price) : null, "price_compared");
  }
  if (search.minimum_seller_score !== null) {
    const threshold = search.minimum_seller_score;
    const score = sellerScore ?? 0;
    const passes = { gt: score > threshold, gte: score >= threshold, lt: score < threshold, lte: score <= threshold };
    check("seller_score", sellerScore === null ? null : passes[search.seller_score_operator], "seller_score_compared");
  }
  if (search.include_sellers.length || search.exclude_sellers.length) {
    const lower = sellerName?.toLowerCase();
    const included = search.include_sellers.map((name) => name.toLowerCase());
    const excluded = search.exclude_sellers.map((name) => name.toLowerCase());
    check("seller_list", lower ? !excluded.includes(lower) && (!included.length || included.includes(lower)) : null, "seller_list_compared");
  }
  if (search.brand_filter !== "any" || search.include_brands.length || search.exclude_brands.length) {
    check("brand", null, "missing_brand");
  }
  if (search.delivery_days !== null) check("delivery_window", null, "missing_estimated_delivery_end");
  if (search.sales_windows.some((window) => window.minimum !== null || window.maximum !== null)) {
    check("sales", null, "history_unavailable");
  }
  const productId = string(item.epid);
  const attributes: Record<string, string | string[]> = productId && /^\d{1,32}$/.test(productId) ? { product_key: "epid:" + productId } : {};
  return {
    listing: {
      item_id: id, title, url, price, currency, attributes, brand: null, shipping: null,
      seller_username: sellerName, seller_score: sellerScore,
      estimated_delivery_start: null, estimated_delivery_end: null,
    },
    conditions,
    decision: conditions.some(({ state }) => state === "fail") ? "rejected" :
      conditions.some(({ state }) => state === "unresolved") ? "unverified" : "verified_match",
    windows: [],
  };
}
