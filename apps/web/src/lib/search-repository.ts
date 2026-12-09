import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { searchRequestHash, type parseSearchRequest } from "./search-input";
import { Pool } from "pg";
import type { components } from "./api-types.generated";

type JobView = components["schemas"]["JobView"];

let pool: Pool | undefined;

export function database() {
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

export class SearchConflict extends Error {}

export async function createOwnedSearch(
  request: ReturnType<typeof parseSearchRequest>,
  key: string,
  account: string | null,
) {
  const scopedKey = account === null ? key :
    "account:" + createHash("sha256").update(account + ":" + key).digest("hex");
  const hash = searchRequestHash(request);
  const canUseNextJs = !request.balance_categories && request.brand_filter === "any" &&
    request.include_brands.length === 0 && request.exclude_brands.length === 0 &&
    request.delivery_days === null &&
    (process.env.HUNT_ENABLE_HISTORY === "true" ||
      request.sales_windows.every((window) => window.minimum === null && window.maximum === null));
  const runner = process.env.HUNT_NEXTJS_DISPATCH === "true" && canUseNextJs ? "nextjs" : "python";
  const deadline = Number(process.env.HUNT_JOB_DEADLINE_SECONDS ?? "900");
  if (!Number.isInteger(deadline) || deadline < 1 || deadline > 86400) {
    throw new Error("Invalid job deadline.");
  }
  const client = await database().connect();
  let id: string;
  try {
    await client.query("BEGIN");
    await client.query(`
      INSERT INTO jobs (id, idempotency_key, account_id, request_hash, request_json, window_end, deadline_at, runner)
      VALUES ($1, $2, $3, $4, $5::jsonb, now(), now() + ($6::integer * interval '1 second'), $7)
      ON CONFLICT (idempotency_key) DO NOTHING
    `, [randomUUID(), scopedKey, account, hash, JSON.stringify(request), deadline, runner]);
    const locked = await client.query<{ id: string; account_id: string | null; request_hash: string; runner: string }>(
      "SELECT id, account_id, request_hash, runner FROM jobs WHERE idempotency_key = $1 FOR UPDATE",
      [scopedKey],
    );
    const row = locked.rows[0];
    if (!row || row.account_id !== account || row.request_hash !== hash) {
      throw new SearchConflict("idempotency_key_conflict");
    }
    id = row.id;
    if (row.runner === "python") {
      await client.query("INSERT INTO outbox (job_id) VALUES ($1) ON CONFLICT (job_id) DO NOTHING", [id]);
    }
    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      client.release(true);
      throw error;
    }
    client.release();
    throw error;
  }
  client.release();
  const view = await readOwnedSearch(id, account);
  if (!view) throw new Error("Search became unavailable.");
  return view;
}
