// @vitest-environment node
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { createEbayClient, EbayError } from "./ebay-client";
import { enrichCatalog, catalogKey } from "./catalog-enrichment";

const id = "800359417050";
const details = { itemId: "v1|" + id + "|0", legacyItemId: id, epid: "123" };

it("charges OAuth and the legacy lookup against quota", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ access_token: "token", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json(details));
  const quota = vi.fn(async () => {});
  await createEbayClient("fixture","fixture",fetcher).legacyDetails({ marketplace: "EBAY_US", destinationZip: "10001" }, id, quota);
  expect(fetcher.mock.calls[1][0]).toContain("/item/get_item_by_legacy_id?legacy_item_id=" + id);
  expect(quota).toHaveBeenCalledTimes(2);
});

it("refuses ambiguous or mismatched evidence and validates barcode checksums", () => {
  expect(catalogKey(id, details)).toBe("epid:123");
  expect(catalogKey(id, { ...details, itemId: "v1|" + id + "|1" })).toBeNull();
  expect(catalogKey(id, { ...details, legacyItemId: "123456789" })).toBeNull();
  expect(catalogKey(id, { ...details, epid: null, gtin: "036000291452" })).toBe("gtin:00036000291452");
  expect(catalogKey(id, { ...details, epid: null, gtin: "036000291453" })).toBeNull();
  expect(catalogKey(id, { ...details, epid: null, localizedAspects: [{ name: "UPC", value: "036000291452" }] })).toBe("gtin:00036000291452");
});

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("claims once, skips variants, preserves age, backs off missing IDs and stops on quota", async () => {
  const db = new Client({ connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt" });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE marketplace_offers (LIKE public.marketplace_offers INCLUDING ALL);
      INSERT INTO marketplace_offers (marketplace,item_id,destination_zip,listing_json,observed_at)
      SELECT 'EBAY_US', n::text,'10001', CASE WHEN n=800359417052 THEN '{"unresolved_fields":["variant_price"]}'::jsonb
        ELSE '{"price":"12","attributes":{"model":"test"}}'::jsonb END, '2026-01-01T00:00:00Z'::timestamptz
      FROM generate_series(800359417050,800359417052) n
    `);
    const lookup = vi.fn(async (_market: unknown, item: string) => item === id ? details : {});
    await enrichCatalog(db, lookup, 5);
    await enrichCatalog(db, lookup, 5);
    expect(lookup).toHaveBeenCalledTimes(2);
    const result = await db.query("SELECT * FROM marketplace_offers WHERE item_id=$1",[id]);
    expect(result.rows[0]).toMatchObject({product_key:"epid:123", listing_json:{price:"12",attributes:{model:"test",product_key:"epid:123"}}});
    expect(result.rows[0].observed_at.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    await db.query("UPDATE marketplace_offers SET product_key=NULL, catalog_retry_at=NULL");
    const limited = vi.fn(async () => {throw new EbayError(429,"quota");});
    await enrichCatalog(db, limited, 5);
    expect(limited).toHaveBeenCalledTimes(1);
  } finally { await db.end(); }
});
