import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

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
    brand: null, seller_score: null, seller_username: null,
    estimated_delivery_start: "2026-12-03",
    estimated_delivery_end: "2026-12-07",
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

    expect(screen.getAllByText("Match")[0]).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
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

    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.queryByText("0 units")).not.toBeInTheDocument();
  });

  it("shows_the_estimated_delivery_window_returned_by_browse", () => {
    render(<ResultTable results={[makeResult(27)]} />);

    expect(screen.getByText("Est. delivery")).toBeInTheDocument();
    expect(screen.getByText("Dec 3–7")).toBeInTheDocument();
  });

  it("explains_when_a_listing_has_no_estimated_delivery_window", () => {
    const unavailable = makeResult(27);
    unavailable.listing.estimated_delivery_start = null;
    unavailable.listing.estimated_delivery_end = null;
    unavailable.conditions = [
      { name: "delivery_window", state: "unresolved", reason: "missing_estimated_delivery_end" },
    ];
    unavailable.decision = "unverified";

    render(<ResultTable results={[unavailable]} />);

    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
    expect(screen.getAllByText("Estimated delivery end unavailable")[0]).toBeInTheDocument();
  });

  it("separates_filter_and_total_verification", () => {
    render(<ResultTable results={[makeResult(27)]} />);

    expect(screen.getByText("Status")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
    expect(screen.getByText("Sales total coverage")).toBeInTheDocument();
    expect(screen.getAllByText("Match")[0]).toBeInTheDocument();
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

    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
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
    return within(screen.getByRole("table")).getAllByRole("button").map((link) => link.textContent);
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
    fireEvent.click(screen.getByRole("button", {name: /Lowest price/}));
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


describe("Browse research workspace",()=>{
  it("omits history columns for Browse-only results and exposes known seller metadata",()=>{
    const result=makeResult(null);result.windows=[];result.conditions=[{name:"currency",state:"pass",reason:"currency_matches"}];
    result.listing.brand="Example Brand";result.listing.seller_username="trusted-shop";result.listing.seller_score=150;
    render(<ResultTable results={[result]}/>);
    expect(screen.queryByText("Sales total coverage")).not.toBeInTheDocument();
    expect(screen.queryByRole("option",{name:/Observed sales/})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", {name: /Vintage collectible/}));
    expect(screen.getByText("Brand: Example Brand")).toBeInTheDocument();
    expect(screen.getAllByText("trusted-shop")[0]).toBeVisible();
    expect(screen.getAllByText("150 feedback")[0]).toBeVisible();
  });
  it("filters displayed groups without changing source results",async()=>{
    const match=makeResult(10,{itemId:"1",title:"Matching product"});
    const review=makeResult(null,{itemId:"2",title:"Review product"});review.decision="unverified";review.conditions=[{name:"brand",state:"unresolved",reason:"missing_brand"}];
    const user=userEvent.setup();render(<ResultTable results={[match,review]}/>);
    await user.click(screen.getByRole("button",{name:/^Needs review/}));
    expect(screen.getByRole("button",{name:"Review product"})).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Matching product"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("button",{name:/All products/}));
    expect(screen.getByRole("button",{name:"Matching product"})).toBeInTheDocument();
  });
});

it("groups catalog offers and opens offers from a previous search", async () => {
  const current = makeResult(null, { itemId: "111111111111", price: "12.50" });
  const duplicate = makeResult(null, { itemId: "222222222222", price: "12.60" });
  const previous = makeResult(null, { itemId: "333333333333", price: "12.70" });
  for (const offer of [current, duplicate, previous]) {
    offer.listing.attributes = { product_key: "epid:1234" };
  }

  render(<ResultTable results={[current, duplicate]} relatedOffers={[previous]} />);

  expect(screen.getAllByRole("row")).toHaveLength(2);
  await userEvent.click(screen.getByText("3 offers"));
  expect(screen.getByRole("link", { name: "Item 333333333333" })).toHaveAttribute(
    "href", previous.listing.url,
  );
});

it("loads saved offers for multiple products in one read-only request", async () => {
  const first = makeResult(null, { itemId: "111111111111" });
  const second = makeResult(null, { itemId: "222222222222" });
  const saved = makeResult(null, { itemId: "333333333333" });
  first.listing.attributes = saved.listing.attributes = { product_key: "epid:1234" };
  second.listing.attributes = { product_key: "epid:5678" };
  const fetchOffers = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ products: {
      "epid:1234": { offers: [saved], has_more: false, cached: true },
    } }),
  });
  vi.stubGlobal("fetch", fetchOffers);
  try {
    render(<ResultTable results={[first, second]} searchId="saved-search" />);
    await screen.findByText("2 offers");
    expect(fetchOffers).toHaveBeenCalledExactlyOnceWith(
      "/api/searches/saved-search/offers", expect.objectContaining({ cache: "no-store" }),
    );
    expect(fetchOffers.mock.calls[0][1].method).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows only catalog-identified new matches in the New products view", async () => {
  const known = makeResult(null, { itemId: "111111111111", title: "Previously seen camera" });
  const candidate = makeResult(null, { itemId: "222222222222", title: "New catalog camera" });
  const unknown = makeResult(null, { itemId: "333333333333", title: "Camera without catalog ID" });
  known.listing.attributes = { product_key: "epid:1234" };
  candidate.listing.attributes = { product_key: "epid:5678" };
  render(<ResultTable
    results={[known, candidate, unknown]}
    searchHistory={{ product_keys: ["epid:1234"], listing_ids: [] }}
  />);

  expect(screen.getByText("2 of 3 listings have a catalog identifier")).toBeInTheDocument();
  await userEvent.click(screen.getByText("More"));
  await userEvent.click(screen.getByRole("button", { name: /^New products/ }));
  expect(screen.getByText("New catalog camera")).toBeInTheDocument();
  expect(screen.queryByText("Previously seen camera")).not.toBeInTheDocument();
  expect(screen.queryByText("Camera without catalog ID")).not.toBeInTheDocument();
  await userEvent.click(screen.getByText("More"));
  await userEvent.click(screen.getByRole("button", { name: /^New offers/ }));
  expect(screen.getByText("Previously seen camera")).toBeInTheDocument();
  expect(screen.queryByText("New catalog camera")).not.toBeInTheDocument();
});

it("distinguishes unavailable shipping from zero and expands the selected row by keyboard", async () => {
  const first = makeResult(0, { itemId: "1", title: "Free delivery", complete: true });
  const second = makeResult(null, { itemId: "2", title: "Unknown delivery" });
  second.listing.shipping = null;
  second.listing.attributes = { model: "Camera Z" };
  render(<ResultTable results={[first, second]} />);
  expect(screen.getByText("Free shipping")).toBeVisible();
  expect(screen.getByText("Shipping unavailable")).toBeVisible();
  expect(screen.queryByText("Model: Camera Z")).toBeNull();
  const button = screen.getByRole("button", { name: "Unknown delivery" });
  button.focus();
  await userEvent.keyboard("{Enter}");
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("Model: Camera Z")).toBeVisible();
  expect(screen.getByRole("link", { name: /View item/ })).toHaveAttribute("href", second.listing.url);
});
