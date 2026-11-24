import { describe, expect, it } from "vitest";

import { demoCategories, demoModeEnabled, demoSearchJob } from "./demo-fixtures";

describe("local demo fixtures", () => {
  it("provides a manual-entry-friendly sample category", () => {
    expect(demoCategories[0].category).toEqual({ categoryId: "11450", categoryName: "Collectibles" });
  });

  it("labels fixture data and keeps unknown history distinct from zero", () => {
    expect(demoSearchJob.reason_codes).toContain("demo_fixture_data");
    const result = demoSearchJob.results?.find((row) => row.decision === "unverified");
    expect(result?.windows?.[0].observed_units).toBeNull();
    expect(result?.windows?.[0].trustworthy).toBe(false);
    expect(demoSearchJob.results?.some((row) => row.windows?.[0].observed_units === 0)).toBe(false);
  });

  it("enables fixture responses only behind the explicit demo flag", () => {
    expect(demoModeEnabled({ HUNT_DEMO_MODE: "true" })).toBe(true);
    expect(demoModeEnabled({ HUNT_DEMO_MODE: "false" })).toBe(false);
    expect(demoModeEnabled({})).toBe(false);
  });
});
