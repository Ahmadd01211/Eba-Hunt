import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { Client } from "pg";

const messages = new Map<string, string>();
const emails: string[] = [];
const inbox = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/mail") { res.writeHead(400).end(); return; }
  let body = "";
  for await (const chunk of req) body += chunk;
  const { to, text } = JSON.parse(body);
  const link = text.split("\n").find((line: string) => line.startsWith("http://127.0.0.1:3153/"));
  if (!link || !emails.includes(to)) { res.writeHead(400).end(); return; }
  messages.set(to, link);
  res.writeHead(200).end();
});

test.beforeAll(async () => {
  inbox.listen(3154, "127.0.0.1");
  await once(inbox, "listening");
});
test.afterAll(async () => {
  inbox.close();
  if (!emails.length) return;
  const db = new Client({ connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt" });
  await db.connect();
  try {
    await db.query("DELETE FROM jobs WHERE account_id IN (SELECT account_id FROM password_accounts WHERE email = ANY($1))", [emails]);
    await db.query("DELETE FROM pending_signups WHERE email = ANY($1)", [emails]);
    await db.query("DELETE FROM password_accounts WHERE email = ANY($1)", [emails]);
  } finally { await db.end(); }
});

const password = "only a local test passphrase";
const nextPassword = "a replacement local passphrase";

async function signup(page: Page) {
  const email = randomUUID() + "@example.invalid";
  emails.push(email);
  await page.goto("/signup");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect.poll(() => messages.get(email)?.includes("/verify-email#")).toBe(true);
  await page.goto(messages.get(email)!);
  await page.getByLabel("Password", { exact: true }).fill(password);
  expect(new URL(page.url()).hash).toBe("");
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
  return email;
}

async function login(page: Page, email: string, secret: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("accounts isolate searches, the reset link is single-use, and old sessions expire", async ({ page, browser }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  const email = await signup(page);
  await login(page, email, password);
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  const response = await page.request.post("/api/searches", {
    headers: { "Idempotency-Key": randomUUID() },
    data: { marketplace: "EBAY_US", currency: "USD", category_id: "31388", destination_zip: "10001",
      candidate_depth: 5, max_api_calls: 1, sales_windows: [{ days: 30 }] },
  });
  expect(response.status()).toBe(202);
  const path = "/api/searches/" + (await response.json()).id;
  expect((await page.request.get(path)).status()).toBe(200);
  const other = await browser.newContext({ baseURL: "http://127.0.0.1:3153" });
  try {
    const second = await other.newPage();
    const differentEmail = await signup(second);
    await login(second, differentEmail, password);
    await expect(second.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect((await second.request.get(path)).status()).toBe(404);
    await second.getByRole("button", { name: "Account menu" }).click();
    await second.getByRole("button", { name: "Sign out" }).click();
    await expect(second).toHaveURL(/\/login$/);
    expect((await second.request.get(path)).status()).toBe(401);

    await second.getByRole("link", { name: "Forgot password?" }).click();
    await second.getByLabel("Email address").fill(email);
    await second.getByRole("button", { name: "Send reset link" }).click();
    await expect(second.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await expect.poll(() => messages.get(email)?.includes("/reset-password#")).toBe(true);
    const url = messages.get(email)!;
    for (let attempt = 0; attempt < 2; attempt++) {
      await second.goto("/login");
      await second.goto(url);
      await second.getByLabel("New password", { exact: true }).fill(nextPassword);
      await second.getByLabel("Confirm new password", { exact: true }).fill(nextPassword);
      await second.getByRole("button", { name: "Save password" }).click();
      await expect(second.getByRole("heading", { name: attempt ? "This link is unavailable" : "Password updated" })).toBeVisible();
    }
    expect((await page.request.get(path)).status()).toBe(401);
    await login(second, email, password);
    await expect(second.getByRole("alert").filter({ hasText: "incorrect" })).toBeVisible();
    await login(second, email, nextPassword);
    await expect(second.getByRole("button", { name: "Account menu" })).toBeVisible();
    expect((await second.request.get(path)).status()).toBe(200);
  } finally { await other.close(); }
});

test("public forms and sample workspace fit phones without calling live providers", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const api: string[] = [];
  page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/")) api.push(request.url()); });
  for (const route of ["/login", "/signup", "/forgot-password", "/reset-password", "/verify-email", "/demo"]) {
    await page.goto(route);
    await expect(page.getByRole("heading").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole("button", { name: /^Filters/ }).first().click();
  await page.getByRole("combobox", { name: "Category", exact: true }).selectOption("31388");
  await page.getByRole("button", { name: "Search listings" }).click();
  await expect(page.getByText("Fujifilm X-T30 II").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(api).toEqual([]);
});
