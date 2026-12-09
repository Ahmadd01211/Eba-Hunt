import "server-only";

import { Pool } from "pg";
import type { components } from "./api-types.generated";

type JobView = components["schemas"]["JobView"];

let pool: Pool | undefined;

function database() {
  const url = process.env.HUNT_DATABASE_URL;
  if (!url) throw new Error("Database is unconfigured.");
  pool ??= new Pool({
    connectionString: url.replace(/^postgresql\+asyncpg:/, "postgresql:"),
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 10000,
    max: 3,
    statement_timeout: 8000,
  });
  return pool;
}

export async function readOwnedSearch(id: string, account: string | null) {
  const result = await database().query<{ view: JobView }>(`
    WITH job AS (
      SELECT * FROM jobs WHERE id = $1::uuid AND account_id IS NOT DISTINCT FROM $2::text
    ), current_results AS (
      SELECT r.*, c.discovery_index,
        r.result_json #>> '{listing,attributes,product_key}' AS product
      FROM job_results r JOIN job j ON j.id = r.job_id
      LEFT JOIN job_candidates c ON c.job_id = r.job_id AND c.item_id = r.item_id
    ), previous_results AS (
      SELECT r.*, old.created_at,
        r.result_json #>> '{listing,attributes,product_key}' AS product
      FROM job j JOIN jobs old ON old.id <> j.id AND old.request_hash = j.request_hash
        AND old.account_id IS NOT DISTINCT FROM j.account_id
      JOIN job_results r ON r.job_id = old.id
    ), related AS (
      SELECT DISTINCT ON (p.item_id) p.*
      FROM previous_results p
      WHERE p.updated_at >= now() - ($3::integer * interval '1 hour')
        AND p.product IN (SELECT product FROM current_results)
        AND p.item_id NOT IN (SELECT item_id FROM current_results)
      ORDER BY p.item_id, p.updated_at DESC, p.job_id
    ), history AS (
      SELECT p.* FROM previous_results p CROSS JOIN job j
      WHERE p.created_at < j.created_at AND p.updated_at <= j.created_at
    )
    SELECT jsonb_build_object(
      'id', j.id, 'state', j.state, 'budget_used', j.budget_used,
      'truncated', j.truncated, 'reason_codes', j.reason_codes,
      'progress', jsonb_build_object('discovered', j.discovered, 'evaluated', j.evaluated,
        'matched', j.matched, 'rejected', j.rejected, 'unverified', j.unverified),
      'results', coalesce((SELECT jsonb_agg(result_json ORDER BY discovery_index NULLS LAST, item_id)
        FROM current_results), '[]'::jsonb),
      'related_offers', coalesce((SELECT jsonb_agg(result_json ORDER BY updated_at DESC, job_id, item_id)
        FROM related), '[]'::jsonb),
      'search_history', CASE WHEN j.state IN ('completed', 'partial') AND EXISTS (SELECT 1 FROM current_results)
        THEN jsonb_build_object(
          'listing_ids', ARRAY(SELECT DISTINCT item_id FROM history
            WHERE item_id IN (SELECT item_id FROM current_results) ORDER BY item_id),
          'product_keys', ARRAY(SELECT DISTINCT product FROM history
            WHERE product IN (SELECT product FROM current_results) ORDER BY product)
        ) END
    ) AS view FROM job j
  `, [id, account, process.env.HUNT_SAVED_OFFER_MAX_AGE_HOURS ?? "24"]);
  return result.rows[0]?.view ?? null;
}
