import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ResultTable } from "./ResultTable";
import type { components } from "@/lib/api-types.generated";

type ListingResult = components["schemas"]["ListingResult"];

function makeResult(
  observedUnits: number | null,
  options: { complete?: boolean; trustworthy?: boolean; reasonCodes?: string[] } = {},
): ListingResult {
  return {
    listing: {
      item_id: "327446274870",
      title: "Vintage collectible figure",
      url: "https://www.ebay.com/itm/327446274870",
      price: "12.50",
      shipping: "0.00",
      currency: "USD",
    },
    conditions: [
      { name: "sales_minimum", state: "pass", reason: "observed lower bound meets minimum" },
    ],
    decision: "verified_match",
    windows: [
      {
        start: "2026-11-17T00:00:00Z",
        end: "2026-11-24T00:00:00Z",
        observed_units: observedUnits,
        complete: options.complete ?? false,
        trustworthy: options.trustworthy ?? observedUnits !== null,
        page_refs: ["page:1"],
        reason_codes: options.reasonCodes ?? [],
      },
    ],
  };
}

describe("ResultTable evidence labels", () => {
  it("renders_partial_as_at_least", () => {
    render(<ResultTable results={[makeResult(27)]} />);

    expect(screen.getByText("Verified match")).toBeInTheDocument();
    expect(screen.getByText("At least 27 observed · incomplete total")).toBeInTheDocument();
    expect(screen.queryByText("27 total")).not.toBeInTheDocument();
  });

  it("renders_null_as_unavailable", () => {
    render(
      <ResultTable
        results={[
          makeResult(null, { trustworthy: false, reasonCodes: ["history_unavailable"] }),
        ]}
      />,
    );

    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.queryByText("0 units")).not.toBeInTheDocument();
  });

  it("separates_filter_and_total_verification", () => {
    render(<ResultTable results={[makeResult(27)]} />);

    expect(screen.getByText("Filter decision")).toBeInTheDocument();
    expect(screen.getByText("Sales total coverage")).toBeInTheDocument();
    expect(screen.getByText("Verified match")).toBeInTheDocument();
    expect(screen.getAllByText("Incomplete total", { exact: false }).length).toBeGreaterThan(0);
  });

  it("shows_coverage_reasons", () => {
    render(
      <ResultTable
        results={[
          makeResult(27, {
            reasonCodes: ["pagination_unavailable", "history_unavailable"],
          }),
        ]}
      />,
    );

    expect(screen.getByText("Pagination unavailable")).toBeInTheDocument();
    expect(screen.getByText("History unavailable")).toBeInTheDocument();
  });
});
