"use client";

import { useEffect, useState, type FormEvent } from "react";

import { ApiError, createSearch, getCategories } from "@/lib/api";
import type { CategoryNode, JobView, SearchRequest } from "@/lib/api-types";
import { deleteSearchPreset, readSearchPresets, saveSearchPreset, type SearchPreset } from "@/lib/search-presets";

type SearchFormProps = { onCreated: (job: JobView) => void };

const marketplaceDefaults: Record<string, { postalCode: string; currency: string }> = {
  EBAY_US: { postalCode: "10001", currency: "USD" },
  EBAY_GB: { postalCode: "SW1A 1AA", currency: "GBP" },
  EBAY_CA: { postalCode: "M5V 3L9", currency: "CAD" },
  EBAY_AU: { postalCode: "2000", currency: "AUD" },
};

function flattenCategories(nodes: CategoryNode[], depth = 0): Array<{ id: string; name: string; leaf: boolean }> {
  return nodes.flatMap((node) => {
    const current = { id: node.category.categoryId, name: `${"— ".repeat(depth)}${node.category.categoryName}`, leaf: Boolean(node.leafCategoryTreeNode) };
    return [current, ...flattenCategories(node.childCategoryTreeNodes ?? [], depth + 1)];
  });
}

export function SearchForm({ onCreated }: SearchFormProps) {
  const [marketplace, setMarketplace] = useState("EBAY_US");
  const [categoryId, setCategoryId] = useState("");
  const [zip, setZip] = useState("10001");
  const [currency, setCurrency] = useState("USD");
  const [depth, setDepth] = useState("25");
  const [calls, setCalls] = useState("50");
  const [sellerExclusions, setSellerExclusions] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [days, setDays] = useState("30");
  const [minSales, setMinSales] = useState("");
  const [maxSales, setMaxSales] = useState("");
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
    }).catch(() => {
      if (active) setCategoryError("Categories could not be loaded. You can enter a category ID manually.");
    });
    return () => { active = false; };
  }, [marketplace]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const minPriceValue = minPrice === "" ? null : Number(minPrice);
    const maxPriceValue = maxPrice === "" ? null : Number(maxPrice);
    const minSalesValue = minSales === "" ? null : Number(minSales);
    const maxSalesValue = maxSales === "" ? null : Number(maxSales);
    if (minPriceValue !== null && maxPriceValue !== null && minPriceValue > maxPriceValue) {
      setError("Minimum price must be less than or equal to maximum price."); return;
    }
    if (minSalesValue !== null && maxSalesValue !== null && minSalesValue > maxSalesValue) {
      setError("Minimum sales must be less than or equal to maximum sales."); return;
    }
    if (!/^\d{1,16}$/.test(categoryId.trim())) { setError("Enter a numeric category ID."); return; }
    const excludeSellers = sellerExclusions.split(",").map((seller) => seller.trim()).filter(Boolean);
    if (excludeSellers.length > 250) { setError("You can exclude up to 250 sellers."); return; }
    if (new Set(excludeSellers.map((seller) => seller.toLowerCase())).size !== excludeSellers.length) { setError("Seller IDs must be unique."); return; }
    if (excludeSellers.some((seller) => seller.length > 100 || /[\s|{},]/.test(seller))) {
      setError("Seller IDs cannot contain spaces or filter separators."); return;
    }
    const request: SearchRequest = {
      marketplace, category_id: categoryId.trim(), destination_zip: zip.trim(),
      candidate_depth: Number(depth), max_api_calls: Number(calls), currency, exclude_sellers: excludeSellers,
      min_price: minPriceValue, max_price: maxPriceValue,
      sales_windows: [{ days: Number(days), minimum: minSalesValue, maximum: maxSalesValue }],
    };
    setSubmitting(true);
    try {
      onCreated(await createSearch(request, crypto.randomUUID()));
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not start the search. Check your connection and try again.");
    } finally { setSubmitting(false); }
  }

  function currentPresetValues() {
    return { marketplace, categoryId, zip, currency, depth, calls, sellerExclusions, minPrice, maxPrice, days, minSales, maxSales };
  }

  function savePreset() {
    const saved = saveSearchPreset(presetName, currentPresetValues());
    if (!saved) { setPresetMessage("Could not save this preset. Check the name or remove a preset first."); return; }
    setPresets(saved);
    const savedName = presetName.trim();
    setSelectedPreset(savedName);
    setPresetMessage("Saved on this device.");
  }

  function loadPreset() {
    const preset = presets.find((entry) => entry.name === selectedPreset);
    if (!preset) return;
    const values = preset.values;
    setMarketplace(values.marketplace);
    setCategoryId(values.categoryId);
    setZip(values.zip);
    setCurrency(values.currency);
    setDepth(values.depth);
    setCalls(values.calls);
    setSellerExclusions(values.sellerExclusions);
    setMinPrice(values.minPrice);
    setMaxPrice(values.maxPrice);
    setDays(values.days);
    setMinSales(values.minSales);
    setMaxSales(values.maxSales);
    setPresetMessage(`Loaded ${preset.name}.`);
  }

  function removePreset() {
    if (!selectedPreset) return;
    const remaining = deleteSearchPreset(selectedPreset);
    setPresets(remaining);
    setSelectedPreset("");
    setPresetMessage("Preset removed from this device.");
  }

  const flatCategories = flattenCategories(categories);
  return (
    <form className="search-form" onSubmit={submit} aria-label="Search settings">
      <div className="form-intro"><div><p className="eyebrow">SEARCH SETTINGS</p><h2>Find products by sales velocity</h2></div><span className="safe-note">Evidence is shown with its coverage</span></div>
      <section className="search-presets" aria-label="Saved search presets">
        <div className="preset-controls">
          <label>Preset name<input value={presetName} onChange={(event) => setPresetName(event.target.value)} maxLength={40} placeholder="e.g. Trading cards" /></label>
          <button type="button" onClick={savePreset}>Save preset</button>
          <label>Saved presets<select aria-label="Saved presets" value={selectedPreset} onChange={(event) => setSelectedPreset(event.target.value)}><option value="">Choose a preset</option>{presets.map((preset) => <option key={preset.name} value={preset.name}>{preset.name}</option>)}</select></label>
          <button type="button" onClick={loadPreset} disabled={!selectedPreset}>Load preset</button>
          <button type="button" className="preset-remove" onClick={removePreset} disabled={!selectedPreset}>Delete preset</button>
        </div>
        <p>Saved on this device only; presets do not sync to an account.</p>
        {presetMessage && <span className="preset-message" role="status">{presetMessage}</span>}
      </section>
      <div className="form-grid">
        <label>Marketplace<select value={marketplace} onChange={(event) => { const nextMarketplace = event.target.value; const defaults = marketplaceDefaults[nextMarketplace]; setMarketplace(nextMarketplace); setCategoryId(""); setZip(defaults.postalCode); setCurrency(defaults.currency); }}><option value="EBAY_US">United States</option><option value="EBAY_GB">United Kingdom</option><option value="EBAY_CA">Canada</option><option value="EBAY_AU">Australia</option></select></label>
        <label>Category ID<input list="category-options" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} inputMode="numeric" placeholder="Choose or enter an ID" required /><datalist id="category-options">{flatCategories.filter((category) => category.leaf).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</datalist>{categoryError && <span className="field-note">{categoryError}</span>}</label>
        <label>Exclude eBay sellers<input aria-label="Exclude eBay sellers" aria-describedby="exclude-sellers-note" value={sellerExclusions} onChange={(event) => setSellerExclusions(event.target.value)} placeholder="Comma-separated IDs · optional" maxLength={25_500} /><span className="field-note" id="exclude-sellers-note">Up to 250 seller IDs. Matching listings are omitted.</span></label>
        <label>Ship-to postal / ZIP code<input value={zip} onChange={(event) => setZip(event.target.value)} required maxLength={20} /></label>
        <label>Currency<select value={currency} onChange={(event) => setCurrency(event.target.value)}><option>USD</option><option>GBP</option><option>CAD</option><option>AUD</option></select></label>
        <label>Minimum item price<input type="number" min="0" step="0.01" value={minPrice} onChange={(event) => setMinPrice(event.target.value)} placeholder="Any" /></label>
        <label>Maximum item price<input type="number" min="0" step="0.01" value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} placeholder="Any" /></label>
        <label>Sales window<select value={days} onChange={(event) => setDays(event.target.value)}><option value="7">Last 7 days</option><option value="15">Last 15 days</option><option value="30">Last 30 days</option><option value="60">Last 60 days</option><option value="90">Last 90 days</option></select></label>
        <label>Minimum sales<input type="number" min="0" step="1" value={minSales} onChange={(event) => setMinSales(event.target.value)} placeholder="Any" /></label>
        <label>Maximum sales<input type="number" min="0" step="1" value={maxSales} onChange={(event) => setMaxSales(event.target.value)} placeholder="Any" /></label>
        <label>Candidate limit<input type="number" min="1" step="1" value={depth} onChange={(event) => setDepth(event.target.value)} required /></label>
        <label>API call budget<input type="number" min="1" step="1" value={calls} onChange={(event) => setCalls(event.target.value)} required /></label>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions"><p>History totals may be incomplete or unavailable. Each result reports its evidence.</p><button type="submit" disabled={submitting}>{submitting ? "Starting…" : "Start search"}<span aria-hidden="true"> ↗</span></button></div>
    </form>
  );
}
