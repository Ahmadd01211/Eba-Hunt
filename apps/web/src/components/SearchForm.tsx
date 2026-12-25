"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CategoryPicker } from "./CategoryPicker";
import { Icon } from "./WorkspaceIcon";
import { ApiError, createSearch, getCategories } from "@/lib/api";
import type { CategoryNode, JobView, SearchRequest } from "@/lib/api-types";
import { saveSearchPreset, type SearchPresetValues } from "@/lib/search-presets";

const redisMessages = new Map([
  ["category_redis_dns", "Hunt couldn’t resolve the Redis hostname."],
  ["category_redis_refused", "The Redis server refused the connection."],
  ["category_redis_timeout", "The Redis connection timed out."],
  ["category_redis_url_invalid", "The server’s Redis URL is invalid."],
  ["category_redis_auth", "Redis rejected Hunt’s credentials."],
  ["category_redis_permissions", "Hunt needs permission to update Redis request limits."],
  ["category_redis_limit", "Redis has reached its usage limit."],
  ["category_redis_tls", "Hunt couldn’t establish a secure Redis connection."],
  ["category_redis_connection", "Hunt couldn’t connect to Redis."],
  ["category_redis_command", "Redis couldn’t update the eBay request counters."],
]);

const defaults = {
  itemCondition: "any", sellerScoreOperator: "gte", balanceCategories: "false",
  minimumSellerScore: "", brandFilter: "any", sellerInclusions: "", brandInclusions: "",
  brandExclusions: "", marketplace: "EBAY_US", categoryId: "", categoryName: "",
  zip: "10001", currency: "USD", depth: "25", calls: "50", sellerExclusions: "",
  minPrice: "", maxPrice: "", days: "30", minSales: "", maxSales: "",
  deliveryDays: "", deliveryOperator: "lte",
};

type SearchFormProps = {
  onCreated: (job: JobView, values: SearchPresetValues) => void;
  initial?: SearchPresetValues;
  onClose?: () => void;
  accountId?: string;
  sample?: boolean;
};

function list(value: string) {
  return value.split(",").map(name => name.trim()).filter(Boolean);
}

export function activeFilters(v?: SearchPresetValues) {
  if (!v) return 0;
  return [v.minPrice || v.maxPrice, v.itemCondition && v.itemCondition !== "any",
    v.brandFilter && v.brandFilter !== "any", v.minimumSellerScore, v.deliveryDays,
    v.sellerInclusions, v.sellerExclusions, v.brandInclusions, v.brandExclusions,
    v.balanceCategories === "true"].filter(Boolean).length;
}

export function SearchForm({ onCreated, initial, onClose, accountId, sample = false }: SearchFormProps) {
  const [v, set] = useState({ ...defaults, ...initial });
  const [categories, setCategories] = useState<CategoryNode[]>([]);
  const [categoryAttempt, retry] = useState(0);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [categoryError, setCategoryError] = useState("");
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string }>();
  const [submitting, setSubmitting] = useState(false);
  const [showSave, setShowSave] = useState(false);
  const [presetName, setPresetName] = useState("");
  const [notice, setNotice] = useState("");
  const advanced = useRef<HTMLDetailsElement>(null);
  const balanced = v.balanceCategories === "true";

  useEffect(() => {
    let active = true;
    getCategories("EBAY_US", sample).then(result => {
      if (!active) return;
      setCategories(result);
      setCategoryError(result.length ? "" : "No categories available. Try again shortly.");
    }).catch((caught: unknown) => {
      if (!active) return;
      if (caught instanceof ApiError && caught.status === 401) setExpired(true);
      else if (caught instanceof ApiError && caught.status === 429)
        setCategoryError("The eBay request allowance has been reached. Try again later.");
      else if (caught instanceof ApiError && caught.message === "category_provider_unconfigured")
        setCategoryError("Category search is missing its server configuration.");
      else if (caught instanceof ApiError && redisMessages.has(caught.message))
        setCategoryError(redisMessages.get(caught.message)!);
      else if (caught instanceof ApiError && caught.message === "category_provider_timeout")
        setCategoryError("eBay took too long to respond. Try again shortly.");
      else if (caught instanceof ApiError && caught.message === "category_network_unavailable")
        setCategoryError("Hunt couldn’t reach eBay. Try again shortly.");
      else if (caught instanceof ApiError && ["category_response_invalid", "category_tree_invalid"].includes(caught.message))
        setCategoryError("eBay returned an unreadable category list. Try again shortly.");
      else if (caught instanceof ApiError && caught.message === "category_provider_unavailable")
        setCategoryError("eBay couldn’t fulfill the category request. Check the eBay integration.");
      else setCategoryError("Categories could not be loaded. Try again shortly.");
    });
    return () => { active = false; };
  }, [categoryAttempt, sample]);

  function update(patch: Partial<typeof defaults>) {
    set(old => ({ ...old, ...patch }));
    setNotice("");
    setError(undefined);
  }

  function field(key: keyof typeof defaults) {
    return {
      name: key, value: v[key], onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        update({ [key]: event.target.value }),
      "aria-invalid": error?.field === key || undefined,
      "aria-describedby": error?.field === key ? "filter-error" : undefined,
    };
  }

  function reset() {
    update(defaults);
    setPickerVersion(old => old + 1);
    setShowSave(false);
    setPresetName("");
    if (advanced.current) advanced.current.open = false;
  }

  function validate() {
    if (!v.categoryId) return { field: "categoryId", message: "Choose a category." };
    if (v.minPrice && v.maxPrice && Number(v.minPrice) > Number(v.maxPrice))
      return { field: "minPrice", message: "Minimum price must be less than or equal to maximum price." };
    if (v.deliveryDays && (!/^\d{1,3}$/.test(v.deliveryDays) || Number(v.deliveryDays) > 365))
      return { field: "deliveryDays", message: "Delivery days must be between 0 and 365." };
    for (const key of ["sellerInclusions", "sellerExclusions", "brandInclusions", "brandExclusions"] as const) {
      const names = list(v[key]);
      const seller = key.startsWith("seller");
      const label = seller ? "Seller IDs" : "Brand names";
      const limit = seller ? 250 : 100;
      if (names.length > limit) return { field: key, message: `Use up to ${limit} ${label.toLowerCase()}.` };
      if (new Set(names.map(name => name.toLowerCase())).size !== names.length)
        return { field: key, message: label + " must be unique." };
      if (seller && names.some(name => name.length > 100 || /[\s|{},]/.test(name)))
        return { field: key, message: "Seller IDs cannot contain spaces or filter separators." };
      if (!seller && names.some(name => Array.from(name).length > 200))
        return { field: key, message: "Use up to 200 characters per brand." };
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = validate();
    setError(problem);
    if (problem) {
      const input = event.currentTarget.querySelector<HTMLElement>(problem.field === "categoryId"
        ? ".category-picker select:invalid, .category-picker select:disabled" : `[name="${problem.field}"]`);
      if (input?.closest("details") && advanced.current) advanced.current.open = true;
      input?.focus();
      return;
    }
    const request: SearchRequest = {
      include_sellers: list(v.sellerInclusions), exclude_sellers: list(v.sellerExclusions),
      include_brands: list(v.brandInclusions), exclude_brands: list(v.brandExclusions),
      seller_score_operator: v.sellerScoreOperator as SearchRequest["seller_score_operator"],
      minimum_seller_score: v.minimumSellerScore === "" ? null : Number(v.minimumSellerScore),
      brand_filter: v.brandFilter as SearchRequest["brand_filter"],
      item_condition: v.itemCondition as SearchRequest["item_condition"],
      balance_categories: balanced, marketplace: "EBAY_US", currency: "USD",
      category_id: v.categoryId, destination_zip: v.zip.trim(),
      candidate_depth: Number(v.depth), max_api_calls: Number(v.calls),
      min_price: v.minPrice === "" ? null : Number(v.minPrice),
      max_price: v.maxPrice === "" ? null : Number(v.maxPrice),
      delivery_days: v.deliveryDays === "" ? null : Number(v.deliveryDays),
      delivery_operator: v.deliveryDays === "" ? null : v.deliveryOperator as "gt" | "lte",
      sales_windows: [{ days: 30, minimum: null, maximum: null }],
    };
    setSubmitting(true);
    try {
      onCreated(await createSearch(request, crypto.randomUUID(), sample), v);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) setExpired(true);
      else setError({ message: caught instanceof ApiError ? caught.message : "Could not start the search. Check your connection and try again." });
    } finally { setSubmitting(false); }
  }

  function save() {
    if (!saveSearchPreset(presetName, v, undefined, accountId)) {
      setNotice("Could not save. Check the name, available storage and 20-search limit.");
      return;
    }
    setShowSave(false);
    setPresetName("");
    setNotice("Saved on this device.");
  }

  return <form className="search-form" onSubmit={submit} aria-label="Search settings">
    <div className="filter-heading">
      <h2>Filters</h2>
      <button type="button" onClick={reset}>Reset</button>
      {onClose && <button type="button" className="mobile-only" aria-label="Close filters" onClick={onClose}><Icon name="close" /></button>}
    </div>
    <div className="form-grid">
      <CategoryPicker key={pickerVersion} allowParent={balanced} nodes={categories} value={v.categoryId}
        unavailable={!!categoryError || expired} invalid={error?.field === "categoryId"}
        onChange={(categoryId, categoryName = "") => update({ categoryId, categoryName })} />
      {categoryError && <div role="alert" className="form-error">{categoryError}{" "}
        <button type="button" onClick={() => retry(value => value + 1)}>Retry categories</button>
      </div>}
      <div className="pair">
        <label>Min price<span className="money"><input {...field("minPrice")} type="number" min="0" step="0.01" placeholder="Any" /></span></label>
        <label>Max price<span className="money"><input {...field("maxPrice")} type="number" min="0" step="0.01" placeholder="Any" /></span></label>
      </div>
      <div className="pair">
        <label>Ship to ZIP<input {...field("zip")} required maxLength={20} autoComplete="postal-code" /></label>
        <label>Condition<select {...field("itemCondition")}>
          <option value="any">Any</option><option value="new">New</option><option value="used">Used</option>
        </select></label>
      </div>
      <label>Brand<select {...field("brandFilter")}>
        <option value="any">Any brand</option><option value="branded">Branded</option><option value="unbranded">Unbranded</option>
      </select></label>
      <fieldset><legend>Seller feedback</legend><div className="pair">
        <select aria-label="Seller score condition" {...field("sellerScoreOperator")}>
          <option value="gte">At least</option><option value="lte">At most</option><option value="gt">More than</option><option value="lt">Less than</option>
        </select>
        <input aria-label="Seller feedback score" type="number" min="0" step="1" placeholder="Any" {...field("minimumSellerScore")} />
      </div></fieldset>
      <fieldset><legend>Delivery</legend><div className="pair">
        <select aria-label="Delivery days comparison" {...field("deliveryOperator")}>
          <option value="lte">Within</option><option value="gt">More than</option>
        </select>
        <input aria-label="Estimated delivery days" type="number" min="0" max="365" step="1" placeholder="Any days" {...field("deliveryDays")} />
      </div></fieldset>
      <details className="advanced-options" ref={advanced}><summary>Advanced filters <Icon name="down" /></summary>
        <div className="form-grid">
          <label className="balance"><input type="checkbox" checked={balanced} onChange={e => {
            update({ balanceCategories: String(e.target.checked), categoryId: "", categoryName: "" });
            setPickerVersion(old => old + 1);
          }} />Search across subcategories</label>
          <p>Enable this to select a broader category. Separate seller IDs and brand names with commas.</p>
          <label>Include eBay sellers<input {...field("sellerInclusions")} /></label>
          <label>Exclude eBay sellers<input {...field("sellerExclusions")} maxLength={25500} /></label>
          <label>Include brands<input {...field("brandInclusions")} /></label>
          <label>Exclude brands<input {...field("brandExclusions")} /></label>
          <div className="pair">
            <label>Candidate limit<input type="number" min="1" max="2147483647" required {...field("depth")} /></label>
            <label>API call budget<input type="number" min="1" max="2147483647" required {...field("calls")} /></label>
          </div>
          <label>Marketplace<input value="United States (eBay US)" readOnly /></label>
          <label>Currency<input value="USD" readOnly /></label>
        </div>
      </details>
    </div>
    <div className="form-actions">
      {expired && <div role="alert" className="form-error">Your session has ended. <a href="/login">Sign in again</a></div>}
      {error && <p className="form-error" id="filter-error" role="alert">{error.message}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className="primary" type="submit" disabled={submitting || expired}><Icon name="search" />{submitting ? "Starting…" : "Search listings"}</button>
      {showSave ? <div className="save-controls">
        <label>Search name<input autoFocus value={presetName} maxLength={40} onChange={e => setPresetName(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(); } }} /></label>
        <div className="pair">
          <button type="button" onClick={() => setShowSave(false)}>Cancel</button>
          <button type="button" className="outline" onClick={save} disabled={!presetName.trim()}>Save</button>
        </div>
      </div> : <button type="button" onClick={() => { setShowSave(true); setNotice(""); }}><Icon name="save" />Save search</button>}
    </div>
  </form>;
}
