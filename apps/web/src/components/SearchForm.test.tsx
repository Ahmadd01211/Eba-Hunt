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

describe("SearchForm", () => {
  beforeEach(() => {
    createSearch.mockReset();
    getCategories.mockReset().mockResolvedValue([]);
    localStorage.clear();
  });

  it("rejects_inverted_price_ranges_before_sending", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "12345" } });
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Minimum price must be less than or equal to maximum price.",
    );
    expect(createSearch).not.toHaveBeenCalled();
  });

  it("rejects_inverted_sales_ranges_before_sending", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "12345" } });
    fireEvent.change(screen.getByLabelText("Minimum sales"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("Maximum sales"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Minimum sales must be less than or equal to maximum sales.",
    );
    expect(createSearch).not.toHaveBeenCalled();
  });

  it("updates the destination postal code and currency when marketplace changes", () => {
    render(<SearchForm onCreated={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Marketplace"), { target: { value: "EBAY_GB" } });

    expect(screen.getByLabelText("Ship-to postal / ZIP code")).toHaveValue("SW1A 1AA");
    expect(screen.getByLabelText("Currency")).toHaveValue("GBP");
  });

  it("submits comma-separated seller IDs as Browse exclusions", async () => {
    createSearch.mockResolvedValue({ id: "job-1" });
    render(<SearchForm onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "12345" } });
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
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "12345" } });
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), {
      target: { value: "sameSeller, SAMESeller" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Start search" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Seller IDs must be unique.");
    expect(createSearch).not.toHaveBeenCalled();
  });

  it("saves and restores all search settings in a browser-local preset", async () => {
    render(<SearchForm onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: "Cards" } });
    fireEvent.change(screen.getByLabelText("Marketplace"), { target: { value: "EBAY_GB" } });
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "11450" } });
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), { target: { value: "seller-one, seller-two" } });
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "40" } });
    fireEvent.change(screen.getByLabelText("Sales window"), { target: { value: "15" } });
    fireEvent.change(screen.getByLabelText("Minimum sales"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Maximum sales"), { target: { value: "8" } });
    fireEvent.change(screen.getByLabelText("Candidate limit"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("API call budget"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved on this device.");
    fireEvent.change(screen.getByLabelText("Marketplace"), { target: { value: "EBAY_US" } });
    fireEvent.change(screen.getByLabelText("Category ID"), { target: { value: "12345" } });
    fireEvent.change(screen.getByLabelText("Ship-to postal / ZIP code"), { target: { value: "94105" } });
    fireEvent.change(screen.getByLabelText("Exclude eBay sellers"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Minimum item price"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Maximum item price"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Sales window"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Minimum sales"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Maximum sales"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Candidate limit"), { target: { value: "25" } });
    fireEvent.change(screen.getByLabelText("API call budget"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Saved presets"), { target: { value: "Cards" } });
    fireEvent.click(screen.getByRole("button", { name: "Load preset" }));

    expect(screen.getByLabelText("Marketplace")).toHaveValue("EBAY_GB");
    expect(screen.getByLabelText("Category ID")).toHaveValue("11450");
    expect(screen.getByLabelText("Ship-to postal / ZIP code")).toHaveValue("SW1A 1AA");
    expect(screen.getByLabelText("Currency")).toHaveValue("GBP");
    expect(screen.getByLabelText("Exclude eBay sellers")).toHaveValue("seller-one, seller-two");
    expect(screen.getByLabelText("Minimum item price")).toHaveValue(10);
    expect(screen.getByLabelText("Maximum item price")).toHaveValue(40);
    expect(screen.getByLabelText("Sales window")).toHaveValue("15");
    expect(screen.getByLabelText("Minimum sales")).toHaveValue(3);
    expect(screen.getByLabelText("Maximum sales")).toHaveValue(8);
    expect(screen.getByLabelText("Candidate limit")).toHaveValue(12);
    expect(screen.getByLabelText("API call budget")).toHaveValue(30);
  });
});
