import { historyConditions } from "./history-evidence";
import type { components } from "./api-types.generated";
import type { Client } from "pg";
import { evaluateBrowseListing } from "./browse-result";
import type { createEbayClient } from "./ebay-client";
import { parseSearchRequest } from "./search-input";
import { claimSearch, finishSearch, reserveSearchCall, saveBrowseCursor, saveSearchResult, type BrowseCursor } from "./search-lease";

class SearchBudgetExhausted extends Error {}

export async function runBrowseSearch(
  db: Pick<Client, "query">,
  id: string,
  ebay: Pick<ReturnType<typeof createEbayClient>, "searchCategory"> & Partial<Pick<ReturnType<typeof createEbayClient>, "leafCategories">>,
  reserveQuota: (account: string | null) => Promise<void>,
  collect?: (payload: components["schemas"]["CollectionRequest"]) => Promise<components["schemas"]["WindowEvidence"][]>,
) {
  const lease = await claimSearch(db, id, 180, "nextjs");
  if (!lease) return false;
  const snapshot = await db.query<{ request_json: unknown; account_id: string | null; window_end: Date; deadline_at: Date; browse_cursor: BrowseCursor | null }>(
    "SELECT request_json, account_id, window_end, deadline_at, browse_cursor FROM jobs WHERE id = $1 AND lease_owner = $2",
    [id, lease.owner],
  );
  const job = snapshot.rows[0];
  if (!job) return false;
  const search = parseSearchRequest(job.request_json);
  const wantsHistory = search.sales_windows.some((w) => w.minimum !== null || w.maximum !== null);
  if ((wantsHistory && !collect) || !ebay.leafCategories) {
    await finishSearch(db, lease, "failed", "search_mode_not_migrated");
    return;
  }
  const market = { marketplace: search.marketplace, destinationZip: search.destination_zip };
  const existing = await db.query<{ item_id: string }>("SELECT item_id FROM job_results WHERE job_id = $1", [id]);
  const seen = new Set(existing.rows.map((row) => row.item_id));
  const pageSize = search.balance_categories ? 1 : Math.min(50, search.candidate_depth);
  let reason = job.browse_cursor?.reason ?? null;
  async function reserve() {
    if (!await reserveSearchCall(db, lease!)) throw new SearchBudgetExhausted();
    await reserveQuota(job.account_id);
  }
  try {
    let categories = job.browse_cursor?.categories;
    if (!categories && seen.size < search.candidate_depth) {
      const taxonomy = await ebay.leafCategories(search.marketplace, search.category_id, reserve);
      if (taxonomy.truncated) reason = "taxonomy_limit";
      categories = taxonomy.leaves.map((category) => ({ category, offset: 0 }));
      if (!await saveBrowseCursor(db, lease, { categories, reason })) return false;
    }
    while (categories?.length && seen.size < search.candidate_depth) {
      const cursor = categories.shift()!;
      const page = await ebay.searchCategory(market, {
        categoryId: cursor.category, limit: pageSize, offset: cursor.offset, currency: search.currency,
        minPrice: search.min_price, maxPrice: search.max_price, condition: search.item_condition,
        excludeSellers: search.exclude_sellers,
      }, reserve);
      if (page.total === 0 && page.itemSummaries === undefined) page.itemSummaries = [];
      if (!Array.isArray(page.itemSummaries)) throw new Error("Invalid Browse response.");
      for (const raw of page.itemSummaries) {
        const result = evaluateBrowseListing(raw, search);
        if (!result || seen.has(result.listing.item_id)) continue;
        if (collect && wantsHistory && result.decision !== "rejected") {
          result.windows = await collect({
            job_id: id, item_id: result.listing.item_id, max_requests: 3,
            window_end: job.window_end.toISOString(), deadline: job.deadline_at.toISOString(),
            windows: search.sales_windows,
          });
          result.conditions = result.conditions.filter(({ name }) => name !== "sales");
          for (const [index, window] of result.windows.entries()) {
            const threshold = search.sales_windows[index];
            if (threshold) result.conditions.push(...historyConditions(window, threshold.minimum, threshold.maximum));
          }
          result.decision = result.conditions.some(({ state }) => state === "fail") ? "rejected"
            : result.conditions.some(({ state }) => state === "unresolved") ? "unverified" : "verified_match";
        }
        if (!await saveSearchResult(db, lease, result)) return false;
        seen.add(result.listing.item_id);
        if (seen.size >= search.candidate_depth) break;
      }
      if (page.itemSummaries.length >= pageSize && page.next) {
        cursor.offset += pageSize;
        if (cursor.offset >= 10000) reason = "browse_offset_limit";
        else if (search.balance_categories) categories.push(cursor);
        else categories.unshift(cursor);
      }
      if (!await saveBrowseCursor(db, lease, { categories, reason })) return false;
    }
  } catch (error) {
    reason = error instanceof SearchBudgetExhausted ? "api_budget_exhausted" : "discovery_unavailable";
  }
  return finishSearch(db, lease, reason ? (seen.size || reason !== "discovery_unavailable" ? "partial" : "failed") : "completed", reason);
}
