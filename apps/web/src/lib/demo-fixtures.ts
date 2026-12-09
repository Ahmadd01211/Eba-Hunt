import type { CategoryNode, JobView } from "./api-types";

export const demoCategories: CategoryNode[] = [
  { category: { categoryId: "11450", categoryName: "Collectibles" }, leafCategoryTreeNode: true },
];

export const demoSearchJob: JobView = {
  id: "c9f3c214-8200-4f23-a274-66e07e4c4701",
  state: "completed",
  budget_used: 3,
  truncated: false,
  reason_codes: ["demo_fixture_data"],
  search_history: { product_keys: [], listing_ids: [] },
  progress: { discovered: 2, evaluated: 2, matched: 1, rejected: 0, unverified: 1 },
  results: [
    {
      listing: {
        item_id: "990000001",
        title: "Demo collectible figure — partial history example",
        url: "https://example.invalid/demo-listing/partial-history",
        price: "12.50",
        shipping: "0.00",
        attributes: { product_key: "epid:990000001" },
        currency: "USD",
      brand: null, seller_score: null, seller_username: null,
      estimated_delivery_start: "2026-12-03",
      estimated_delivery_end: "2026-12-07",
      },
      conditions: [{ name: "sales_minimum", state: "pass", reason: "fixture lower bound meets the sample minimum" }],
      decision: "verified_match",
      windows: [{
        start: "2026-11-17T00:00:00Z",
        end: "2026-11-24T00:00:00Z",
        observed_units: 27,
        complete: false,
        trustworthy: true,
        page_refs: ["demo-page-1"],
        reason_codes: ["pagination_unavailable"],
      }],
    },
    {
      listing: {
        item_id: "990000002",
        title: "Demo collectible figure — unavailable history example",
        url: "https://example.invalid/demo-listing/unavailable-history",
        price: null,
        shipping: null,
        currency: null,
      brand: null, seller_score: null, seller_username: null,
      estimated_delivery_start: null,
      estimated_delivery_end: null,
      },
      conditions: [{ name: "sales_minimum", state: "unresolved", reason: "fixture history is unavailable" }],
      decision: "unverified",
      windows: [{
        start: "2026-11-17T00:00:00Z",
        end: "2026-11-24T00:00:00Z",
        observed_units: null,
        complete: false,
        trustworthy: false,
        page_refs: [],
        reason_codes: ["history_unavailable"],
      }],
    },
  ],
};

export function demoModeEnabled(environment: Record<string, string | undefined> = process.env): boolean {
  return environment.HUNT_DEMO_MODE === "true";
}
