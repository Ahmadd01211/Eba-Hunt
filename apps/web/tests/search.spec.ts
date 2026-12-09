import { expect, test, type Page } from "@playwright/test";

const id = "65aa87bf-9876-4da4-8895-807bad99c75b";

function job(state: "queued" | "running" | "completed" | "partial" | "failed", results: unknown[] = []) {
  return {
    id, state, budget_used: 3, truncated: false, reason_codes: [], results,
    progress: { discovered: 1, evaluated: 1, matched: 1, rejected: 0, unverified: 0 },
  };
}

const listing = {
  listing: { item_id: "327446274870", title: "Vintage collectible figure", url: "https://www.ebay.com/itm/327446274870", price: "12.50", shipping: "0", currency: "USD", estimated_delivery_start: "2026-12-03", estimated_delivery_end: "2026-12-07" },
  conditions: [{ name: "sales_minimum", state: "pass", reason: "observed lower bound meets minimum" }],
  decision: "verified_match",
  windows: [{ start: "2026-11-17T00:00:00Z", end: "2026-11-24T00:00:00Z", observed_units: 27, complete: false, trustworthy: true, page_refs: ["page:1"], reason_codes: ["pagination_unavailable"] }],
};

async function setup(page: Page) {
  await page.route("**/api/categories**", (route) => route.fulfill({ json: { categories: [{ category: { categoryId: "11450", categoryName: "Clothing" }, leafCategoryTreeNode: true }] } }));
}

test("submits a search, follows progress, and renders partial evidence", async ({ page }) => {
  await setup(page);
  await page.route("**/api/searches", async (route) => {
    if (route.request().method() === "POST") return route.fulfill({ status: 202, json: job("queued") });
    return route.continue();
  });
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Search complete")).toBeVisible();
  await expect(page.getByText("At least 27 observed · incomplete total")).toBeVisible();
  await expect(page.getByText("Pagination unavailable")).toBeVisible();
});

test("submits seller exclusions with the search request", async ({ page }) => {
  await setup(page);
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/searches", async (route) => {
    if (route.request().method() === "POST") {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: job("queued") });
    }
    return route.continue();
  });
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByLabel("Exclude eBay sellers").fill("badSeller, seller-2");
  await page.getByLabel("Seller feedback score").fill("100");
  await page.getByRole("combobox", {name: /^Brand/}).selectOption("unbranded");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Search complete")).toBeVisible();
  expect(submitted?.exclude_sellers).toEqual(["badSeller", "seller-2"]);
  expect(submitted?.minimum_seller_score).toBe(100);
  expect(submitted?.brand_filter).toBe("unbranded");
});

test("submits the estimated delivery window and shows the returned estimate", async ({ page }) => {
  await setup(page);
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/searches", async (route) => {
    if (route.request().method() === "POST") {
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 202, json: job("queued") });
    }
    return route.continue();
  });
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByLabel("Estimated delivery days").fill("5");
  await page.getByLabel("Delivery days comparison").selectOption("lte");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Search complete")).toBeVisible();

  expect(submitted?.delivery_days).toBe(5);
  expect(submitted?.delivery_operator).toBe("lte");
  await expect(page.getByText("2026-12-03 to 2026-12-07")).toBeVisible();
});

test("downloads a CSV named for the current search", async ({ page }) => {
  await setup(page);
  await page.route("**/api/searches", (route) => route.fulfill({ status: 202, json: job("queued") }));
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Search complete")).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(`hunt-${id}.csv`);
});

test("saves search presets locally and restores them after reload", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Search name").fill("Cards");
  await expect(page.getByLabel("Marketplace")).toHaveValue("United States (eBay US)");
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByLabel("Exclude eBay sellers").fill("seller-one, seller-two");
  await page.getByLabel("Minimum item price").fill("10");
  await page.getByLabel("Maximum item price").fill("40");
  await page.getByLabel("Estimated delivery days").fill("5");
  await page.getByLabel("Delivery days comparison").selectOption("lte");
  await page.getByLabel("Candidate limit").fill("12");
  await page.getByLabel("API call budget").fill("30");
  await page.getByRole("button", { name: "Save search" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved on this device.");
  await page.reload();
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Saved searches").selectOption("Cards");
  await page.getByRole("button", { name: "Apply search" }).click();
  await expect(page.getByLabel("Category", {exact: true})).toHaveValue("11450");
  await expect(page.getByLabel("Ship-to postal / ZIP code")).toHaveValue("10001");
  await expect(page.getByLabel("Exclude eBay sellers")).toHaveValue("seller-one, seller-two");
  await expect(page.getByLabel("Minimum item price")).toHaveValue("10");
  await expect(page.getByLabel("Maximum item price")).toHaveValue("40");
  await expect(page.getByLabel("Estimated delivery days")).toHaveValue("5");
  await expect(page.getByLabel("Delivery days comparison")).toHaveValue("lte");
  await expect(page.getByLabel("Candidate limit")).toHaveValue("12");
  await expect(page.getByLabel("API call budget")).toHaveValue("30");
  await expect(page.getByText("Reuse your filters next time. Saved in this browser.")).toBeVisible();
  await page.getByRole("button", { name: "Delete search" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved search deleted.");
  await page.reload();
  await expect(page.getByLabel("Saved searches").locator("option", { hasText: "Cards" })).toHaveCount(0);
});

test("keeps blocked history unverified and unavailable, never zero", async ({ page }) => {
  await setup(page);
  await page.route("**/api/searches", (route) => route.fulfill({ status: 202, json: job("queued") }));
  const unverified = { ...listing, decision: "unverified", windows: [{ ...listing.windows[0], observed_units: null, complete: false, trustworthy: false, reason_codes: ["history_blocked", "history_unavailable"] }] };
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("partial", [unverified]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Unverified", { exact: true })).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText("0 units", { exact: false })).toHaveCount(0);
  await expect(page.getByText("History access blocked")).toBeVisible();
});

test("sorts displayed results by trustworthy observed sales lower bounds", async ({ page }) => {
  await setup(page);
  await page.addInitScript(({ key, savedId }) => localStorage.setItem(key, savedId), { key: "hunt.last-search-id", savedId: id });
  const higherDemand = {
    ...listing,
    listing: { ...listing.listing, item_id: "222222222222", title: "Higher demand", url: "https://www.ebay.com/itm/222222222222", price: "30.00" },
    windows: [{ ...listing.windows[0], observed_units: 50 }],
  };
  const untrusted = {
    ...listing,
    listing: { ...listing.listing, item_id: "333333333333", title: "Untrusted demand", url: "https://www.ebay.com/itm/333333333333", price: null },
    windows: [{ ...listing.windows[0], observed_units: 999, trustworthy: false }],
  };
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing, higherDemand, untrusted]) }));
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  const table = page.getByRole("table");
  await expect(table.getByRole("link").nth(0)).toHaveText("Vintage collectible figure");
  await page.getByLabel("Sort results").selectOption("sales-descending");
  await expect(table.getByRole("link").nth(0)).toHaveText("Higher demand");
  await expect(table.getByRole("link").nth(1)).toHaveText("Vintage collectible figure");
  await expect(table.getByRole("link").nth(2)).toHaveText("Untrusted demand");
  await expect(page.getByText("At least 50 observed · incomplete total")).toBeVisible();
});

test("blocks inverted numeric ranges before sending", async ({ page }) => {
  await setup(page);
  let submitted = false;
  await page.route("**/api/searches", (route) => { submitted = true; return route.fulfill({ status: 202, json: job("queued") }); });
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByLabel("Minimum item price").fill("20");
  await page.getByLabel("Maximum item price").fill("10");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.locator(".form-error")).toContainText("Minimum price must be less than or equal to maximum price.");
  expect(submitted).toBe(false);
});

test("shows a network error and preserves the restored results", async ({ page }) => {
  await setup(page);
  await page.addInitScript(({ key, savedId }) => localStorage.setItem(key, savedId), { key: "hunt.last-search-id", savedId: id });
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.route("**/api/searches", (route) => route.abort());
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await expect(page.getByText("Vintage collectible figure")).toBeVisible();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.locator(".form-error")).toContainText("Could not start the search");
  await expect(page.getByText("Vintage collectible figure")).toBeVisible();
});

test("resumes a saved job after page reload", async ({ page }) => {
  await setup(page);
  let reads = 0;
  await page.addInitScript(({ key, savedId }) => localStorage.setItem(key, savedId), { key: "hunt.last-search-id", savedId: id });
  await page.route(`**/api/searches/${id}`, (route) => { reads += 1; return route.fulfill({ json: job("completed", [listing]) }); });
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await expect(page.getByText("Vintage collectible figure")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Vintage collectible figure")).toBeVisible();
  expect(reads).toBeGreaterThanOrEqual(2);
});

test("stops polling after a job reaches a terminal state", async ({ page }) => {
  await setup(page);
  let reads = 0;
  await page.addInitScript(({ key, savedId }) => localStorage.setItem(key, savedId), { key: "hunt.last-search-id", savedId: id });
  await page.route(`**/api/searches/${id}`, (route) => { reads += 1; return route.fulfill({ json: job("completed") }); });
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await expect(page.getByText("Search complete")).toBeVisible();
  await page.waitForTimeout(2300);
  expect(reads).toBe(1);
});

test("fits common phone and desktop widths without page overflow", async ({ page }) => {
  await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("keeps evidence table scrollable on a phone and exposes keyboard labels", async ({ page }) => {
  await setup(page);
  await page.addInitScript(({ key, savedId }) => localStorage.setItem(key, savedId), { key: "hunt.last-search-id", savedId: id });
  await page.route(`**/api/searches/${id}`, (route) => route.fulfill({ json: job("completed", [listing]) }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await expect(page.getByLabel("Category", {exact: true})).toBeVisible();
  await expect(page.getByText("Window / pages:")).toBeVisible();
  const overflow = await page.locator(".table-scroll").evaluate((node) => getComputedStyle(node).overflowX);
  expect(overflow).toBe("auto");
  await page.getByLabel("Category", {exact: true}).focus();
  await expect(page.getByLabel("Category", {exact: true})).toBeFocused();
});

test("demo profile clearly labels synthetic records and makes no live API dependency", async ({ page }) => {
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await expect(page.getByText("DEMO MODE · Sample records only · No live eBay requests")).toBeVisible();
  await page.getByLabel("Category", {exact: true}).selectOption("11450");
  await page.getByRole("button", { name: "Start search" }).click();
  await expect(page.getByText("Search complete")).toBeVisible();
  await expect(page.getByText("Demo collectible figure — partial history example")).toBeVisible();
  await expect(page.getByText("Demo collectible figure — unavailable history example")).toBeVisible();
  await expect(page.getByText("Unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText("1 of 2 listings have a catalog identifier")).toBeVisible();
  await page.getByRole("button", { name: /^New products/ }).click();
  await expect(page.getByRole("heading", { name: /^New matching products/ })).toBeVisible();
  await expect(page.getByText(/unavailable history example/)).toHaveCount(0);
});


test("submits a parent category with balancing enabled and no history thresholds", async ({page})=>{
  await page.route("**/api/categories**", route=>route.fulfill({json:{categories:[{category:{categoryId:"100",categoryName:"Collectibles"},childCategoryTreeNodes:[{category:{categoryId:"101",categoryName:"Cards"},leafCategoryTreeNode:true}]}]}}));
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/searches",route=>{submitted=route.request().postDataJSON(); return route.fulfill({status:202,json:job("completed")});});
  await page.goto("/");
  await page.locator("details.advanced-options > summary").click();
  await page.locator("details.search-presets > summary").click();
  await page.getByLabel("Search across subcategories").check();
  await page.getByLabel("Category",{exact:true}).selectOption("100");
  await page.getByRole("button",{name:"Start search"}).click();
  await expect.poll(()=>submitted?.balance_categories).toBe(true);
  expect(submitted?.category_id).toBe("100");
  expect(submitted?.sales_windows).toEqual([{days:30,minimum:null,maximum:null}]);
});


test("starts with a simple form and submits seller score conditions", async ({page})=>{
  await setup(page);
  let submitted: Record<string, unknown> | undefined;
  await page.route("**/api/searches", route=>{submitted=route.request().postDataJSON();return route.fulfill({status:202,json:job("completed")});});
  await page.goto("/");
  await expect(page.getByLabel("Search name")).not.toBeVisible();
  await expect(page.getByLabel("API call budget")).not.toBeVisible();
  await page.getByLabel("Category", {exact:true}).selectOption("11450");
  await page.getByLabel("Seller feedback score",{exact:true}).fill("500");
  await page.getByLabel("Seller score condition").selectOption("lte");
  await page.getByRole("button",{name:"Start search"}).click();
  await expect.poll(()=>submitted?.seller_score_operator).toBe("lte");
  expect(submitted?.minimum_seller_score).toBe(500);
});


test("desktop workspace keeps the primary search action in view",async({page})=>{
  await setup(page);await page.setViewportSize({width:1440,height:900});await page.goto("/");
  const button=page.getByRole("button",{name:"Start search"});
  const bounds=await button.boundingBox();expect(bounds).not.toBeNull();
  expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(900);
  await expect(page.getByRole("heading",{name:"Listing research"})).toBeVisible();
});
