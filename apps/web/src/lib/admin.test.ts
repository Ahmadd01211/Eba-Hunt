// @vitest-environment node
import { Client } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { adminOverview, isAdmin } from "./admin";

const owner = "a".repeat(64);
afterEach(() => vi.unstubAllEnvs());

it("fails closed before querying for anonymous or non-admin accounts", async () => {
  const query = vi.fn();
  vi.stubEnv("HUNT_ADMIN_ACCOUNT_ID", "");
  expect(isAdmin(owner)).toBe(false);
  vi.stubEnv("HUNT_ADMIN_ACCOUNT_ID", owner);
  expect(isAdmin(owner)).toBe(true);
  expect(isAdmin(owner.slice(1))).toBe(false);
  expect(await adminOverview(null, { query })).toBeNull();
  expect(await adminOverview("b".repeat(64), { query })).toBeNull();
  expect(query).not.toHaveBeenCalled();
});

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("counts distinct identities and products separately from unlinked listings", async () => {
  vi.stubEnv("HUNT_ADMIN_ACCOUNT_ID", owner);
  const db = new Client({ connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt" });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE google_accounts (account_id text PRIMARY KEY);
      CREATE TEMP TABLE password_accounts (account_id text PRIMARY KEY);
      CREATE TEMP TABLE jobs (account_id text, created_at timestamptz);
      CREATE TEMP TABLE marketplace_offers (product_key text, observed_at timestamptz);
      INSERT INTO google_accounts VALUES (repeat('a',64));
      INSERT INTO password_accounts VALUES (repeat('b',64));
      INSERT INTO jobs VALUES (repeat('a',64),now()),(repeat('a',64),now()),(NULL,now());
      INSERT INTO marketplace_offers VALUES ('epid:1',now()),('epid:1',now()),('epid:2',now()-interval '1 day'),(NULL,now());
    `);
    expect(await adminOverview(owner, db)).toMatchObject({ users: 2, google: 1, email: 1,
      products: 2, listings: 4, unlinked: 1, fresh: 3, active: 1 });
  } finally { await db.end(); }
});
