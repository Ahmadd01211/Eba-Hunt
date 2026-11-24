import { fireEvent, render, screen } from "@testing-library/react";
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
});
