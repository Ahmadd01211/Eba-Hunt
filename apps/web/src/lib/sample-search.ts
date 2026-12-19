import type { CategoryNode, JobView, ListingResult, SearchRequest } from "./api-types";
import { evaluateListing } from "./browse-result";

// This module is loaded only for the opt-in sample workspace. It never calls a provider.
export const sampleCategories: CategoryNode[] = [
  { category: { categoryId: "31388", categoryName: "Digital cameras" }, leafCategoryTreeNode: true },
  { category: { categoryId: "3323", categoryName: "Camera lenses" }, leafCategoryTreeNode: true },
];

const cameras = [
  ["Fujifilm X-T30 II", "Silver body", 689, 0, "photo_lane", 3840, 5, 3],
  ["Canon EOS M50 Mark II", "15–45 mm kit", 429.95, 8, "camerashop", 1246, 4, 2],
  ["Sony Alpha a6400", "Black body", 594.5, 0, "optic_goods", 2061, 6, 4],
  ["Nikon Z fc", "Silver body", 719, 5.99, "filmroom", 680, 3, 2],
  ["Olympus OM-D E-M10 IV", "14–42 mm kit", 389, 0, "shutter_co", 521, null, 1],
  ["Panasonic Lumix GX85", "Black body", 350, 10, "still_store", 68, 4, 2],
] as const;
const lenses = [
  ["Nikon NIKKOR Z 40mm", "f/2 · Z mount", 199, 0, "filmroom", 680, 4, 2],
  ["Sony FE 50mm", "f/1.8 · E mount", 145, 5, "optic_goods", 2061, 6, 3],
  ["Canon RF 35mm", "f/1.8 · RF mount", 349, 0, "photo_lane", 3840, 5, 2],
] as const;

const storageKey = "hunt.sample.job";
let latest: JobView | undefined;

export function readSample(id: string): JobView | undefined {
  if (latest?.id === id) return latest;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    return saved?.id === id && Array.isArray(saved.results) ? saved : undefined;
  } catch {
    return undefined;
  }
}

export function createSample(input: SearchRequest): JobView {
  const search = {
    ...input,
    min_price: input.min_price == null ? null : String(input.min_price),
    max_price: input.max_price == null ? null : String(input.max_price),
    include_brands: input.include_brands ?? [], exclude_brands: input.exclude_brands ?? [],
    include_sellers: input.include_sellers ?? [], exclude_sellers: input.exclude_sellers ?? [],
  };
  const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const candidates: ListingResult[] = [];
  const catalog = input.category_id === "3323" ? lenses : cameras;
  catalog.forEach(([title, model, base, freight, seller, score, days, count], index) => {
    for (let offer = 0; offer < count; offer++) {
      const price = base + 15 * offer;
      const condition = index < 2 && offer === count - 1 ? "new" : "used";
      if ((input.min_price !== null && price < Number(input.min_price)) ||
          (input.max_price !== null && price > Number(input.max_price)) ||
          (input.item_condition !== "any" && input.item_condition !== condition)) continue;
      const id = String((catalog === lenses ? 992000000 : 991000000) + index * 100);
      const itemId = String(Number(id) + offer);
      candidates.push(evaluateListing({
        item_id: itemId, title, url: "https://example.invalid/sample/" + itemId,
        price: price.toFixed(2), shipping: freight.toFixed(2), currency: "USD",
        attributes: { model, product_key: "epid:" + id, condition_id: condition === "new" ? "1000" : "3000" },
        brand: title.split(" ")[0], seller_username: offer ? ["pixel_usa", "aperture_co", "lenshouse"][offer - 1] : seller,
        seller_score: score + offer * 5,
        estimated_delivery_start: days ? date(days - 1) : null,
        estimated_delivery_end: days ? date(days) : null,
      }, search));
    }
  });
  const results = candidates.slice(0, input.candidate_depth);
  const truncated = candidates.length > results.length;
  const count = (decision: ListingResult["decision"]) => results.filter(row => row.decision === decision).length;
  latest = {
    id: crypto.randomUUID(), state: truncated ? "partial" : "completed",
    budget_used: 0, truncated, reason_codes: truncated ? ["candidate_depth_reached"] : [],
    progress: { discovered: results.length, evaluated: results.length, matched: count("verified_match"),
      rejected: count("rejected"), unverified: count("unverified") },
    results, search_history: null,
  };
  try { sessionStorage.setItem(storageKey, JSON.stringify(latest)); } catch { /* Private browsing. */ }
  return latest;
}
