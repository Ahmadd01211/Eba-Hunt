export type SearchPresetValues = {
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
] as const;
const maxPresets = 20;

function getStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function isPresetValues(value: unknown): value is SearchPresetValues {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== valueKeys.length) return false;
  if (!valueKeys.every((key) => typeof record[key] === "string" && record[key].length <= 25_500)) return false;
  return ["EBAY_US", "EBAY_GB", "EBAY_CA", "EBAY_AU"].includes(record.marketplace as string)
    && ["USD", "GBP", "CAD", "AUD"].includes(record.currency as string)
    && ["7", "15", "30", "60", "90"].includes(record.days as string);
}

function isPreset(value: unknown): value is SearchPreset {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.name === "string"
    && record.name.trim().length > 0
    && record.name.trim().length <= 40
    && isPresetValues(record.values);
}

export function readSearchPresets(storage?: Storage): SearchPreset[] {
  try {
    const target = getStorage(storage);
    if (!target) return [];
    const parsed: unknown = JSON.parse(target.getItem(storageKey) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const names = new Set<string>();
    return parsed.filter(isPreset).filter((preset) => {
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
  if (!normalizedName || normalizedName.length > 40 || !isPresetValues(values)) return null;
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
