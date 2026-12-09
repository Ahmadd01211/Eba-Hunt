"use client";

import { useEffect, useState, type FormEvent } from "react";

import { CategoryPicker } from "./CategoryPicker";
import { ApiError, createSearch, getCategories } from "@/lib/api";
import type { CategoryNode, JobView, SearchRequest } from "@/lib/api-types";
import { deleteSearchPreset, readSearchPresets, saveSearchPreset, type SearchPreset } from "@/lib/search-presets";

type SearchFormProps = { onCreated: (job: JobView) => void };

export function SearchForm({ onCreated }: SearchFormProps) {
  const marketplace = "EBAY_US";
  const [sellerScoreOperator, setSellerScoreOperator] = useState<"gte" | "lte" | "gt" | "lt">("gte");
  const [minimumSellerScore, setMinimumSellerScore] = useState("");
  const [itemCondition, setItemCondition] = useState<"any" | "new" | "used">("any");
  const [brandFilter, setBrandFilter] = useState<"any" | "branded" | "unbranded">("any");
  const [balanceCategories, setBalanceCategories] = useState(false);
  const [categoryAttempt, setCategoryAttempt] = useState(0);
  const [categoryId, setCategoryId] = useState("");
  const [zip, setZip] = useState("10001");
  const currency = "USD";
  const [depth, setDepth] = useState("25");
  const [calls, setCalls] = useState("50");
  const [sellerInclusions, setSellerInclusions] = useState("");
  const [brandInclusions, setBrandInclusions] = useState("");
  const [brandExclusions, setBrandExclusions] = useState("");
  const [sellerExclusions, setSellerExclusions] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [days, setDays] = useState("30");
  const [minSales, setMinSales] = useState("");
  const [maxSales, setMaxSales] = useState("");
  const [deliveryDays, setDeliveryDays] = useState("");
  const [deliveryOperator, setDeliveryOperator] = useState<"gt" | "lte">("lte");
  const [categories, setCategories] = useState<CategoryNode[]>([]);
  const [presets, setPresets] = useState<SearchPreset[]>([]);
  const [presetName, setPresetName] = useState("");
  const [selectedPreset, setSelectedPreset] = useState("");
  const [presetMessage, setPresetMessage] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => setPresets(readSearchPresets()), []);

  useEffect(() => {
    let active = true;
    getCategories(marketplace).then((result) => {
      if (active) { setCategories(result); setCategoryError(""); }
    }).catch((error: unknown) => {
      if (!active) return;
      if (error instanceof ApiError && error.status === 401) {
        setCategoryError("Your session has ended. Reload this page to sign in again.");
      } else if (error instanceof ApiError && error.status === 429) {
        setCategoryError("The eBay request allowance has been reached. Try again later.");
      } else if (error instanceof ApiError && error.message === "category_provider_unconfigured") {
        setCategoryError("Category search is missing its server configuration.");
      } else {
        setCategoryError("Categories could not be loaded. Try again shortly.");
      }
    });
    return () => { active = false; };
  }, [marketplace, categoryAttempt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const minPriceValue = minPrice === "" ? null : Number(minPrice);
    const maxPriceValue = maxPrice === "" ? null : Number(maxPrice);
    if (minPriceValue !== null && maxPriceValue !== null && minPriceValue > maxPriceValue) {
      setError("Minimum price must be less than or equal to maximum price."); return;
    }
    if (!categoryId) { setError("Choose a category."); return; }
    if (deliveryDays !== "" && (!/^\d{1,3}$/.test(deliveryDays) || Number(deliveryDays) > 365)) {
      setError("Delivery days must be between 0 and 365."); return;
    }
    const excludeSellers = sellerExclusions.split(",").map((seller) => seller.trim()).filter(Boolean);
    if (excludeSellers.length > 250) { setError("You can exclude up to 250 sellers."); return; }
    if (new Set(excludeSellers.map((seller) => seller.toLowerCase())).size !== excludeSellers.length) { setError("Seller IDs must be unique."); return; }
    if (excludeSellers.some((seller) => seller.length > 100 || /[\s|{},]/.test(seller))) {
      setError("Seller IDs cannot contain spaces or filter separators."); return;
    }
    const request: SearchRequest = {
      include_sellers: sellerInclusions.split(",").map(x=>x.trim()).filter(Boolean),
      include_brands: brandInclusions.split(",").map(x=>x.trim()).filter(Boolean),
      exclude_brands: brandExclusions.split(",").map(x=>x.trim()).filter(Boolean),
      seller_score_operator: sellerScoreOperator,
      minimum_seller_score: minimumSellerScore === "" ? null : Number(minimumSellerScore), brand_filter: brandFilter,
      item_condition: itemCondition,
      balance_categories: balanceCategories,
      marketplace, category_id: categoryId.trim(), destination_zip: zip.trim(),
      candidate_depth: Number(depth), max_api_calls: Number(calls), currency, exclude_sellers: excludeSellers,
      min_price: minPriceValue, max_price: maxPriceValue,
      delivery_days: deliveryDays === "" ? null : Number(deliveryDays),
      delivery_operator: deliveryDays === "" ? null : deliveryOperator,
      sales_windows: [{ days: 30, minimum: null, maximum: null }],
    };
    setSubmitting(true);
    try {
      onCreated(await createSearch(request, crypto.randomUUID()));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not start the search. Check your connection and try again.");
    } finally { setSubmitting(false); }
  }

  function currentPresetValues() {
    return { itemCondition, sellerScoreOperator, balanceCategories: String(balanceCategories), minimumSellerScore, brandFilter, sellerInclusions, brandInclusions, brandExclusions, marketplace, categoryId, zip, currency, depth, calls, sellerExclusions, minPrice, maxPrice, days, minSales, maxSales, deliveryDays, deliveryOperator };
  }

  function savePreset() {
    const saved = saveSearchPreset(presetName, currentPresetValues());
    if (!saved) { setPresetMessage("Could not save this search. Check the name or remove an old saved search."); return; }
    setPresets(saved);
    const savedName = presetName.trim();
    setSelectedPreset(savedName);
    setPresetMessage("Saved on this device.");
  }

  function loadPreset() {
    const preset = presets.find((entry) => entry.name === selectedPreset);
    if (!preset) return;
    const values = preset.values;
    if (values.marketplace !== "EBAY_US") { setPresetMessage("This preset belongs to another marketplace. Choose a US category."); return; }
    setBalanceCategories(values.balanceCategories === "true");
    setSellerScoreOperator((values.sellerScoreOperator ?? "gte") as typeof sellerScoreOperator);
    setMinimumSellerScore(values.minimumSellerScore ?? "");
    setItemCondition(values.itemCondition === "new" || values.itemCondition === "used" ? values.itemCondition : "any");
    setBrandFilter((values.brandFilter ?? "any") as "any" | "branded" | "unbranded");
    setSellerInclusions(values.sellerInclusions ?? "");
    setBrandInclusions(values.brandInclusions ?? "");
    setBrandExclusions(values.brandExclusions ?? "");
    setCategoryId(values.categoryId);
    setZip(values.zip);

    setDepth(values.depth);
    setCalls(values.calls);
    setSellerExclusions(values.sellerExclusions);
    setMinPrice(values.minPrice);
    setMaxPrice(values.maxPrice);
    setDays(values.days);
    setMinSales(values.minSales);
    setMaxSales(values.maxSales);
    setDeliveryDays(values.deliveryDays);
    setDeliveryOperator(values.deliveryOperator as "gt" | "lte");
    setPresetMessage(`Loaded ${preset.name}.`);
  }

  function removePreset() {
    if (!selectedPreset) return;
    const remaining = deleteSearchPreset(selectedPreset);
    setPresets(remaining);
    setSelectedPreset("");
    setPresetMessage("Saved search deleted.");
  }


  return (
    <form className="search-form" onSubmit={submit} aria-label="Search settings">
      <div className="form-intro"><div><p className="eyebrow">SEARCH SETTINGS</p><h2>Find products on eBay US</h2></div><span className="safe-note">US marketplace &middot; USD</span></div>

      <div className="form-grid">
        <div className="category-field"><CategoryPicker key={String(balanceCategories)} allowParent={balanceCategories} nodes={categories} value={categoryId} onChange={setCategoryId} />{categoryError && <span role="alert" className="field-note">{categoryError}<button type="button" onClick={() => setCategoryAttempt(value => value + 1)}>Retry categories</button></span>}</div>
        <label>Minimum item price<input type="number" min="0" step="0.01" value={minPrice} onChange={(event) => setMinPrice(event.target.value)} placeholder="Any" /></label>
        <label>Maximum item price<input type="number" min="0" step="0.01" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} placeholder="Any" /></label>
        <label>Ship-to postal / ZIP code<input value={zip} onChange={(event) => setZip(event.target.value)} required maxLength={20} /></label>
        <label>Item condition
          <select value={itemCondition} onChange={(event) => setItemCondition(event.target.value as typeof itemCondition)}>
            <option value="any">Any condition</option>
            <option value="new">Brand new</option>
            <option value="used">Used</option>
          </select>
        </label>
        <label>Brand<select value={brandFilter} onChange={(event) => setBrandFilter(event.target.value as typeof brandFilter)}><option value="any">Any brand status</option><option value="branded">Branded</option><option value="unbranded">Unbranded</option></select></label>
        <fieldset className="comparison-field"><legend>Seller feedback score</legend><div className="filter-pair"><select aria-label="Seller score condition" value={sellerScoreOperator} onChange={event=>setSellerScoreOperator(event.target.value as typeof sellerScoreOperator)}><option value="gte">At least (&ge;)</option><option value="lte">At most (&le;)</option><option value="gt">More than (&gt;)</option><option value="lt">Less than (&lt;)</option></select><input aria-label="Seller feedback score" type="number" min="0" step="1" value={minimumSellerScore} onChange={event=>setMinimumSellerScore(event.target.value)} placeholder="Any score" /></div><span className="field-note">Number of seller feedback ratings.</span></fieldset>
        <fieldset className="comparison-field"><legend>Estimated delivery</legend><div className="filter-pair"><select aria-label="Delivery days comparison" value={deliveryOperator} onChange={event=>setDeliveryOperator(event.target.value as "gt" | "lte")}><option value="lte">Within (&le;)</option><option value="gt">More than (&gt;)</option></select><input aria-label="Estimated delivery days" type="number" min="0" max="365" step="1" value={deliveryDays} onChange={event=>setDeliveryDays(event.target.value)} placeholder="Any days" /></div><span className="field-note">Days from today, based on eBay's latest arrival estimate.</span></fieldset>
      </div>
      <details className="advanced-options"><summary>Advanced filters <span>Seller lists, brand lists & search limits</span></summary><div className="form-grid">
        <label>Marketplace<input value="United States (eBay US)" readOnly /></label>
        <label className="toggle-row"><input aria-label="Search across subcategories" type="checkbox" checked={balanceCategories} onChange={event=>{setBalanceCategories(event.target.checked); setCategoryId("");}} /><span>Search across subcategories<small>Spread products across subcategories. Choose a broader category when enabled.</small></span></label>
        <label>Include eBay sellers<input value={sellerInclusions} onChange={event=>setSellerInclusions(event.target.value)} placeholder="e.g. seller-one, seller-two" /></label>
        <label>Include brands<input value={brandInclusions} onChange={event=>setBrandInclusions(event.target.value)} placeholder="e.g. Nike, Adidas" /></label>
        <label>Exclude brands<input value={brandExclusions} onChange={event=>setBrandExclusions(event.target.value)} placeholder="e.g. Nike, Adidas" /></label>
        <label>Exclude eBay sellers<input aria-label="Exclude eBay sellers" aria-describedby="exclude-sellers-note" value={sellerExclusions} onChange={(event) => setSellerExclusions(event.target.value)} placeholder="Comma-separated IDs Â· optional" maxLength={25_500} /><span className="field-note" id="exclude-sellers-note">Separate usernames with commas. Listings from these sellers are excluded.</span></label>
        <label>Currency<input value="USD" readOnly /></label>
        <label>Candidate limit<input type="number" min="1" step="1" value={depth} onChange={(event) => setDepth(event.target.value)} required /></label>
        <label>API call budget<input type="number" min="1" step="1" value={calls} onChange={(event) => setCalls(event.target.value)} required /></label>
      </div></details>
      <details className="search-presets"><summary>Saved searches <span>Optional</span></summary>
        <div className="preset-controls">
          <label>Search name<input value={presetName} onChange={(event) => setPresetName(event.target.value)} maxLength={40} placeholder="e.g. Trading cards" /></label>
          <button type="button" onClick={savePreset}>Save search</button>
          <label>Saved searches<select aria-label="Saved searches" value={selectedPreset} onChange={(event) => setSelectedPreset(event.target.value)}><option value="">Choose a saved search</option>{presets.map((preset) => <option key={preset.name} value={preset.name}>{preset.name}</option>)}</select></label>
          <button type="button" onClick={loadPreset} disabled={!selectedPreset}>Apply search</button>
          <button type="button" className="preset-remove" onClick={removePreset} disabled={!selectedPreset}>Delete search</button>
        </div>
        <p>Reuse your filters next time. Saved in this browser.</p>
        {presetMessage && <span className="preset-message" role="status">{presetMessage}</span>}
      </details>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><p>Choose a category and add any filters you need.</p><button type="submit" disabled={submitting}>{submitting ? "Startingâ€¦" : "Start search"}<span aria-hidden="true"> â†—</span></button></div>
    </form>
  );
}
