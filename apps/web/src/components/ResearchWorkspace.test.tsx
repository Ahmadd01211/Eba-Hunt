import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { demoCategories, demoSearchJob } from "@/lib/demo-fixtures";
import ResearchWorkspace from "./ResearchWorkspace";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", async (url: string) => Response.json(
    url.startsWith("/api/categories") ? { categories: demoCategories } :
    url.endsWith("/offers") ? { products: {} } : demoSearchJob,
  ));
});
afterEach(() => vi.unstubAllGlobals());

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function fill(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}

it("isolates saved filters, latest results and the account menu when switching accounts", async () => {
  const { rerender } = render(<ResearchWorkspace accountId="one" provider="google" email="a@example.test" />);
  await screen.findByRole("option", { name: "Collectibles" });
  click("Account menu");
  expect(screen.getByText(/Google/)).toBeVisible();
  click("Account menu");
  fill("Category", "11450");
  fill("Ship to ZIP", "94105");
  fill("Max price", "40");
  click("Save search");
  fill("Search name", "Cards");
  click("Save");
  click("Search listings");
  await screen.findByText(/partial history example/);
  expect(screen.getByRole("heading", { name: "Collectibles" })).toBeVisible();
  fill("Ship to ZIP", "10001");
  expect(screen.getByText(/Shipping to 94105/)).toBeVisible();

  rerender(<ResearchWorkspace accountId="two" />);
  await screen.findByRole("option", { name: "Collectibles" });
  expect(screen.queryByText(/partial history example/)).toBeNull();
  click("Saved searches");
  expect(screen.getByText(/No saved searches/)).toBeVisible();
  expect(screen.queryByText("Cards")).toBeNull();

  rerender(<ResearchWorkspace accountId="one" />);
  await screen.findByText(/partial history example/);
  click("Reset");
  click("Saved searches");
  expect(screen.getByText("Cards")).toBeVisible();
  click("Apply filters");
  await screen.findByRole("option", { name: "Collectibles" });
  expect(screen.getByLabelText("Ship to ZIP")).toHaveValue("94105");
  expect(screen.getByLabelText("Max price")).toHaveValue(40);
  expect(screen.getByLabelText("Category")).toHaveValue("11450");
});

it("distinguishes a completed empty result from the initial instructions", async () => {
  localStorage.setItem("hunt.last-search-id", "empty");
  vi.stubGlobal("fetch", async (url: string) => Response.json(
    url.startsWith("/api/categories") ? { categories: demoCategories } :
    { ...demoSearchJob, id: "empty", results: [] },
  ));
  render(<ResearchWorkspace />);
  expect(await screen.findByText("No listings found")).toBeVisible();
});

it("offers sign-in again when restoring an expired session", async () => {
  localStorage.setItem("hunt.last-search-id", "expired");
  vi.stubGlobal("fetch", async (url: string) => url.startsWith("/api/categories")
    ? Response.json({ categories: demoCategories }) : new Response(null, { status: 401 }));
  render(<ResearchWorkspace />);
  expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login");
});
