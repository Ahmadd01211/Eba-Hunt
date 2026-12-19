"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./WorkspaceIcon";
import type { ListingResult } from "@/lib/api-types";
import type { components } from "@/lib/api-types.generated";
import { downloadResultsCsv } from "@/lib/csv-export";

type Props = {
  title?: string;
  filters?: ReactNode;
  progress?: ReactNode;
  zip?: string;
  sample?: boolean;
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

function ProductOffers({ offers, searchId, identifier, savedPage, sample }: {
  sample?: boolean;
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
      if (response.status === 401) { setNotice("Your session has ended."); return; }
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

  return <section className="offers">
    <h3>Seller offers ({combined.size})</h3>
    {endpoint && !page?.cached && <button type="button" disabled={pending} onClick={() => void load()}>
      {pending ? "Checking offers" : "Find more offers on eBay"}
    </button>}
    {nextOffset !== null && <button type="button" disabled={pending} onClick={() => void load(nextOffset)}>
      Load more offers (up to 1 Browse call)
    </button>}
    {page?.fetched_at && <small>Checked on eBay <time dateTime={page.fetched_at}>{new Date(page.fetched_at).toLocaleString()}</time></small>}
    {!page?.fetched_at && savedPage?.saved_at && <small>Latest saved offer <time dateTime={savedPage.saved_at}>{new Date(savedPage.saved_at).toLocaleString()}</time></small>}
    {notice && <small role="status">{notice} {notice === "Your session has ended." && <a href="/login">Sign in again</a>}</small>}
    <ul>
      {[...combined.values()].map(({ listing, decision, conditions }) => <li key={listing.item_id}>
        {sample ? <strong>{listing.seller_username}</strong> :
          <a href={listing.url} target="_blank" rel="noreferrer">{listing.seller_username ?? `Item ${listing.item_id}`}</a>}
        <span>{priceLabel(listing)} · {shippingLabel(listing)}</span>
        <span>{feedback(listing)} · {delivery(listing)}</span>
        <span>{decisions[decision]}</span>
        {conditions.filter(condition => condition.state !== "pass").map(condition =>
          <small key={condition.name}>{reasonLabel(condition.reason)}</small>)}
      </li>)}
    </ul>
  </section>;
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

export function ResultTable({ results, title, zip, filters, progress, sample, searchId, relatedOffers = [], loadSavedOffers = true, searchHistory }: Props) {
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
  const more = useRef<HTMLDetailsElement>(null);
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
  function selectView(key: string) {
    setActiveView(key);
    if (more.current?.open) {
      more.current.open = false;
      more.current.querySelector("summary")?.focus();
    }
  }
  function viewButton(option: typeof views[number]) {
    return <button key={option.key} type="button" aria-pressed={view.key === option.key}
      aria-label={`${option.label} ${option.count}`} onClick={() => selectView(option.key)}>
      {option.key === "all" ? <>All<span className="wide-text"> products</span></> :
        option.key === "review" ? <><span className="wide-text">Needs review</span><span className="short-text">Review</span></> : option.label}
      <span className="view-count">{option.count}</span>
    </button>;
  }
  const productCount = views[0].count;
  return <div className="results-list">
    <div className="result-heading">
      <div>
        <h1>{title ?? "Search results"}</h1>
        <p>{productCount} product{productCount === 1 ? "" : "s"} from {results.length} listing{results.length === 1 ? "" : "s"}
          {zip && <span> · Shipping to {zip}</span>}
          {sample && <span> · Sample data</span>}
        </p>
      </div>
      <div className="result-actions">{filters}
        <button className="outline" type="button" disabled={!visibleResults.length}
          onClick={() => downloadResultsCsv(visibleResults, searchId)}><Icon name="download" />Export CSV</button>
      </div>
    </div>
    <div className="result-views" role="group" aria-label="Filter displayed results">
      {views.slice(0, 4).map(viewButton)}
      <details className="popup more-views" ref={more}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
        <summary className={views.indexOf(view) > 3 ? "selected" : ""}>More <Icon name="down" /></summary>
        <div>
          <span className="short-text">{viewButton(views[3])}</span>
          {views.slice(4).map(viewButton)}
          <button type="button" onClick={() => { more.current!.open = false; document.getElementById("results-sort")?.focus(); }}>Sort results</button>
        </div>
      </details>
    </div>
    <div className="results-toolbar">
      {progress}
      <label>Sort by<select id="results-sort" aria-label="Sort results" value={sortMode} onChange={event => setSortMode(event.target.value as SortMode)}>
        <option value="discovery">Discovery order</option>
        <option value="price-ascending">Price · low to high</option>
        <option value="price-descending">Price · high to low</option>
        {results.some(result => result.windows?.length) && <option value="sales-descending">Observed sales · high to low</option>}
      </select></label>
    </div>
    {views.indexOf(view) >= 3 && <p className="view-description" role="status"><strong>{view.label} ({view.count})</strong>
      {view.key === "new-products" && " · Matching catalog products not seen in earlier searches with the same settings."}
      {view.key === "new-offers" && " · New matching listings for products found in earlier searches with the same settings."}
      {view.key === "duplicates" && " · Check model, size and quantity before treating similar titles as the same product."}
    </p>}
    {visibleResults.length === 0 ? <div className="empty-results">
      <h2>No products in this view</h2>
      <button onClick={() => selectView("all")}>Show all products</button>
    </div> : <table aria-label="Listing comparison">
      <thead><tr>
        <th scope="col">Product</th><th scope="col">Item price</th><th scope="col">Seller</th>
        <th scope="col">Est. delivery</th><th scope="col">Status</th>
      </tr></thead>
      <tbody>
        {productGroups.flatMap(group => group.products).map(result => {
          const key = productKey(result);
          return <ProductRow key={key} result={result} offers={offers.get(key) ?? []}
            savedPage={savedPages[key]} searchId={searchId} sample={sample} />;
        })}
      </tbody>
    </table>}
    {searchHistory && <p className="catalog-note">{identified.length} of {results.length} listings have a catalog identifier</p>}
  </div>;
}

const decisions = { verified_match: "Match", unverified: "Needs review", rejected: "Excluded" };
type Listing = ListingResult["listing"];

function money(value: Listing["price"], currency: Listing["currency"]) {
  if (value == null || String(value).trim() === "" || !Number.isFinite(Number(value))) return null;
  const amount = Number(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "USD" ? "$" + amount : [currency, amount].filter(Boolean).join(" ");
}

function priceLabel(listing: Listing) {
  return money(listing.price, listing.currency) ?? "Price unavailable";
}

function shippingLabel(listing: Listing) {
  const cost = money(listing.shipping, listing.currency);
  if (!cost) return "Shipping unavailable";
  return Number(listing.shipping) === 0 ? "Free shipping" : "+ " + cost;
}

function feedback(listing: Listing) {
  return listing.seller_score == null ? "Feedback unavailable" : listing.seller_score.toLocaleString("en-US") + " feedback";
}

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
function delivery(listing: Listing) {
  const start = listing.estimated_delivery_start;
  const end = listing.estimated_delivery_end;
  if (!end || !Number.isFinite(Date.parse(end))) return "Unavailable";
  const last = dateFormat.format(new Date(end));
  if (!start || !Number.isFinite(Date.parse(start))) return "By " + last;
  if (start === end) return last;
  return dateFormat.format(new Date(start)) + "–" + (start.slice(0, 7) === end.slice(0, 7) ? Number(end.slice(8, 10)) : last);
}

function ProductRow({ result, offers, savedPage, searchId, sample }: {
  result: ListingResult;
  offers: ListingResult[];
  savedPage?: OfferPage;
  searchId?: string;
  sample?: boolean;
}) {
  const [expanded, toggle] = useState(false);
  const id = useId();
  const { listing, decision, conditions, windows } = result;
  const model = listing.attributes?.model;
  const key = productKey(result);
  const identifier = key.startsWith("epid:") ? key.slice(5) :
    key.startsWith("gtin:") ? "gtin-" + key.slice(5) : undefined;
  const total = new Set([...offers, ...(savedPage?.offers ?? [])].map(offer => offer.listing.item_id)).size;
  const evidence = evidenceLabel(result);
  const reasons = new Set(windows?.flatMap(window => window.reason_codes ?? []));
  return <>
    <tr className="product-row" onClick={() => toggle(!expanded)}>
      <td className="product-title">
        <button type="button" aria-expanded={expanded} aria-controls={expanded ? id : undefined}>{listing.title}</button>
        <small>{typeof model === "string" && <span>{model}</span>}
          <span className="offer-count">{total} {total === 1 ? "offer" : "offers"}</span>
        </small>
      </td>
      <td className="price"><strong>{priceLabel(listing)}</strong><small>{shippingLabel(listing)}</small></td>
      <td className="seller">{listing.seller_username ?? "Seller unavailable"}<small>{feedback(listing)}</small></td>
      <td className="delivery"><span className="short-text">Estimated arrival </span><span>{delivery(listing)}</span></td>
      <td className="decision"><span className={decision}><Icon name={decision} />{decisions[decision]}</span>
        <Icon name={expanded ? "down" : "next"} /></td>
    </tr>
    {expanded && <tr id={id}><td className="expanded" colSpan={5}>
      <div className="product-detail">
        <div>
          <h3>Listing details</h3>
          {sample ? <p>Sample item {listing.item_id}</p> :
            <a href={listing.url} target="_blank" rel="noreferrer">View item {listing.item_id} on eBay <Icon name="arrow" /></a>}
          <ListingSpecifications listing={listing} />
          {listing.brand && <small>Brand: {listing.brand}</small>}
          <small>Delivery is an estimate, not a guarantee.</small>
          <h3>Filter criteria</h3>
          {conditions.map(({ name, state, reason }) => <p key={name}>
            {reasonLabel(name)} · {state === "pass" ? "Pass" : state === "fail" ? "Excluded" : "Needs review"}
            <small>{reasonLabel(reason)}</small>
          </p>)}
          {!!windows?.length && <>
            <h3>Sales total coverage</h3>
            <p>{evidence.primary}</p>
            <small>{evidence.detail}</small>
            {windows.map(window => <small key={window.start}>
              Window / pages: {window.start.slice(0, 10)} to {window.end.slice(0, 10)} · {window.page_refs?.length ?? 0} page(s)
            </small>)}
            {[...reasons].map(reason => <small key={reason}>{reasonLabel(reason)}</small>)}
          </>}
        </div>
        <ProductOffers offers={offers} savedPage={savedPage} searchId={searchId} identifier={identifier} sample={sample} />
      </div>
    </td></tr>}
  </>;
}
