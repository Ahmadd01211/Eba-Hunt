import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import type { components } from "./api-types.generated";

type Queryable = Pick<Client, "query">;
type Lease = { id: string; owner: string };
type TerminalState = "completed" | "partial" | "failed";

const activeLease = "id = $1::uuid AND lease_owner = $2 AND state = 'running' AND lease_expires_at > now()";

export async function claimSearch(db: Queryable, id: string, seconds: number, runner: "python" | "nextjs" = "python"): Promise<Lease | null> {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new RangeError("Invalid search lease duration.");
  }

  const owner = "nextjs-" + randomUUID();
  const claimed = await db.query(`
    UPDATE jobs SET state = 'running', lease_owner = $2,
      lease_expires_at = now() + ($3::integer * interval '1 second'), updated_at = now()
    WHERE id = $1::uuid AND runner = $4 AND (
      state = 'queued' OR (state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= now()))
    )
  `, [id, owner, seconds, runner]);
  return claimed.rowCount === 1 ? { id, owner } : null;
}

export async function reserveSearchCall(db: Queryable, lease: Lease) {
  const reserved = await db.query(`
    UPDATE jobs SET budget_used = budget_used + 1, updated_at = now()
    WHERE ${activeLease} AND deadline_at > now()
      AND budget_used < (request_json ->> 'max_api_calls')::integer
  `, [lease.id, lease.owner]);
  return reserved.rowCount === 1;
}

export async function finishSearch(db: Queryable, lease: Lease, state: TerminalState, reason: string | null = null) {
  const changed = await db.query(`
    UPDATE jobs SET state = $3, lease_owner = NULL, lease_expires_at = NULL, updated_at = now(),
      truncated = truncated OR $3 = 'partial',
      reason_codes = CASE WHEN $4::text IS NULL OR reason_codes ? $4::text
        THEN reason_codes ELSE reason_codes || jsonb_build_array($4::text) END
    WHERE ${activeLease} AND $3 IN ('completed', 'partial', 'failed')
  `, [lease.id, lease.owner, state, reason]);
  return changed.rowCount === 1;
}

export async function saveSearchResult(
  db: Queryable, lease: Lease, result: components["schemas"]["ListingResult"],
  observedAt = new Date(),
  leafCategory?: string,
  refresh = false,
) {
  const saved = await db.query(`
    WITH locked AS (
      SELECT id, request_json FROM jobs WHERE ${activeLease} FOR UPDATE
    ), inserted AS (
      INSERT INTO job_results (job_id, item_id, result_json)
      SELECT id, $3, $4::jsonb FROM locked
      ON CONFLICT (job_id, item_id) DO UPDATE SET
        result_json = excluded.result_json, updated_at = $5::timestamptz
      WHERE $7::boolean
      RETURNING item_id, result_json
    ), observed AS (
      INSERT INTO marketplace_offers (marketplace, item_id, product_key, destination_zip, listing_json, observed_at)
      SELECT request_json ->> 'marketplace', item_id, result_json #>> '{listing,attributes,product_key}',
        request_json ->> 'destination_zip', (result_json -> 'listing') ||
          CASE WHEN $6::text IS NULL THEN '{}'::jsonb ELSE
            jsonb_build_object('_leaf', $6::text, '_category', request_json ->> 'category_id') END,
        $5::timestamptz
      FROM inserted CROSS JOIN locked
      WHERE request_json ->> 'marketplace' IS NOT NULL AND request_json ->> 'destination_zip' IS NOT NULL
      ON CONFLICT (marketplace, item_id) DO UPDATE SET
        product_key = CASE WHEN (excluded.listing_json -> 'unresolved_fields') ? 'variant_price'
          THEN NULL ELSE coalesce(excluded.product_key, marketplace_offers.product_key) END,
        destination_zip = excluded.destination_zip,
        listing_json = CASE WHEN excluded.product_key IS NULL AND marketplace_offers.product_key IS NOT NULL
            AND NOT coalesce((excluded.listing_json -> 'unresolved_fields') ? 'variant_price',false)
          THEN jsonb_set(excluded.listing_json, '{attributes}',
            coalesce(excluded.listing_json -> 'attributes','{}'::jsonb) ||
            jsonb_build_object('product_key',marketplace_offers.product_key))
          ELSE excluded.listing_json END, observed_at = excluded.observed_at
      WHERE marketplace_offers.observed_at <= excluded.observed_at
    ), decisions AS (
      SELECT existing.result_json ->> 'decision' AS decision
      FROM job_results existing JOIN locked ON locked.id = existing.job_id
      WHERE NOT EXISTS (SELECT FROM inserted WHERE inserted.item_id = existing.item_id)
      UNION ALL
      SELECT result_json ->> 'decision' FROM inserted
    ), counts AS (
      SELECT count(*)::integer AS evaluated,
        count(*) FILTER (WHERE decision = 'verified_match')::integer AS matched,
        count(*) FILTER (WHERE decision = 'rejected')::integer AS rejected,
        count(*) FILTER (WHERE decision = 'unverified')::integer AS unverified
      FROM decisions
    )
    UPDATE jobs j SET
      discovered = greatest(j.discovered, counts.evaluated),
      evaluated = greatest(j.evaluated, counts.evaluated),
      matched = CASE WHEN $7::boolean THEN counts.matched ELSE greatest(j.matched, counts.matched) END,
      rejected = greatest(j.rejected, counts.rejected),
      unverified = greatest(j.unverified, counts.unverified),
      updated_at = now()
    FROM locked, counts WHERE j.id = locked.id
  `, [lease.id, lease.owner, result.listing.item_id, JSON.stringify(result), observedAt, leafCategory, refresh]);
  return saved.rowCount === 1;
}

// Only seed an empty job. Never upsert cached results back into marketplace_offers.
export async function seedMatches(db: Queryable, lease: Lease,
  matches: { result: components["schemas"]["ListingResult"]; observed: string }[]) {
  const saved = await db.query(`
    WITH locked AS (
      SELECT id FROM jobs WHERE ${activeLease} AND deadline_at > now()
        AND NOT EXISTS (SELECT FROM job_results WHERE job_id = $1) FOR UPDATE
    ), inserted AS (
      INSERT INTO job_results (job_id, item_id, result_json, updated_at)
      SELECT id, entry.result #>> '{listing,item_id}', entry.result, entry.observed
      FROM locked CROSS JOIN jsonb_to_recordset($3::jsonb) AS entry(result jsonb, observed timestamptz)
      RETURNING item_id
    ), counts AS (SELECT count(*)::int AS n FROM inserted)
    UPDATE jobs j SET discovered = n, evaluated = n, matched = n, updated_at = now()
    FROM locked, counts WHERE j.id = locked.id
  `, [lease.id, lease.owner, JSON.stringify(matches)]);
  return saved.rowCount === 1;
}

export type BrowseCursor = {
  categories: { category: string; offset: number }[];
  reason: string | null;
};

export async function saveBrowseCursor(db: Queryable, lease: Lease, cursor: BrowseCursor) {
  const changed = await db.query(`
    UPDATE jobs SET browse_cursor = $3::jsonb, updated_at = now()
    WHERE ${activeLease}
  `, [lease.id, lease.owner, JSON.stringify(cursor)]);
  return changed.rowCount === 1;
}
