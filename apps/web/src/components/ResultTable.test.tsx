import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ResultTable } from "./ResultTable";
import type { components } from "@/lib/api-types.generated";

type ListingResult = components["schemas"]["ListingResult"];

function makeResult(
  observedUnits: number | null,
  options: { complete?: boolean; trustworthy?: boolean; reasonCodes?: string[]; itemId?: string; title?: string; price?: string | number | null } = {},
): ListingResult {
  return {
    listing: {
      item_id: options.itemId ?? "327446274870",
      title: options.title ?? "Vintage collectible figure",
      url: `https://www.ebay.com/itm/${options.itemId ?? "327446274870"}`,
      price: options.price === undefined ? "12.50" : options.price,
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

describe("ResultTable sorting", () => {
  const results = [
    makeResult(27, { itemId: "1", title: "First discovered", price: 20 }),
    makeResult(999, { itemId: "2", title: "Unknown price", price: null, trustworthy: false }),
    makeResult(100, { itemId: "3", title: "Lowest price", price: "5.00" }),
    makeResult(27, { itemId: "4", title: "Same price second", price: "20.00" }),
  ];

  function productTitles() {
    return within(screen.getByRole("table")).getAllByRole("link").map((link) => link.textContent);
  }

  it("keeps discovery order by default", () => {
    render(<ResultTable results={results} />);

    expect(productTitles()).toEqual(["First discovered", "Unknown price", "Lowest price", "Same price second"]);
  });

  it("sorts prices ascending with unknown prices last and ties stable", async () => {
    const user = userEvent.setup();
    render(<ResultTable results={results} />);

    await user.selectOptions(screen.getByLabelText("Sort results"), "price-ascending");

    expect(productTitles()).toEqual(["Lowest price", "First discovered", "Same price second", "Unknown price"]);
  });

  it("sorts prices descending while keeping discovery order for ties", async () => {
    const user = userEvent.setup();
    render(<ResultTable results={results} />);

    await user.selectOptions(screen.getByLabelText("Sort results"), "price-descending");

    expect(productTitles()).toEqual(["First discovered", "Same price second", "Lowest price", "Unknown price"]);
  });

  it("sorts trustworthy observed sales lower bounds descending and leaves unknown last", async () => {
    const user = userEvent.setup();
    render(<ResultTable results={results} />);

    await user.selectOptions(screen.getByLabelText("Sort results"), "sales-descending");

    expect(productTitles()).toEqual(["Lowest price", "First discovered", "Same price second", "Unknown price"]);
    expect(screen.getByText("At least 100 observed · incomplete total")).toBeInTheDocument();
    expect(screen.queryByText("100 total")).not.toBeInTheDocument();
  });
});

describe("ResultTable CSV export", () => {
  it("offers a download for the visible result set", () => {
    render(<ResultTable results={[makeResult(27)]} searchId="job-123" />);

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeInTheDocument();
  });
});
