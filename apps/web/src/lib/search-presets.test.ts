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
  deliveryDays: "5",
  deliveryOperator: "gt",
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

  it("loads older presets with empty delivery-day settings", () => {
    const { deliveryDays: _days, deliveryOperator: _operator, ...legacyValues } = values;
    localStorage.setItem("hunt.search-presets.v1", JSON.stringify([{ name: "Old", values: legacyValues }]));

    expect(readSearchPresets()).toEqual([
      { name: "Old", values: { ...legacyValues, deliveryDays: "", deliveryOperator: "lte" } },
    ]);
  });

  it("migrates saved calendar dates to no delivery filter", () => {
    localStorage.setItem(
      "hunt.search-presets.v1",
      JSON.stringify([{ name: "Old dates", values: {
        marketplace: values.marketplace, categoryId: values.categoryId, zip: values.zip,
        currency: values.currency, depth: values.depth, calls: values.calls,
        sellerExclusions: values.sellerExclusions, minPrice: values.minPrice,
        maxPrice: values.maxPrice, days: values.days, minSales: values.minSales,
        maxSales: values.maxSales, deliveryWindowStart: "2026-02-28", deliveryWindowEnd: "",
      } }]),
    );

    expect(readSearchPresets()[0]?.values).toMatchObject({ deliveryDays: "", deliveryOperator: "lte" });
  });

  it("rejects a saved delivery threshold above one year", () => {
    localStorage.setItem("hunt.search-presets.v1", JSON.stringify([
      { name: "Too many days", values: { ...values, deliveryDays: "366" } },
    ]));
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

it("keeps identical preset names separate by account and preserves unscoped local data", () => {
  localStorage.clear();
  saveSearchPreset("Cards", values);
  saveSearchPreset("Cards", { ...values, zip: "94105" }, localStorage, "account-A");
  expect(readSearchPresets(localStorage, "account-B")).toEqual([]);
  expect(readSearchPresets(localStorage, "account-A")[0].values.zip).toBe("94105");
  deleteSearchPreset("Cards", localStorage, "account-A");
  expect(readSearchPresets(localStorage, "account-A")).toEqual([]);
  expect(readSearchPresets()).toEqual([{ name: "Cards", values }]);
});
