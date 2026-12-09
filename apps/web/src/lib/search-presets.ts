export type SearchPresetValues = {
  balanceCategories?: string;
  sellerScoreOperator?: string;
  minimumSellerScore?: string;
  itemCondition?: string;
  brandFilter?: string;
  sellerInclusions?: string;
  brandInclusions?: string;
  brandExclusions?: string;
  marketplace: string;
  categoryId: string;
  zip: string;
  currency: string;
  depth: string;
  calls: string;
  sellerExclusions: string;
  minPrice: string;
  maxPrice: string;
  days: string;
  minSales: string;
  maxSales: string;
  deliveryDays: string;
  deliveryOperator: string;
};

export type SearchPreset = { name: string; values: SearchPresetValues };

const storageKey = "hunt.search-presets.v1";
const valueKeys = [
  "marketplace",
  "categoryId",
  "zip",
  "currency",
  "depth",
  "calls",
  "sellerExclusions",
  "minPrice",
  "maxPrice",
  "days",
  "minSales",
  "maxSales",
  "deliveryDays",
  "deliveryOperator",
] as const;
const legacyValueKeys = valueKeys.slice(0, -2);
const previousValueKeys = [...legacyValueKeys, "deliveryWindowStart", "deliveryWindowEnd"];
const maxPresets = 20;

function getStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function normalizePresetValues(value: unknown): SearchPresetValues | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const extraKeys = ["itemCondition", "sellerScoreOperator", "balanceCategories", "minimumSellerScore", "brandFilter", "sellerInclusions", "brandInclusions", "brandExclusions"];
  if (extraKeys.some(key => key in record && (typeof record[key] !== "string" || (record[key] as string).length > 25500))) return null;
  if ("sellerScoreOperator" in record && !["gte", "lte", "gt", "lt"].includes(record.sellerScoreOperator as string)) return null;
  if ("balanceCategories" in record && !["true", "false"].includes(record.balanceCategories as string)) return null;
  if ("itemCondition" in record && !["any", "new", "used"].includes(record.itemCondition as string)) return null;
  if ("brandFilter" in record && !["any", "branded", "unbranded"].includes(record.brandFilter as string)) return null;
  const keys = Object.keys(record).filter(key => !extraKeys.includes(key));
  const oldShape = keys.length === legacyValueKeys.length && legacyValueKeys.every((key) => key in record);
  const previousShape = keys.length === previousValueKeys.length && previousValueKeys.every((key) => key in record);
  const currentShape = keys.length === valueKeys.length && valueKeys.every((key) => key in record);
  if (!oldShape && !previousShape && !currentShape) return null;
  if (!keys.every((key) => typeof record[key] === "string" && record[key].length <= 25_500)) return null;
  if (!["EBAY_US", "EBAY_GB", "EBAY_CA", "EBAY_AU"].includes(record.marketplace as string)
    || !["USD", "GBP", "CAD", "AUD"].includes(record.currency as string)
    || !["7", "15", "30", "60", "90"].includes(record.days as string)) return null;
  const validDate = (date: unknown) => typeof date === "string"
    && (date === "" || (/^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date));
  if (previousShape && (!validDate(record.deliveryWindowStart) || !validDate(record.deliveryWindowEnd))) return null;
  if (currentShape && (!/^\d{0,3}$/.test(record.deliveryDays as string)
    || (record.deliveryDays !== "" && Number(record.deliveryDays) > 365)
    || !["gt", "lte"].includes(record.deliveryOperator as string))) return null;
  return {
    ...(record as Omit<SearchPresetValues, "deliveryDays" | "deliveryOperator">),
    deliveryDays: currentShape ? record.deliveryDays as string : "",
    deliveryOperator: currentShape ? record.deliveryOperator as string : "lte",
  };
}

function isPreset(value: unknown): value is SearchPreset {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.name === "string"
    && record.name.trim().length > 0
    && record.name.trim().length <= 40
    && normalizePresetValues(record.values) !== null;
}

export function readSearchPresets(storage?: Storage): SearchPreset[] {
  try {
    const target = getStorage(storage);
    if (!target) return [];
    const parsed: unknown = JSON.parse(target.getItem(storageKey) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const names = new Set<string>();
    return parsed.filter(isPreset).map((preset) => ({
      name: preset.name,
      values: normalizePresetValues(preset.values)!,
    })).filter((preset) => {
      const key = preset.name.trim().toLowerCase();
      if (names.has(key)) return false;
      names.add(key);
      return true;
    }).slice(0, maxPresets);
  } catch {
    return [];
  }
}

export function saveSearchPreset(
  name: string,
  values: SearchPresetValues,
  storage?: Storage,
): SearchPreset[] | null {
  const normalizedName = name.trim();
  if (!normalizedName || normalizedName.length > 40 || !normalizePresetValues(values)) return null;
  const target = getStorage(storage);
  if (!target) return null;
  const presets = readSearchPresets(target);
  const existingIndex = presets.findIndex((preset) => preset.name.toLowerCase() === normalizedName.toLowerCase());
  const nextPreset = { name: normalizedName, values: { ...values } };
  if (existingIndex >= 0) {
    presets[existingIndex] = nextPreset;
  } else {
    if (presets.length >= maxPresets) return null;
    presets.push(nextPreset);
  }
  try {
    target.setItem(storageKey, JSON.stringify(presets));
    return presets;
  } catch {
    return null;
  }
}

export function deleteSearchPreset(name: string, storage?: Storage): SearchPreset[] {
  const target = getStorage(storage);
  const remaining = (target ? readSearchPresets(target) : []).filter((preset) => preset.name !== name);
  try {
    target?.setItem(storageKey, JSON.stringify(remaining));
  } catch {
    return target ? readSearchPresets(target) : [];
  }
  return remaining;
}
