import { setTimeout as delay } from "node:timers/promises";
import type { Client } from "pg";
import type { components } from "./api-types.generated";
import { evaluateBrowseListing, evaluateListing } from "./browse-result";
import { EbayError, type createEbayClient } from "./ebay-client";
import { historyConditions } from "./history-evidence";
import { parseSearchRequest, SearchInputError } from "./search-input";
import { claimSearch, finishSearch, reserveSearchCall, saveBrowseCursor, saveSearchResult, seedMatches, type BrowseCursor } from "./search-lease";

type ClientMethods = ReturnType<typeof createEbayClient>;
type Provider = Pick<ClientMethods, "searchCategory"> & Partial<Pick<ClientMethods, "leafCategories" | "itemDetails">>;
type Job = { request_json: unknown; account_id: string | null; window_end: Date; deadline_at: Date; browse_cursor: BrowseCursor | null };

class SearchStop extends Error {}

function validCursor(cursor: BrowseCursor, pageSize: number) {
  return Array.isArray(cursor.categories) && cursor.categories.length <= 100 &&
    [null, "taxonomy_limit", "browse_offset_limit", "candidate_depth_reached", "enrichment_unavailable", "discovery_unavailable"].includes(cursor.reason) &&
    cursor.categories.every((entry) => entry && typeof entry.category === "string" && /^\d{1,16}$/.test(entry.category) &&
      Number.isInteger(entry.offset) && entry.offset >= 0 && entry.offset < 10000 && entry.offset % pageSize === 0);
}

function remainingTime(deadline: Date) {
  const remaining = deadline.getTime() - Date.now();
  if (remaining <= 0) throw new SearchStop("deadline_exceeded");
  return remaining;
}

async function providerRequest<T>(deadline: Date, request: () => Promise<T>, failure: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    remainingTime(deadline);
    try {
      const response = await request();
      remainingTime(deadline);
      return response;
    } catch (error) {
      if (error instanceof SearchStop) throw error;
      const remaining = remainingTime(deadline);
      if (error instanceof EbayError && error.status === 429) throw new SearchStop("ebay_rate_limited");
      const transient = error instanceof EbayError ? error.retryable :
        error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
      if (attempt > 0 || !transient) throw new SearchStop(failure);
      await delay(Math.min(remaining, 200));
    }
  }
}

export async function runBrowseSearch(
  db: Pick<Client, "query">,
  id: string,
  source: Provider | (() => Provider),
  reserveQuota: (account: string | null) => Promise<void>,
  collect?: (payload: components["schemas"]["CollectionRequest"]) => Promise<components["schemas"]["WindowEvidence"][]>,
) {
  const lease = await claimSearch(db, id, 180, "nextjs");
  if (!lease) return false;
  const snapshot = await db.query<Job>(
    "SELECT request_json, account_id, window_end, deadline_at, browse_cursor FROM jobs WHERE id = $1 AND lease_owner = $2",
    [id, lease.owner],
  );
  const job = snapshot.rows[0];
  if (!job) return false;
  let search: ReturnType<typeof parseSearchRequest>;
  try {
    search = parseSearchRequest(job.request_json);
  } catch (error) {
    if (!(error instanceof SearchInputError)) throw error;
    return finishSearch(db, lease, "failed", "invalid_search_request");
  }
  const pageSize = search.balance_categories ? 1 : Math.min(50, search.candidate_depth);
  if (job.browse_cursor !== null && !validCursor(job.browse_cursor, pageSize)) {
    return finishSearch(db, lease, "failed", "invalid_search_request");
  }
  const wantsHistory = search.sales_windows.some((w) => w.minimum !== null || w.maximum !== null);
  const market = { marketplace: search.marketplace, destinationZip: search.destination_zip };
  const existing = await db.query<{ item_id: string }>("SELECT item_id FROM job_results WHERE job_id = $1", [id]);
  const seen = new Set(existing.rows.map((row) => row.item_id));
  const cached = new Set<string>();
  let reason = job.browse_cursor?.reason ?? null;
  const reserve = async () => {
    remainingTime(job.deadline_at);
    if (!await reserveSearchCall(db, lease)) {
      remainingTime(job.deadline_at);
      throw new SearchStop("api_budget_exhausted");
    }
    try {
      await reserveQuota(job.account_id);
    } catch (error) {
      if (error instanceof EbayError && error.status === 429) {
        throw new SearchStop(error.message === "ebay_global_quota_reached" ? error.message : "ebay_account_quota_reached");
      }
      throw new SearchStop("ebay_quota_unavailable");
    }
    return remainingTime(job.deadline_at);
  };
  try {
    remainingTime(job.deadline_at);
    // Sales evidence belongs to a specific search window. Always fetch it live.
    if (!job.browse_cursor && !seen.size && !wantsHistory) {
      const candidates = await db.query<{ listing: components["schemas"]["Listing"]; observed: string }>(`
        SELECT listing_json - '_category' - '_leaf' AS listing, observed_at::text AS observed
        FROM marketplace_offers
        WHERE marketplace = $1 AND destination_zip = $2
          AND observed_at BETWEEN statement_timestamp() - interval '1 hour' AND statement_timestamp()
          AND (listing_json ->> '_leaf' = $3 OR listing_json ->> '_category' = $3)
          AND listing_json ->> 'currency' = $4
        ORDER BY CASE WHEN $5::boolean THEN row_number() OVER (
          PARTITION BY listing_json ->> '_leaf' ORDER BY observed_at DESC, item_id) END,
          observed_at DESC, item_id
        LIMIT 2000
      `, [search.marketplace, search.destination_zip, search.category_id, search.currency, search.balance_categories]);
      const matches = [];
      for (const { listing, observed } of candidates.rows) {
        const result = evaluateListing(listing, search);
        if (result.decision !== "verified_match") continue;
        matches.push({ result, observed });
        cached.add(listing.item_id);
        seen.add(listing.item_id);
        if (seen.size === search.candidate_depth) break;
      }
      remainingTime(job.deadline_at);
      if (matches.length && !await seedMatches(db, lease, matches)) return false;
    }
    if (seen.size >= search.candidate_depth && !job.browse_cursor) {
      return finishSearch(db, lease, "partial", "candidate_depth_reached");
    }
    let ebay: Provider;
    try {
      ebay = typeof source === "function" ? source() : source;
    } catch {
      throw new SearchStop("discovery_unavailable");
    }
    const { leafCategories, itemDetails } = ebay;
    if ((wantsHistory && !collect) || !leafCategories) {
      return finishSearch(db, lease, "failed", "search_mode_not_migrated");
    }
    let categories = job.browse_cursor?.categories;
    if (!categories && seen.size < search.candidate_depth) {
      const taxonomy = await providerRequest(job.deadline_at,
        () => leafCategories(search.marketplace, search.category_id, reserve), "discovery_unavailable");
      if (taxonomy.truncated) reason = "taxonomy_limit";
      categories = taxonomy.leaves.map((category) => ({ category, offset: 0 }));
      if (!await saveBrowseCursor(db, lease, { categories, reason })) return false;
    }
    while (categories?.length && seen.size < search.candidate_depth) {
      const cursor = categories.shift()!;
      const page = await providerRequest(job.deadline_at, () => ebay.searchCategory(market, {
        categoryId: cursor.category, limit: pageSize, offset: cursor.offset, currency: search.currency,
        minPrice: search.min_price, maxPrice: search.max_price, condition: search.item_condition,
        excludeSellers: search.exclude_sellers,
      }, reserve), "discovery_unavailable");
      const observedAt = new Date();
      const summaries = page.total === 0 && page.itemSummaries === undefined ? [] : page.itemSummaries;
      if (!Array.isArray(summaries) || summaries.length > pageSize) {
        throw new SearchStop("discovery_unavailable");
      }
      const more = !!page.next || (typeof page.total === "number" && page.total > cursor.offset + summaries.length);
      if (more && !summaries.length) throw new SearchStop("discovery_unavailable");
      for (const [index, raw] of summaries.entries()) {
        remainingTime(job.deadline_at);
        let result = evaluateBrowseListing(raw, search);
        if (!result) {
          reason ??= "discovery_unavailable";
          continue;
        }
        const refresh = cached.delete(result.listing.item_id);
        if (!refresh && seen.has(result.listing.item_id)) continue;
        let stop: SearchStop | undefined;
        if (itemDetails && result.decision !== "rejected" &&
            result.conditions.some(({ name, state }) => name !== "sales" && state === "unresolved") &&
            typeof raw.itemId === "string" && /^v1\|\d{9,15}\|\d{1,20}$/.test(raw.itemId)) {
          try {
            const details = await providerRequest(job.deadline_at, () => itemDetails(market, raw.itemId, reserve), "enrichment_unavailable");
            const enriched = details.itemId === raw.itemId && evaluateBrowseListing({
              ...raw, ...details,
              seller: { ...(raw.seller ?? {}), ...(details.seller ?? {}) },
              localizedAspects: [
                ...(Array.isArray(details.localizedAspects) ? details.localizedAspects : []),
                ...(Array.isArray(raw.localizedAspects) ? raw.localizedAspects : []),
              ],
            }, search);
            if (!enriched || enriched.listing.item_id !== result.listing.item_id) throw new SearchStop("enrichment_unavailable");
            result = enriched;
          } catch (error) {
            if (!(error instanceof SearchStop)) throw error;
            if (error.message === "enrichment_unavailable") reason ??= error.message;
            else stop = error;
          }
        }
        if (!stop && collect && wantsHistory && result.decision !== "rejected") {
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
        if (!await saveSearchResult(db, lease, result, observedAt, cursor.category, refresh)) return false;
        seen.add(result.listing.item_id);
        if (stop) throw stop;
        if (seen.size >= search.candidate_depth) {
          if (index + 1 < summaries.length || more || categories.length) reason = "candidate_depth_reached";
          break;
        }
      }
      if (more && summaries.length < pageSize) reason ??= "discovery_unavailable";
      else if (more) {
        cursor.offset += pageSize;
        if (cursor.offset >= 10000) reason ??= "browse_offset_limit";
        else if (search.balance_categories) categories.push(cursor);
        else categories.unshift(cursor);
      }
      if (!await saveBrowseCursor(db, lease, { categories, reason })) return false;
    }
    if (categories?.length && seen.size >= search.candidate_depth) reason = "candidate_depth_reached";
    remainingTime(job.deadline_at);
  } catch (error) {
    // Database failures leave the last durable cursor for scheduled recovery.
    if (!(error instanceof SearchStop)) throw error;
    reason = error.message;
  }
  const failed = !seen.size && ["discovery_unavailable", "ebay_rate_limited", "ebay_quota_unavailable"].includes(reason ?? "");
  return finishSearch(db, lease, failed ? "failed" : reason ? "partial" : "completed", reason);
}
