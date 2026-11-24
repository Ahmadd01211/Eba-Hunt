import { beforeEach, describe, expect, it } from "vitest";

import { deleteSearchPreset, readSearchPresets, saveSearchPreset } from "./search-presets";
import type { SearchPresetValues } from "./search-presets";

const values: SearchPresetValues = {
  marketplace: "EBAY_US",
  categoryId: "11450",
  zip: "10001",
  currency: "USD",
  depth: "25",
  calls: "50",
  sellerExclusions: "seller-one, seller-two",
  minPrice: "10",
  maxPrice: "40",
  days: "30",
  minSales: "3",
  maxSales: "",
};

describe("search preset storage", () => {
  beforeEach(() => localStorage.clear());

  it("saves and reads all search settings", () => {
    expect(saveSearchPreset("Cards", values)).toEqual([{ name: "Cards", values }]);
    expect(readSearchPresets()).toEqual([{ name: "Cards", values }]);
  });

  it("ignores malformed or unsupported stored data", () => {
    localStorage.setItem("hunt.search-presets.v1", "not-json");
    expect(readSearchPresets()).toEqual([]);
    localStorage.setItem("hunt.search-presets.v1", JSON.stringify([{ name: "Bad", values: { secret: "value" } }]));
    expect(readSearchPresets()).toEqual([]);
  });

  it("replaces a preset with the same name ignoring case", () => {
    saveSearchPreset("Cards", values);
    const changed = { ...values, minPrice: "20" };

    expect(saveSearchPreset("cards", changed)).toEqual([{ name: "cards", values: changed }]);
  });

  it("caps saved presets at twenty", () => {
    for (let index = 1; index <= 20; index += 1) {
      saveSearchPreset(`Preset ${index}`, values);
    }

    expect(saveSearchPreset("One more", values)).toBeNull();
    expect(readSearchPresets()).toHaveLength(20);
  });

  it("deletes the selected preset", () => {
    saveSearchPreset("Cards", values);
    saveSearchPreset("Toys", values);

    expect(deleteSearchPreset("Cards")).toEqual([{ name: "Toys", values }]);
  });
});
