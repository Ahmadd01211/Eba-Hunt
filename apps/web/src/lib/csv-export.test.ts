import { describe, expect, it } from "vitest";

import { resultsToCsv } from "./csv-export";
import type { components } from "./api-types.generated";

type ListingResult = components["schemas"]["ListingResult"];

function result(overrides: Partial<ListingResult> = {}): ListingResult {
  return {
    listing: {
      item_id: "327446274870",
      title: "Vintage figure",
      url: "https://www.ebay.com/itm/327446274870",
      price: "12.50",
      shipping: "0.00",
      currency: "USD",
      attributes: {},
      unresolved_fields: [],
    },
    conditions: [{ name: "sales_minimum", state: "pass", reason: "threshold met" }],
    decision: "verified_match",
    windows: [
      {
        start: "2026-11-17T00:00:00Z",
        end: "2026-11-24T00:00:00Z",
        observed_units: 27,
        complete: false,
        trustworthy: true,
        page_refs: ["page:1", "page:2"],
        reason_codes: ["pagination_unavailable"],
      },
    ],
    ...overrides,
  };
}

describe("resultsToCsv", () => {
  it("preserves incomplete evidence, page references and reason codes", () => {
    const csv = resultsToCsv([result()]);

    expect(csv).toContain('"observed_units","evidence_status","trustworthy"');
    expect(csv).toContain('"27","incomplete","true"');
    expect(csv).toContain('"page:1|page:2","pagination_unavailable"');
  });

  it("exports unknown history as unavailable with blank units instead of zero", () => {
    const csv = resultsToCsv([result({ windows: [] })]);

    expect(csv).toContain('"","unavailable","false"');
    expect(csv).not.toContain('"0","unavailable"');
  });

  it("retains reported units while marking untrustworthy evidence", () => {
    const untrustedWindow = { ...result().windows![0], observed_units: 15, trustworthy: false };
    const csv = resultsToCsv([result({ windows: [untrustedWindow] })]);

    expect(csv).toContain('"15","untrusted","false"');
  });

  it("emits one row for each evidence window", () => {
    const first = result().windows![0];
    const csv = resultsToCsv([
      result({
        windows: [
          first,
          { ...first, start: "2026-10-25T00:00:00Z", end: "2026-11-24T00:00:00Z", observed_units: 90, complete: true },
        ],
      }),
    ]);

    expect(csv.split("\r\n")).toHaveLength(3);
    expect(csv).toContain('"27","incomplete"');
    expect(csv).toContain('"90","complete"');
  });

  it("escapes CSV fields and neutralizes spreadsheet formulas", () => {
    const csv = resultsToCsv([
      result({
        listing: {
          ...result().listing,
          title: '=SUM(1, "2")\nSecond line',
        },
      }),
    ]);

    expect(csv).toContain('"\'=SUM(1, ""2"")\nSecond line"');
  });
});
