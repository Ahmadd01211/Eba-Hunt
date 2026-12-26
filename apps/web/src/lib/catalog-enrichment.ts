import "server-only";
import type { Client } from "pg";
import { productKey } from "./browse-result";
import { EbayError } from "./ebay-client";

type Lookup = (market: { marketplace: string; destinationZip: string }, id: string) => Promise<Record<string, unknown>>;
type Claim = { marketplace: string; item_id: string; destination_zip: string; stamp: string; lease: string };

export function catalogKey(id: string, details: Record<string, unknown>) {
  if (details.itemId !== "v1|" + id + "|0" ||
      (details.legacyItemId != null && details.legacyItemId !== id) || details.itemGroupHref) return null;
  const direct = productKey(details);
  if (direct || !Array.isArray(details.localizedAspects)) return direct;
  const codes = new Set<string>();
  for (const aspect of details.localizedAspects) {
    if (typeof aspect?.name !== "string" || !/^(UPC|EAN|GTIN)$/i.test(aspect.name.trim())) continue;
    const key = productKey({ gtin: aspect.value });
    if (key) codes.add(key);
  }
  return codes.size === 1 ? [...codes][0] : null;
}

export async function enrichCatalog(db: Pick<Client, "query">, lookup: Lookup, limit: number) {
  const stats = { attempted: 0, linked: 0, unavailable: 0, stopped: "" };
  const deadline = Date.now() + 80_000;
  while (stats.attempted < limit && Date.now() < deadline) {
    // Atomically claim one row. No transaction remains open during the eBay call.
    const claim = await db.query<Claim>(`
      WITH candidate AS (
        SELECT marketplace, item_id FROM marketplace_offers
        WHERE product_key IS NULL AND item_id ~ '^[0-9]{9,15}$'
          AND marketplace IN ('EBAY_US','EBAY_CA','EBAY_GB','EBAY_AU')
          AND NOT coalesce((listing_json -> 'unresolved_fields') ? 'variant_price',false)
          AND (catalog_retry_at IS NULL OR catalog_retry_at <= now())
        ORDER BY catalog_retry_at NULLS FIRST, observed_at DESC, marketplace, item_id
        LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE marketplace_offers o SET catalog_retry_at = now() + interval '15 minutes'
      FROM candidate c WHERE o.marketplace=c.marketplace AND o.item_id=c.item_id
      RETURNING o.marketplace, o.item_id, o.destination_zip, o.observed_at::text AS stamp, o.catalog_retry_at::text AS lease
    `);
    const row = claim.rows[0];
    if (!row) break;
    stats.attempted++;
    let key: string | null = null;
    try {
      key = catalogKey(row.item_id, await lookup({marketplace: row.marketplace, destinationZip: row.destination_zip}, row.item_id));
    } catch (error) {
      if (!(error instanceof EbayError && error.status === 404)) {
        stats.stopped = error instanceof EbayError && error.status === 429 ? "quota" : "provider";
        break;
      }
    }
    const saved = await db.query(`
      UPDATE marketplace_offers SET product_key = $5::text,
        catalog_retry_at = CASE WHEN $5::text IS NULL THEN now() + interval '7 days' END,
        listing_json = CASE WHEN $5::text IS NULL THEN listing_json ELSE
          jsonb_set(listing_json, '{attributes}',
            coalesce(listing_json -> 'attributes','{}'::jsonb) || jsonb_build_object('product_key',$5::text)) END
      WHERE marketplace=$1 AND item_id=$2 AND observed_at=$3::timestamptz
        AND catalog_retry_at=$4::timestamptz AND product_key IS NULL
    `, [row.marketplace, row.item_id, row.stamp, row.lease, key]);
    if (saved.rowCount) {
      if (key) stats.linked++;
      else stats.unavailable++;
    }
  }
  return stats;
}
