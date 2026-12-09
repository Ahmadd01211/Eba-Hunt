"use client";

import { useEffect, useState } from "react";
import type { ListingResult } from "@/lib/api-types";
import type { components } from "@/lib/api-types.generated";
import { downloadResultsCsv } from "@/lib/csv-export";

type Props = {
  results: ListingResult[];
  searchId?: string;
  relatedOffers?: ListingResult[];
  loadSavedOffers?: boolean;
  searchHistory?: components["schemas"]["SearchHistory"] | null;
};

type OfferPage = {
  offers: ListingResult[];
  has_more: boolean;
  cached: boolean;
  fetched_at?: string | null;
  saved_at?: string;
};

function catalogKey(result: ListingResult) {
  const key = result.listing.attributes?.product_key;
  return typeof key === "string" && /^(?:epid:[0-9]{1,20}|gtin:[0-9]{14})$/.test(key) ? key : undefined;
}

function productKey(result: ListingResult) {
  return catalogKey(result) ?? `listing:${result.listing.item_id}`;
}

function possibleDuplicates(results: ListingResult[]) {
  const byTitle = new Map<string, ListingResult[]>();
  for (const result of results) {
    const title = result.listing.title.trim().replace(/\s+/g, " ").toLowerCase();
    const group = byTitle.get(title) ?? [];
    group.push(result);
    byTitle.set(title, group);
  }
  return [...byTitle.values()].filter(group =>
    group.length > 1 && group.some(result => !catalogKey(result)),
  ).flat();
}

const comparisonFields = [
  ["model", "Model"], ["mpn", "Part number"], ["size", "Size"],
  ["pack size", "Pack size"], ["number in pack", "Number in pack"], ["unit quantity", "Quantity"],
] as const;

function ListingSpecifications({ listing }: { listing: ListingResult["listing"] }) {
  return comparisonFields.map(([key, label]) => {
    const value = listing.attributes?.[key];
    return typeof value === "string" && <small key={key} className="listing-meta">{label}: {value}</small>;
  });
}

function ProductOffers({ offers, searchId, identifier, savedPage }: {
  offers: ListingResult[];
  searchId?: string;
  identifier?: string;
  savedPage?: OfferPage;
}) {
  const [loaded, setLoaded] = useState<ListingResult[]>([]);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [lastPage, setLastPage] = useState<{ offset: number; data: OfferPage } | null>(null);
  const page = lastPage?.data ?? savedPage;
  const nextOffset = page?.has_more ? (lastPage?.offset ?? 0) + 50 : null;
  const endpoint = searchId && identifier ? `/api/searches/${searchId}/offers/${identifier}` : null;
  const combined = new Map([...(savedPage?.offers ?? []), ...offers].map(offer => [offer.listing.item_id, offer]));
  for (const offer of loaded) combined.set(offer.listing.item_id, offer);

  async function load(offset = 0) {
    if (!endpoint || pending) return;
    setPending(true);
    setNotice("");
    try {
      const response = await fetch(`${endpoint}?offset=${offset}`, { method: "POST", cache: "no-store" });
      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After"));
        setNotice(seconds > 0
          ? `Offer lookup limit reached. Try again in about ${Math.ceil(seconds / 60)} min.`
          : "Offer lookup limit reached. Try again later.");
        return;
      }
      if (!response.ok) throw new Error("offer lookup failed");
      const page: OfferPage = await response.json();
      setLoaded(previous => offset === 0 ? page.offers : [...previous, ...page.offers]);
      if (page.cached) {
        setLastPage({ offset, data: page });
        setNotice(`eBay returned ${page.offers.length} offers on this page.`);
      }
    } catch {
      setNotice("Could not load eBay offers. Try again shortly.");
    } finally {
      setPending(false);
    }
  }

  return <details>
    <summary>{combined.size} offers found</summary>
    {endpoint && !page?.cached && <button type="button" disabled={pending} onClick={() => void load()}>
      {pending ? "Checking offers" : "Find more offers on eBay"}
    </button>}
    {nextOffset !== null && <button type="button" disabled={pending} onClick={() => void load(nextOffset)}>
      Load more offers (up to 1 Browse call)
    </button>}
    {page?.fetched_at && <small>Checked on eBay <time dateTime={page.fetched_at}>{new Date(page.fetched_at).toLocaleString()}</time></small>}
    {!page?.fetched_at && savedPage?.saved_at && <small>Latest saved offer <time dateTime={savedPage.saved_at}>{new Date(savedPage.saved_at).toLocaleString()}</time></small>}
    {notice && <small role="status">{notice}</small>}
    <ul>
      {[...combined.values()].map(({ listing, decision, conditions }) => <li key={listing.item_id}>
        <a href={listing.url} target="_blank" rel="noreferrer">{listing.seller_username ?? `Item ${listing.item_id}`}</a>
        <small>{listing.price == null ? "Price unavailable" : `${listing.currency ?? ""} ${listing.price}`} ? {reasonLabel(decision)}</small>
        {listing.shipping != null && <small>Shipping {listing.currency} {listing.shipping}</small>}
        {listing.estimated_delivery_end && <small>Estimated arrival by {listing.estimated_delivery_end}</small>}
        {listing.seller_score != null && <small>Feedback {listing.seller_score}</small>}
        {conditions.filter(condition => condition.state !== "pass").map(condition =>
          <small key={condition.name}>{reasonLabel(condition.reason)}</small>)}
      </li>)}
    </ul>
  </details>;
}

function reasonLabel(code: string) {
  const labels: Record<string, string> = {
    pagination_unavailable: "Pagination unavailable",
    history_unavailable: "History unavailable",
    history_blocked: "History access blocked",
    history_rate_limited: "History rate limited",
    history_incomplete: "History incomplete",
    missing_estimated_delivery_start: "Estimated delivery start unavailable",
    missing_estimated_delivery_end: "Estimated delivery end unavailable",
    estimated_delivery_before_window: "Estimated delivery starts before the selected window",
    estimated_delivery_after_window: "Estimated delivery ends after the selected window",
    estimated_delivery_within_days: "Latest estimated arrival is within the selected day limit",
    estimated_delivery_more_than_days: "Latest estimated arrival is more than the selected day limit",
    estimated_delivery_not_more_than_days: "Latest estimated arrival is not more than the selected day limit",
  };
  return labels[code] ?? code.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function evidenceLabel(result: ListingResult) {
  const window = result.windows?.[0];
  if (!window || !window.trustworthy || window.observed_units === null || window.observed_units === undefined) {
    return { primary: "Unavailable", detail: "No trustworthy sales total is available." };
  }
  if (window.complete) return { primary: `${window.observed_units} units · complete window`, detail: "All pages in this window were verified." };
  return { primary: `At least ${window.observed_units} observed · incomplete total`, detail: "Incomplete total" };
}

type SortMode = "discovery" | "price-ascending" | "price-descending" | "sales-descending";

function sortGroup(results: ListingResult[], mode: SortMode) {
  if (mode === "discovery") return results;
  return results
    .map((result, index) => ({ result, index }))
    .sort((left, right) => {
      const value = (result: ListingResult) => {
        if (mode === "sales-descending") {
          const window = result.windows?.[0];
          return window?.trustworthy && window.observed_units != null ? window.observed_units : null;
        }
        const price = result.listing.price;
        if (typeof price === "number") return Number.isFinite(price) ? price : null;
        if (typeof price !== "string" || price.trim() === "") return null;
        const parsed = Number(price);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const leftValue = value(left.result);
      const rightValue = value(right.result);
      if (leftValue == null && rightValue == null) return left.index - right.index;
      if (leftValue == null) return 1;
      if (rightValue == null) return -1;
      const order = mode === "price-descending" || mode === "sales-descending" ? rightValue - leftValue : leftValue - rightValue;
      return order || left.index - right.index;
    })
    .map(({ result }) => result);
}

function ResultGroup({ title, results, offers, searchId, savedPages }: Props & {
  title: string;
  offers: Map<string, ListingResult[]>;
  savedPages: Record<string, OfferPage>;
}) {
  if (!results.length) return null;
  const showHistory = results.some(result => (result.windows?.length ?? 0) > 0);
  return <section className="result-group"><h3>{title}<span>{results.length}</span></h3><div className="table-scroll" tabIndex={0} role="region" aria-label={`${title} product table`}><table><thead><tr><th scope="col">Product</th><th scope="col">Filter decision</th>{showHistory && <th scope="col">Sales total coverage</th>}<th scope="col">Price</th><th scope="col">Estimated delivery</th><th scope="col">Evidence notes</th></tr></thead><tbody>{results.map((result) => {
    const key = productKey(result);
    const identifier = key.startsWith("epid:") ? key.slice(5)
      : key.startsWith("gtin:") ? `gtin-${key.slice(5)}` : undefined;
    const productOffers = offers.get(key) ?? [];
    const evidence = evidenceLabel(result);
    const reasons = [...new Set([
      ...(result.windows ?? []).flatMap((window) => window.reason_codes ?? []),
      ...(result.conditions ?? []).filter((condition) => condition.state === "unresolved").map((condition) => condition.name),
      ...(result.conditions ?? []).filter((condition) => condition.state !== "pass").map((condition) => condition.reason),
    ])];
    const decisionLabel = result.decision === "verified_match" ? "Verified match" : result.decision === "unverified" ? "Unverified" : "Rejected";
    const coverage = result.windows?.length
      ? result.windows.map((window) => `${window.start.slice(0, 10)} to ${window.end.slice(0, 10)} · ${window.page_refs?.length ?? 0} page(s)`).join("; ")
      : "No history window recorded";
    const delivery = result.listing.estimated_delivery_start && result.listing.estimated_delivery_end
      ? `${result.listing.estimated_delivery_start} to ${result.listing.estimated_delivery_end}`
      : "Unavailable";
    return <tr key={result.listing.item_id}><td><a href={result.listing.url} target="_blank" rel="noreferrer">{result.listing.title}</a><small>Item {result.listing.item_id}</small><ListingSpecifications listing={result.listing} />{result.listing.brand && <small className="listing-meta">Brand: {result.listing.brand}</small>}{result.listing.seller_username && <small className="listing-meta">Seller: {result.listing.seller_username}{result.listing.seller_score != null ? ` | Feedback ${result.listing.seller_score.toLocaleString()}` : ""}</small>}{(productOffers.length > 1 || (identifier && searchId)) && <ProductOffers key={`${searchId}:${key}`} offers={productOffers} searchId={searchId} identifier={identifier} savedPage={savedPages[key]} />}</td><td><span className={`decision decision-${result.decision}`}>{decisionLabel}</span></td>{showHistory && <td><strong>{evidence.primary}</strong><small>{evidence.detail}<br />Window / pages: {coverage}</small></td>}<td>{result.listing.price == null ? "—" : `${result.listing.currency ?? ""} ${result.listing.price}`}</td><td>{delivery}<small>eBay estimate; not guaranteed</small></td><td>{reasons.length ? <ul>{reasons.map((reason) => <li key={reason}>{reasonLabel(reason)}</li>)}</ul> : <span className="muted">No coverage issues reported</span>}</td></tr>;
  })}</tbody></table></div></section>;
}

export function ResultTable({ results, searchId, relatedOffers = [], loadSavedOffers = true, searchHistory }: Props) {
  const [batch, setBatch] = useState<{ id: string; products: Record<string, OfferPage> }>();
  const hasCatalogProducts = results.some(catalogKey);
  useEffect(() => {
    if (!searchId || !hasCatalogProducts || !loadSavedOffers) return;
    const abort = new AbortController();
    fetch(`/api/searches/${searchId}/offers`, { signal: abort.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then((body: { products: Record<string, OfferPage> } | null) => {
        if (body && !abort.signal.aborted) setBatch({ id: searchId, products: body.products });
      })
      .catch(() => {
        // Search results remain usable while the offer service recovers.
      });
    return () => abort.abort();
  }, [searchId, hasCatalogProducts, loadSavedOffers]);
  const savedPages = batch?.id === searchId ? batch?.products ?? {} : {};
  const [activeView, setActiveView] = useState("all");
  const [sortMode, setSortMode] = useState<SortMode>("discovery");
  const groups = [
    { title: "Verified matches", items: results.filter((result) => result.decision === "verified_match") },
    { title: "Needs review", items: results.filter((result) => result.decision === "unverified") },
    { title: "Does not match", items: results.filter((result) => result.decision === "rejected") },
  ];
  const identified = results.filter(catalogKey);
  const oldListings = new Set(searchHistory?.listing_ids);
  const oldProducts = new Set(searchHistory?.product_keys);
  for (const result of identified) {
    if (oldListings.has(result.listing.item_id)) oldProducts.add(productKey(result));
  }
  const matched = identified.filter(result => result.decision === "verified_match");
  const newProducts = matched.filter(result => !oldProducts.has(productKey(result)));
  const newOffers = matched.filter(result =>
    oldProducts.has(productKey(result)) && !oldListings.has(result.listing.item_id),
  );
  const duplicates = possibleDuplicates(results);
  const countProducts = (items: ListingResult[]) => new Set(items.map(productKey)).size;
  const views = [
    { key: "all", label: "All products", count: countProducts(results), groups },
    { key: "matches", label: "Matches", count: countProducts(groups[0].items), groups: [groups[0]] },
    { key: "review", label: "Needs review", count: countProducts(groups[1].items), groups: [groups[1]] },
    { key: "excluded", label: "Excluded", count: countProducts(groups[2].items), groups: [groups[2]] },
  ];
  if (searchHistory) {
    views.push(
      { key: "new-products", label: "New products", count: countProducts(newProducts), groups: [{ title: "New matching products", items: newProducts }] },
      { key: "new-offers", label: "New offers", count: newOffers.length, groups: [{ title: "New offers on known products", items: newOffers }] },
    );
  }
  if (duplicates.length) {
    views.push({ key: "duplicates", label: "Possible duplicates", count: countProducts(duplicates), groups: [{ title: "Similar listing titles", items: duplicates }] });
  }
  const view = views.find(option => option.key === activeView) ?? views[0];
  const sortedGroups = view.groups.map(group => ({ ...group, sorted: sortGroup(group.items, sortMode) }));
  const visibleResults = sortedGroups.flatMap(group => group.sorted);
  const offers = new Map<string, ListingResult[]>();
  for (const result of [...results, ...relatedOffers]) {
    const key = productKey(result);
    const group = offers.get(key) ?? [];
    if (!group.some(offer => offer.listing.item_id === result.listing.item_id)) {
      offers.set(key, [...group, result]);
    }
  }
  const displayed = new Set<string>();
  const productGroups = sortedGroups.map(group => {
    const cheapestFirst = sortGroup(group.items, "price-ascending");
    const representatives = new Map<string, ListingResult>();
    for (const result of cheapestFirst) {
      const key = productKey(result);
      if (!representatives.has(key)) representatives.set(key, result);
    }
    const products = [];
    for (const result of group.sorted) {
      const key = productKey(result);
      if (displayed.has(key)) continue;
      displayed.add(key);
      products.push(representatives.get(key) ?? result);
    }
    return { ...group, products };
  });
  if (!results.length) return <div className="empty-results"><span aria-hidden="true">⌕</span><h3>No product results yet</h3><p>Choose a category and start your search. Matching listings will appear here.</p></div>;
  return <div className="results-list">
    {searchHistory && <p className="reason-line">{identified.length} of {results.length} listings have a catalog identifier</p>}
    <div className="result-views" role="group" aria-label="Filter displayed results">
      {views.map(option => <button key={option.key} type="button" aria-pressed={view.key === option.key} onClick={() => setActiveView(option.key)}>
        {option.label}<span>{option.count}</span>
      </button>)}
    </div>
    {view.key === "new-products" && <p>Matching catalog products you haven't seen in earlier searches with the same settings.</p>}
    {view.key === "new-offers" && <p>Matching listings you haven't seen before for products from earlier searches with the same settings.</p>}
    {view.key === "duplicates" && <p>Compare these listings with similar titles. Check the model, size, and pack quantity before treating them as the same product.</p>}
    <div className="results-toolbar"><div className="results-sort"><label htmlFor="results-sort">Sort results</label><select id="results-sort" value={sortMode} onChange={(event) => setSortMode(event.target.value as SortMode)}>
      <option value="discovery">Recommended · discovery order</option>
      <option value="price-ascending">Price · low to high</option>
      <option value="price-descending">Price · high to low</option>
      {results.some(result=>(result.windows?.length ?? 0)>0) && <option value="sales-descending">Observed sales · high to low</option>}
    </select></div><button className="button button-secondary export-button" type="button" onClick={() => downloadResultsCsv(visibleResults, searchId)}>Export CSV</button></div>
    {visibleResults.length === 0 && <div className="empty-results"><h3>No products in this view</h3><p>Choose All products to see the rest of your results.</p></div>}
    {productGroups.map((group) => <ResultGroup key={group.title} title={group.title} results={group.products} offers={offers} searchId={searchId} savedPages={savedPages} />)}
  </div>;
}
