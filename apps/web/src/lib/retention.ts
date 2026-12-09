import "server-only";

import type { Pool } from "pg";

export async function pruneExpiredData(db: Pool) {
  const searchDays = Number(process.env.HUNT_SEARCH_RETENTION_DAYS ?? "0");
  const offerDays = Number(process.env.HUNT_OFFER_RETENTION_DAYS ?? "0");
  if (Number.isSafeInteger(searchDays) && searchDays > 0 && searchDays <= 36500) {
    await db.query(`
      DELETE FROM jobs WHERE id IN (
        SELECT id FROM jobs WHERE state IN ('completed', 'partial', 'failed')
          AND updated_at < now() - ($1::integer * interval '1 day')
        ORDER BY updated_at LIMIT 250 FOR UPDATE SKIP LOCKED
      )
    `, [searchDays]);
  }
  if (Number.isSafeInteger(offerDays) && offerDays > 0 && offerDays <= 36500) {
    await db.query(`
      DELETE FROM marketplace_offers WHERE (marketplace, item_id) IN (
        SELECT marketplace, item_id FROM marketplace_offers
        WHERE observed_at < now() - ($1::integer * interval '1 day')
        ORDER BY observed_at LIMIT 250 FOR UPDATE SKIP LOCKED
      )
    `, [offerDays]);
  }
}
