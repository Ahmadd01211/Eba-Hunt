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

export function productKey(item: Record<string, unknown>) {
  const productId = string(item.epid);
  if (productId && /^\d{1,20}$/.test(productId) && /[1-9]/.test(productId)) return "epid:" + productId;
  const gtin = string(item.gtin);
  if (gtin && /^(?:\d{8}|\d{12,14})$/.test(gtin) && /[1-9]/.test(gtin) &&
      [...gtin].reverse().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10 === 0) {
    return "gtin:" + gtin.padStart(14, "0");
  }
  return null;
}

export function evaluateBrowseListing(value: unknown, search: Search, conditionFromSearch = true): Result | null {
  const item = object(value);
  const rest = /^v1\|(\d{9,15})\|(\d+)$/.exec(string(item.itemId) ?? "");
  const legacy = string(item.legacyItemId);
  if (item.legacyItemId != null && (!legacy || !/^\d{9,15}$/.test(legacy))) return null;
  if (legacy && rest && rest[1] !== legacy) return null;
  const id = legacy ?? rest?.[1];
  const variant = rest?.[2] !== "0";
  const title = string(item.title);
  const url = string(item.itemWebUrl);
  if (!id || !title || !url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port ||
        !/^(?:www\.)?ebay\.(?:com|co\.uk|ca|com\.au)$/.test(parsed.hostname) ||
        /^\/itm\/(?:[^/]+\/)?(\d{9,15})\/?$/.exec(parsed.pathname)?.[1] !== id) return null;
  } catch {
    return null;
  }

  const priceObject = object(item.price);
  const priceText = string(priceObject.value);
  const price = !variant && priceText && /^\d+(?:\.\d+)?$/.test(priceText) && Number.isFinite(Number(priceText)) ? priceText : null;
  const currencyCode = string(priceObject.currency)?.toUpperCase() ?? "";
  const currency = /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : null;
  const seller = object(item.seller);
  const sellerName = string(seller.username);
  const sellerScore = typeof seller.feedbackScore === "number" && Number.isSafeInteger(seller.feedbackScore)
    && seller.feedbackScore >= 0 ? seller.feedbackScore : null;
  const conditionId = string(item.conditionId);
  const attributes: Record<string, string | string[]> = {};
  const key = !variant && productKey(item);
  if (key) attributes.product_key = key;
  if (conditionId) attributes.condition_id = conditionId;
  const aspects = new Map<string, string>();
  for (const entry of Array.isArray(item.localizedAspects) ? item.localizedAspects : []) {
    const name = string(object(entry).name)?.toLowerCase();
    const value = string(object(entry).value);
    if (name && value && !aspects.has(name)) aspects.set(name, value);
  }
  for (const label of ["model", "mpn", "size", "pack size", "number in pack", "unit quantity"]) {
    const aspect = aspects.get(label);
    if (aspect) attributes[label] = aspect;
  }
  const options = Array.isArray(item.shippingOptions) ? item.shippingOptions.map(object) : [];
  const costs = options.map((option) => {
    const cost = object(option.shippingCost);
    const value = string(cost.value);
    return currency && string(cost.currency)?.toUpperCase() === currency && value &&
      /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) ? value : null;
  });
  const shipping = !variant && costs[0] !== null && costs.length &&
    costs.every((cost) => cost !== null && Number(cost) === Number(costs[0])) ? costs[0] : null;
  const date = (value: unknown) => {
    const iso = string(value);
    return iso && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(iso) && Number.isFinite(Date.parse(iso))
      ? iso.slice(0, 10) : null;
  };
  const starts = options.map((option) => date(option.minEstimatedDeliveryDate));
  const ends = options.map((option) => date(option.maxEstimatedDeliveryDate));
  const valid = !starts.some((start, i) => start && ends[i] && start > ends[i]!);
  const start = valid && starts.length && starts.every(Boolean) ? starts.sort()[0] : null;
  const end = valid && ends.length && ends.every(Boolean) ? ends.sort().reverse()[0] : null;
  return evaluateListing({
    item_id: id, title, url, price, currency, attributes, brand: aspects.get("brand") ?? null, shipping,
    unresolved_fields: variant ? ["variant_price"] : [],
    seller_username: sellerName, seller_score: sellerScore,
    estimated_delivery_start: start, estimated_delivery_end: end,
  }, search, conditionFromSearch);
}

export function evaluateListing(listing: Result["listing"], search: Search, conditionFromSearch = false): Result {
  const comparable = listing.currency === search.currency;
  const sellerName = listing.seller_username;
  const sellerScore = listing.seller_score;
  const conditions: Condition[] = [];
  function check(name: string, eligible: boolean | null, reason: string) {
    conditions.push({ name, state: eligible === null ? "unresolved" : eligible ? "pass" : "fail", reason });
  }
  check("currency", comparable ? true : null, comparable ? "currency_matches" : "currency_not_comparable");
  if (search.min_price !== null) {
    check("minimum_price", comparable && listing.price !== null ? Number(listing.price) >= Number(search.min_price) : null, "price_compared");
  }
  if (search.max_price !== null) {
    check("maximum_price", comparable && listing.price !== null ? Number(listing.price) <= Number(search.max_price) : null, "price_compared");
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
  const brand = listing.brand?.trim().toLowerCase();
  const knownBrand = brand && !["unknown", "does not apply", "n/a"].includes(brand);
  if (search.brand_filter !== "any") {
    check("brand", knownBrand ? (brand === "unbranded") === (search.brand_filter === "unbranded") : null, "brand_compared");
  }
  if (search.include_brands.length || search.exclude_brands.length) {
    const include = search.include_brands.map((name) => name.toLowerCase());
    const exclude = search.exclude_brands.map((name) => name.toLowerCase());
    check("brand_list", knownBrand ? !exclude.includes(brand!) && (!include.length || include.includes(brand!)) : null, "brand_list_compared");
  }
  if (search.delivery_days !== null) {
    const threshold = new Date(Date.now() + search.delivery_days * 86400000).toISOString().slice(0, 10);
    const end = listing.estimated_delivery_end;
    check("delivery_window", end ? (search.delivery_operator === "gt" ? end > threshold : end <= threshold) : null,
      end ? "estimated_delivery_compared" : "missing_estimated_delivery_end");
  }
  if (search.sales_windows.some((window) => window.minimum !== null || window.maximum !== null)) {
    check("sales", null, "history_unavailable");
  }
  if (search.item_condition !== "any" && !conditionFromSearch) {
    const id = listing.attributes?.condition_id;
    const condition = id === "1000" ? "new" : id === "3000" ? "used" : null;
    check("item_condition", condition === null ? null : condition === search.item_condition, "item_condition_compared");
  }
  return {
    listing, conditions, windows: [],
    decision: conditions.some(({ state }) => state === "fail") ? "rejected" :
      conditions.some(({ state }) => state === "unresolved") ? "unverified" : "verified_match",
  };
}
