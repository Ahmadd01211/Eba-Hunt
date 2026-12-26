import "server-only";

import { randomUUID } from "node:crypto";
import type { components } from "./api-types.generated";
import { evaluateBrowseListing, evaluateListing } from "./browse-result";
import { getEbayClient, getRedis, reserveEbayQuota } from "./ebay-categories";
import { EbayError } from "./ebay-client";
import { parseSearchRequest } from "./search-input";
import { database } from "./search-repository";

type Listing = components["schemas"]["Listing"];
type Search = ReturnType<typeof parseSearchRequest>;
type Page = { listings: Listing[]; has_more: boolean; fetched_at: string };
const empty = { offers: [] as components["schemas"]["ListingResult"][], has_more: false, cached: false, fetched_at: null };
const productPattern = /^(?:epid:\d{1,20}|gtin:\d{14})$/;

export class OfferLimit extends Error {
  constructor(readonly seconds: number) { super("Offer lookup allowance reached."); }
}

async function context(id: string, account: string | null) {
  const query = await database().query<{ request_json: unknown; products: string[] }>(`
    SELECT j.request_json, ARRAY(
      SELECT DISTINCT coalesce(r.result_json #>> '{listing,attributes,product_key}', o.product_key)
      FROM job_results r LEFT JOIN marketplace_offers o ON o.item_id = r.item_id
        AND o.marketplace = j.request_json ->> 'marketplace'
        AND NOT coalesce((r.result_json #> '{listing,unresolved_fields}') ? 'variant_price',false)
      WHERE r.job_id = j.id AND coalesce(r.result_json #>> '{listing,attributes,product_key}', o.product_key) IS NOT NULL
      ORDER BY 1
    ) AS products
    FROM jobs j WHERE j.id = $1 AND j.account_id IS NOT DISTINCT FROM $2::text
  `, [id, account]);
  const row = query.rows[0];
  if (!row) throw new EbayError(404, "Search is unavailable.");
  return { search: parseSearchRequest(row.request_json), products: row.products.filter((key) => productPattern.test(key)) };
}

function pageKey(search: Search, key: string, offset: number) {
  return ["hunt:offers:v2", search.marketplace, search.destination_zip, key, offset].join(":");
}

function render(page: Page, search: Search) {
  return {
    offers: page.listings.map((listing) => evaluateListing(listing, search)),
    has_more: page.has_more, cached: true, fetched_at: page.fetched_at,
  };
}

export async function savedOffers(id: string, account: string | null) {
  const { search, products } = await context(id, account);
  const keys = products.slice(0, 500);
  if (!keys.length) return {};
  const redis = await getRedis();
  const pages = await redis.mGet(keys.map((key) => pageKey(search, key, 0)));
  const result = Object.fromEntries(keys.map((key, index) => [key, {
    ...(pages[index] ? render(JSON.parse(pages[index]!), search) : { ...empty, offers: [...empty.offers] }),
    saved_at: null as string | null,
  }]));
  const rows = await database().query<{
    product_key: string; listing_json: Listing; destination_zip: string; observed_at: Date;
  }>(`
    SELECT * FROM (
      SELECT product_key, listing_json - '_leaf' - '_category' AS listing_json, destination_zip, observed_at,
        row_number() OVER (PARTITION BY product_key ORDER BY observed_at DESC, item_id) AS rank
      FROM marketplace_offers WHERE marketplace = $1 AND product_key = ANY($2::text[])
        AND observed_at >= now() - (least($3::integer, 6) * interval '1 hour')
    ) ranked WHERE rank <= 100 ORDER BY product_key, rank
  `, [search.marketplace, keys, process.env.HUNT_SAVED_OFFER_MAX_AGE_HOURS ?? "6"]);
  const seen = new Map(Object.entries(result).map(([key, data]) =>
    [key, new Set(data.offers.map((offer) => offer.listing.item_id))]));
  for (const row of rows.rows) {
    const page = result[row.product_key];
    const ids = seen.get(row.product_key)!;
    const listing = row.listing_json;
    if (!ids.has(listing.item_id)) {
      page.offers.push(evaluateListing(row.destination_zip === search.destination_zip ? listing : {
        ...listing, shipping: null, estimated_delivery_start: null, estimated_delivery_end: null,
      }, search));
      ids.add(listing.item_id);
    }
    page.saved_at ??= row.observed_at.toISOString();
  }
  return result;
}

const reserveLookup = `
local caller = tonumber(redis.call('GET', KEYS[1]) or '0')
local shared = tonumber(redis.call('GET', KEYS[2]) or '0')
if caller >= tonumber(ARGV[1]) then return math.max(1, redis.call('TTL', KEYS[1])) end
if shared >= tonumber(ARGV[2]) then return math.max(1, redis.call('TTL', KEYS[2])) end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('EXPIRE', KEYS[1], 3600) end
if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
return -1
`;

export async function offerPage(
  id: string, product: string, offset: number, live: boolean, account: string | null, browser: string,
) {
  if (!Number.isInteger(offset) || offset < 0 || offset > 9950 || offset % 50 !== 0) {
    throw new EbayError(400, "Invalid offer page.");
  }
  const { search, products } = await context(id, account);
  if (!products.includes(product)) throw new EbayError(404, "Product is unavailable for this search.");
  const redis = await getRedis();
  const key = pageKey(search, product, offset);
  const cached = await redis.get(key);
  if (cached) return render(JSON.parse(cached), search);
  if (!live) return empty;

  const lock = key + ":lock";
  const owner = randomUUID().replaceAll("-", "");
  if (!await redis.set(lock, owner, { NX: true, EX: 90 })) throw new OfferLimit(2);
  try {
    const concurrent = await redis.get(key);
    if (concurrent) return render(JSON.parse(concurrent), search);
    const limit = await redis.eval(reserveLookup, {
      keys: ["hunt:offer-quota:browser:" + (account ?? browser), "hunt:offer-quota:global"],
      arguments: [process.env.HUNT_OFFER_BROWSER_HOURLY_LIMIT ?? "20", process.env.HUNT_OFFER_GLOBAL_DAILY_LIMIT ?? "200"],
    });
    if (typeof limit !== "number") throw new EbayError(503, "Offer lookup is unavailable.");
    if (limit >= 0) throw new OfferLimit(limit);
    const upstream = await getEbayClient().searchProductOffers({
      marketplace: search.marketplace, destinationZip: search.destination_zip,
    }, product, offset, () => reserveEbayQuota(account));
    const summaries = upstream.itemSummaries ?? [];
    if (!Array.isArray(summaries) || summaries.length > 50) throw new EbayError(502, "Invalid offer response.");
    const offers = new Map<string, Listing>();
    for (const summary of summaries) {
      const parsed = evaluateBrowseListing(summary, search, false);
      if (!parsed || offers.has(parsed.listing.item_id)) continue;
      const listing = parsed.listing;
      listing.attributes ??= {};
      if (!listing.unresolved_fields?.includes("variant_price")) listing.attributes.product_key ??= product;
      offers.set(listing.item_id, listing);
    }
    const observedAt = new Date().toISOString();
    const listings = [...offers.values()];
    await database().query(`
      INSERT INTO marketplace_offers (marketplace, item_id, product_key, destination_zip, listing_json, observed_at)
      SELECT $1, entry ->> 'item_id', entry #>> '{attributes,product_key}', $2, entry, $4::timestamptz
      FROM jsonb_array_elements($3::jsonb) AS entry ORDER BY entry ->> 'item_id'
      ON CONFLICT (marketplace, item_id) DO UPDATE SET product_key = excluded.product_key,
        destination_zip = excluded.destination_zip, listing_json = excluded.listing_json, observed_at = excluded.observed_at
      WHERE marketplace_offers.observed_at <= excluded.observed_at
    `, [search.marketplace, search.destination_zip, JSON.stringify(listings), observedAt]);
    const page = { listings, has_more: !!upstream.next && offset < 9950, fetched_at: observedAt };
    await redis.set(key, JSON.stringify(page), { EX: 900 });
    return render(page, search);
  } finally {
    await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", {
      keys: [lock], arguments: [owner],
    }).catch(() => undefined);
  }
}
