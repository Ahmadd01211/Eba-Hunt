import { createHash } from "node:crypto";

export class SearchInputError extends Error {}

function invalid(field: string): never {
  throw new SearchInputError("Invalid " + field + ".");
}

function fields(value: unknown, keys: readonly string[], field: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(field);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key))) invalid(field);
  return record;
}

function text(value: unknown, pattern: RegExp, field: string) {
  if (typeof value !== "string" || !pattern.test(value)) invalid(field);
  return value;
}

function integer(value: unknown, min: number, max: number, field: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) invalid(field);
  return value;
}

function choice<T extends string>(value: unknown, options: readonly T[], field: string): T {
  if (!options.includes(value as T)) invalid(field);
  return value as T;
}

function names(value: unknown, limit: number, brand: boolean, field: string) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) invalid(field);
  const list = value.map((entry: unknown) => brand
    ? text(typeof entry === "string" ? entry.trim() : entry, /^[\s\S]{1,400}$/u, field)
    : text(entry, /^[^\s|{},]{1,100}$/u, field));
  if (brand && list.some((entry) => Array.from(entry).length > 200)) invalid(field);
  if (new Set(list.map((entry) => entry.toLowerCase())).size !== list.length) invalid(field);
  return list;
}

function money(value: unknown, field: string) {
  if (value == null) return null;
  const raw = typeof value === "number" ? String(value) : value;
  const amount = text(raw, /^\d{1,16}(?:\.\d{1,8})?$/, field);
  return amount.replace(/^0+(?=\d)/, "");
}

function cents(amount: string) {
  const [whole, fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(8, "0"));
}

const searchKeys = [
  "marketplace", "balance_categories", "category_id", "destination_zip", "candidate_depth",
  "max_api_calls", "currency", "seller_score_operator", "minimum_seller_score", "item_condition",
  "brand_filter", "include_sellers", "include_brands", "exclude_brands", "exclude_sellers",
  "min_price", "max_price", "delivery_days", "delivery_operator", "sales_windows",
];

export function parseSearchRequest(value: unknown) {
  const input = fields(value, searchKeys, "search request");
  const min = money(input.min_price, "min_price");
  const max = money(input.max_price, "max_price");
  if (min !== null && max !== null && cents(min) > cents(max)) invalid("price range");
  if ((input.delivery_days == null) !== (input.delivery_operator == null)) invalid("delivery filter");
  if (input.balance_categories !== undefined && typeof input.balance_categories !== "boolean") invalid("balance_categories");
  if (!Array.isArray(input.sales_windows) || input.sales_windows.length < 1 || input.sales_windows.length > 90) invalid("sales_windows");
  const windows = input.sales_windows.map((value: unknown) => {
    const window = fields(value, ["days", "minimum", "maximum"], "sales window");
    const minimum = window.minimum == null ? null : integer(window.minimum, 0, Number.MAX_SAFE_INTEGER, "minimum");
    const maximum = window.maximum == null ? null : integer(window.maximum, 0, Number.MAX_SAFE_INTEGER, "maximum");
    if (minimum !== null && maximum !== null && minimum > maximum) invalid("sales window range");
    return { days: integer(window.days, 1, 90, "days"), minimum, maximum };
  });
  if (new Set(windows.map(({ days }) => days)).size !== windows.length) invalid("sales_windows");
  return {
    marketplace: text(input.marketplace, /^[A-Z0-9_]{1,32}$/, "marketplace"),
    balance_categories: input.balance_categories ?? false,
    category_id: text(input.category_id, /^\d{1,16}$/, "category_id"),
    destination_zip: text(input.destination_zip, /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,18}[A-Za-z0-9])?$/, "destination_zip"),
    candidate_depth: integer(input.candidate_depth, 1, 2147483647, "candidate_depth"),
    max_api_calls: integer(input.max_api_calls, 1, 2147483647, "max_api_calls"),
    currency: text(input.currency, /^[A-Z]{3}$/, "currency"),
    seller_score_operator: choice(input.seller_score_operator === undefined ? "gte" : input.seller_score_operator, ["gte", "lte", "gt", "lt"], "seller_score_operator"),
    minimum_seller_score: input.minimum_seller_score == null ? null : integer(input.minimum_seller_score, 0, Number.MAX_SAFE_INTEGER, "minimum_seller_score"),
    item_condition: choice(input.item_condition === undefined ? "any" : input.item_condition, ["any", "new", "used"], "item_condition"),
    brand_filter: choice(input.brand_filter === undefined ? "any" : input.brand_filter, ["any", "branded", "unbranded"], "brand_filter"),
    include_sellers: names(input.include_sellers, 250, false, "include_sellers"),
    exclude_sellers: names(input.exclude_sellers, 250, false, "exclude_sellers"),
    include_brands: names(input.include_brands, 100, true, "include_brands"),
    exclude_brands: names(input.exclude_brands, 100, true, "exclude_brands"),
    min_price: min,
    max_price: max,
    delivery_days: input.delivery_days == null ? null : integer(input.delivery_days, 0, 365, "delivery_days"),
    delivery_operator: input.delivery_operator == null ? null : choice(input.delivery_operator, ["gt", "lte"], "delivery_operator"),
    sales_windows: windows,
  };
}

export function searchRequestHash(request: ReturnType<typeof parseSearchRequest>) {
  const sorted = JSON.stringify(request, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  const ascii = sorted.replace(/[^\x20-\x7e]/g, (character) =>
    "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
  return createHash("sha256").update(ascii).digest("hex");
}
