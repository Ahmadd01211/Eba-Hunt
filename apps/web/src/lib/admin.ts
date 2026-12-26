import "server-only";
import type { Client } from "pg";
import { database } from "./search-repository";

export function isAdmin(id: string | null) {
  return !!id && /^[a-f0-9]{64}$/.test(id) && id === process.env.HUNT_ADMIN_ACCOUNT_ID?.trim();
}

export async function recordGoogleAccount(id: string) {
  try {
    await database().query("INSERT INTO google_accounts(account_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
  } catch {
    // A statistics outage must not lock users out.
    console.warn("Unable to record Google account for dashboard totals.");
  }
}

type Overview = {
  users: number; google: number; email: number; legacy: number; active: number;
  products: number; listings: number; fresh: number; unlinked: number; searches: number;
};

export async function adminOverview(id: string | null, db?: Pick<Client, "query">) {
  if (!isAdmin(id)) return null;
  const { rows } = await (db ?? database()).query<Overview>(`
    WITH identities AS (
      SELECT account_id, 'email' AS kind FROM password_accounts
      UNION ALL SELECT account_id, 'google' FROM google_accounts
    ), owners AS (
      SELECT account_id, max(created_at) AS last_search FROM jobs
      WHERE account_id ~ '^[a-f0-9]{64}$' GROUP BY account_id
    ), accounts AS (
      SELECT count(*)::int AS users,
        count(*) FILTER (WHERE kind = 'email')::int AS email,
        count(*) FILTER (WHERE kind = 'google')::int AS google,
        count(*) FILTER (WHERE kind IS NULL)::int AS legacy,
        count(*) FILTER (WHERE last_search >= now() - interval '7 days')::int AS active
      FROM identities FULL JOIN owners USING (account_id)
    )
    SELECT accounts.*, offers.*,
      (SELECT count(*)::int FROM jobs WHERE created_at >= now() - interval '24 hours') AS searches
    FROM accounts CROSS JOIN (
      SELECT count(*)::int AS listings, count(DISTINCT nullif(product_key,''))::int AS products,
        count(*) FILTER (WHERE nullif(product_key,'') IS NULL)::int AS unlinked,
        count(*) FILTER (WHERE observed_at BETWEEN now() - interval '1 hour' AND now())::int AS fresh
      FROM marketplace_offers
    ) offers
  `);
  return rows[0];
}

export const listingPageSize = 25;
type AdminListing = {
  marketplace: string; item_id: string; product_key: string | null; observed_at: Date;
  title: string | null; price: string | null; currency: string | null; brand: string | null;
};

export async function adminListings(id: string | null, query: string, page: number, db?: Pick<Client, "query">) {
  if (!isAdmin(id)) return null;
  const offset = (page - 1) * listingPageSize;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(page)) throw new RangeError("Invalid page");
  const { rows } = await (db ?? database()).query<AdminListing & { total: number }>(`
    SELECT marketplace, item_id, product_key, observed_at,
      listing_json ->> 'title' AS title, listing_json ->> 'brand' AS brand,
      listing_json ->> 'price' AS price, listing_json ->> 'currency' AS currency,
      count(*) OVER ()::int AS total
    FROM marketplace_offers
    WHERE $1::text = '' OR item_id = $1 OR lower(product_key) = lower($1)
      OR strpos(lower(listing_json ->> 'title'), lower($1)) > 0
    ORDER BY observed_at DESC, marketplace, item_id
    LIMIT $2 OFFSET $3
  `, [query, listingPageSize, offset]);
  return { items: rows, total: rows[0]?.total ?? 0 };
}
