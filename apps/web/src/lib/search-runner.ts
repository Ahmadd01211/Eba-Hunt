import type { Client } from "pg";
import { evaluateBrowseListing } from "./browse-result";
import type { createEbayClient } from "./ebay-client";
import { parseSearchRequest } from "./search-input";
import { claimSearch, finishSearch, reserveSearchCall, saveSearchResult } from "./search-lease";

class SearchBudgetExhausted extends Error {}

export async function runBrowseSearch(
  db: Pick<Client, "query">,
  id: string,
  ebay: Pick<ReturnType<typeof createEbayClient>, "searchCategory">,
  reserveQuota: (account: string | null) => Promise<void>,
) {
  const lease = await claimSearch(db, id, 180, "nextjs");
  if (!lease) return false;
  const snapshot = await db.query<{ request_json: unknown; account_id: string | null }>(
    "SELECT request_json, account_id FROM jobs WHERE id = $1 AND lease_owner = $2",
    [id, lease.owner],
  );
  const job = snapshot.rows[0];
  if (!job) return false;
  const search = parseSearchRequest(job.request_json);
  // This runner covers one-category Browse only. The dispatcher must not route jobs
  // requiring balanced discovery or collector evidence to this implementation.
  if (search.balance_categories || search.sales_windows.some((w) => w.minimum !== null || w.maximum !== null)) {
    await finishSearch(db, lease, "failed", "search_mode_not_migrated");
    return;
  }
  const market = { marketplace: search.marketplace, destinationZip: search.destination_zip };
  const seen = new Set<string>();
  const pageSize = 50;
  let reason: string | null = null;
  try {
    for (let offset = 0; offset < 10000 && seen.size < search.candidate_depth; offset += pageSize) {
      const page = await ebay.searchCategory(market, {
        categoryId: search.category_id, limit: pageSize, offset, currency: search.currency,
        minPrice: search.min_price, maxPrice: search.max_price, condition: search.item_condition,
        excludeSellers: search.exclude_sellers,
      }, async () => {
        if (!await reserveSearchCall(db, lease)) throw new SearchBudgetExhausted();
        await reserveQuota(job.account_id);
      });
      if (page.total === 0 && page.itemSummaries === undefined) break;
      if (!Array.isArray(page.itemSummaries)) throw new Error("Invalid Browse response.");
      for (const raw of page.itemSummaries) {
        const result = evaluateBrowseListing(raw, search);
        if (!result || seen.has(result.listing.item_id)) continue;
        if (!await saveSearchResult(db, lease, result)) return false;
        seen.add(result.listing.item_id);
        if (seen.size >= search.candidate_depth) break;
      }
      if (page.itemSummaries.length < pageSize || !page.next) break;
      if (offset + pageSize >= 10000) reason = "browse_offset_limit";
    }
  } catch (error) {
    reason = error instanceof SearchBudgetExhausted ? "api_budget_exhausted" : "discovery_unavailable";
  }
  return finishSearch(db, lease, reason ? (seen.size || reason !== "discovery_unavailable" ? "partial" : "failed") : "completed", reason);
}
