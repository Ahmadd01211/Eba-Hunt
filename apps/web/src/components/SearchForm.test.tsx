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
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Minimum price must be less than or equal to maximum price.",
    );
    expect(createSearch).not.toHaveBeenCalled();
  });


  it("updates the destination postal code and currency when marketplace changes", () => {
    render(<SearchForm onCreated={vi.fn()} />);

    expect(screen.getByLabelText("Marketplace")).toHaveAttribute("readonly");

    expect(screen.getByLabelText("Ship-to postal / ZIP code")).toHaveValue("10001");
    expect(screen.getByLabelText("Currency")).toHaveValue("USD");
  });

  it("submits the selected category and estimated delivery day comparison", async () => {
    createSearch.mockResolvedValue({ id: "job-1" });
    render(<SearchForm onCreated={vi.fn()} />);
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Estimated delivery days"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Delivery days comparison"), { target: { value: "lte" } });
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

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
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));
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
    fireEvent.click(screen.getByRole("button", {name:"Start search"}));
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
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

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
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Seller IDs must be unique.");
    expect(createSearch).not.toHaveBeenCalled();
  });

  it("saves and restores all search settings in a browser-local preset", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    fireEvent.click(screen.getByText("Saved searches", {selector:"summary"}));
    fireEvent.click(screen.getByText("Advanced filters", {selector:"summary"}));
    fireEvent.change(screen.getByLabelText("Search name"), { target: { value: "Cards" } });
    expect(screen.getByLabelText("Marketplace")).toHaveAttribute("readonly");
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), { target: { value: "seller-one, seller-two" } });
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Estimated delivery days"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Delivery days comparison"), { target: { value: "gt" } });
    fireEvent.change(screen.getByLabelText("Candidate limit"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("API call budget"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save search" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved on this device.");

    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Ship-to postal / ZIP code"), { target: { value: "94105" } });
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Estimated delivery days"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Candidate limit"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("API call budget"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Saved searches"), { target: { value: "Cards" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply search" }));

    expect(screen.getByLabelText("Marketplace")).toHaveValue("United States (eBay US)");
    expect(screen.getByLabelText("Category")).toHaveValue("12345");
    expect(screen.getByLabelText("Ship-to postal / ZIP code")).toHaveValue("10001");
    expect(screen.getByLabelText("Currency")).toHaveValue("USD");
    expect(screen.getByLabelText("Exclude eBay sellers")).toHaveValue("seller-one, seller-two");
    expect(screen.getByLabelText("Minimum item price")).toHaveValue(10);
    expect(screen.getByLabelText("Maximum item price")).toHaveValue(40);
    expect(screen.getByLabelText("Estimated delivery days")).toHaveValue(5);
    expect(screen.getByLabelText("Delivery days comparison")).toHaveValue("gt");
    expect(screen.getByLabelText("Candidate limit")).toHaveValue(12);
    expect(screen.getByLabelText("API call budget")).toHaveValue(30);
  });
  it("keeps optional tools collapsed and sends the seller comparison", async()=>{
    createSearch.mockResolvedValue({id:"job-1"});
    const {container}=render(<SearchForm onCreated={vi.fn()}/>);
    expect(container.querySelector("details.search-presets")).not.toHaveAttribute("open");
    expect(container.querySelector("details.advanced-options")).not.toHaveAttribute("open");
    await selectCategory("12345");
    fireEvent.change(screen.getByLabelText("Seller feedback score"),{target:{value:"100"}});
    fireEvent.change(screen.getByLabelText("Seller score condition"),{target:{value:"lt"}});
    fireEvent.click(screen.getByRole("button",{name:"Start search"}));
    await waitFor(()=>expect(createSearch).toHaveBeenCalled());
    expect(createSearch.mock.calls[0][0]).toMatchObject({minimum_seller_score:100,seller_score_operator:"lt"});
  });

});
