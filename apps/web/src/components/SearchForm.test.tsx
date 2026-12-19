import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SearchForm } from "./SearchForm";

const { createSearch, getCategories } = vi.hoisted(() => ({
  createSearch: vi.fn(),
    getCategories: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  createSearch: (...args: unknown[]) => createSearch(...args),
  getCategories: (...args: unknown[]) => getCategories(...args),
}));

async function selectCategory(id: string) {
  await screen.findByRole("option", { name: "Collectibles" });
  fireEvent.change(screen.getByLabelText("Category"), { target: { value: id } });
}

describe("SearchForm", () => {
  beforeEach(() => {
    createSearch.mockReset();
    getCategories.mockReset().mockResolvedValue([{ category: { categoryId: "12345", categoryName: "Collectibles" }, leafCategoryTreeNode: true }]);
    localStorage.clear();
  });

  it("rejects_inverted_price_ranges_before_sending", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Min price"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Max price"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Search listings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Minimum price must be less than or equal to maximum price.",
    );
    expect(createSearch).not.toHaveBeenCalled();
  });


  it("updates the destination postal code and currency when marketplace changes", () => {
    render(<SearchForm onCreated={vi.fn()} />);

    expect(screen.getByLabelText("Marketplace")).toHaveAttribute("readonly");

    expect(screen.getByLabelText("Ship to ZIP")).toHaveValue("10001");
    expect(screen.getByLabelText("Currency")).toHaveValue("USD");
  });

  it("submits the selected category and estimated delivery day comparison", async () => {
    createSearch.mockResolvedValue({ id: "job-1" });
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Estimated delivery days"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Delivery days comparison"), { target: { value: "lte" } });
    fireEvent.click(screen.getByRole("button", { name: "Search listings" }));

    await waitFor(() => expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({
      category_id: "12345",
      delivery_days: 5,
      delivery_operator: "lte",
    });
  });

  it("submits a greater-than delivery comparison", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Estimated delivery days"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Delivery days comparison"), { target: { value: "gt" } });
    fireEvent.click(screen.getByRole("button", { name: "Search listings" }));
    await waitFor(() => expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({ delivery_days: 5, delivery_operator: "gt" });
  });

  it("submits seller and brand lists while keeping history deferred", async () => {
    createSearch.mockResolvedValue({id:"job-1"});
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Include eBay sellers"), {target:{value:"shop-one, shop-two"}});
    fireEvent.change(screen.getByLabelText("Include brands"), {target:{value:"Nike, Adidas"}});
    fireEvent.change(screen.getByLabelText("Exclude brands"), {target:{value:"Example"}});
    fireEvent.click(screen.getByRole("button", {name:"Search listings"}));
    await waitFor(()=>expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({include_sellers:["shop-one","shop-two"],include_brands:["Nike","Adidas"],exclude_brands:["Example"],sales_windows:[{days:30,minimum:null,maximum:null}]});
    expect(screen.queryByLabelText("Minimum sales")).not.toBeInTheDocument();
  });

  it("submits comma-separated seller IDs as Browse exclusions", async () => {
    createSearch.mockResolvedValue({ id: "job-1" });
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), {
      target: { value: "badSeller, seller-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search listings" }));

    await waitFor(() => expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({
      exclude_sellers: ["badSeller", "seller-2"],
    });
  });

  it("rejects duplicate seller exclusions before sending", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), {
      target: { value: "sameSeller, SAMESeller" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search listings" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Seller IDs must be unique.");
    expect(createSearch).not.toHaveBeenCalled();
  });


  it("resets all filters, including advanced settings and category selection", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Ship to ZIP"), { target: { value: "94105" } });
    fireEvent.change(screen.getByLabelText("Min price"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), { target: { value: "seller-one" } });
    fireEvent.change(screen.getByLabelText("Candidate limit"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByLabelText("Category")).toHaveValue("");
    expect(screen.getByLabelText("Ship to ZIP")).toHaveValue("10001");
    expect(screen.getByLabelText("Min price")).toHaveValue(null);
    expect(screen.getByLabelText("Exclude eBay sellers")).toHaveValue("");
    expect(screen.getByLabelText("Candidate limit")).toHaveValue(25);
  });
  it("keeps optional tools collapsed and sends the seller comparison", async()=>{
    createSearch.mockResolvedValue({id:"job-1"});
    const {container}=render(<SearchForm onCreated={vi.fn()}/>);
    expect(screen.queryByLabelText("Search name")).not.toBeInTheDocument();
    expect(container.querySelector("details.advanced-options")).not.toHaveAttribute("open");
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Seller feedback score"),{target:{value:"100"}});
    fireEvent.change(screen.getByLabelText("Seller score condition"),{target:{value:"lt"}});
    fireEvent.click(screen.getByRole("button",{name:"Search listings"}));
    await waitFor(()=>expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({minimum_seller_score:100,seller_score_operator:"lt"});
  });

});
