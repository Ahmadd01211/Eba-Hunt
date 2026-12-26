// @vitest-environment node
import { Client } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import { adminOverview, adminListings, isAdmin } from "./admin";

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
  expect(await adminListings(null, "", 1, { query })).toBeNull();
  expect(await adminListings("b".repeat(64), "", 1, { query })).toBeNull();
  expect(query).not.toHaveBeenCalled();
});

it.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("pages all marketplace listings and searches literal titles and IDs without exposing private fields", async () => {
  vi.stubEnv("HUNT_ADMIN_ACCOUNT_ID", owner);
  const db = new Client({ connectionString: "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt" });
  await db.connect();
  try {
    await db.query(`
      CREATE TEMP TABLE marketplace_offers AS SELECT 'EBAY_US' AS marketplace, n::text AS item_id,
        CASE WHEN n = 26 THEN 'epid:555' END AS product_key, now() AS observed_at,
        jsonb_build_object('title', CASE WHEN n = 26 THEN 'Camera 50%' ELSE 'Tripod' END) AS listing_json,
        'private' AS destination_zip FROM generate_series(1,26) n
    `);
    const first = await adminListings(owner, "", 1, db);
    const last = await adminListings(owner, "", 2, db);
    expect(first?.total).toBe(26);
    expect(first?.items).toHaveLength(25);
    expect(last?.items).toHaveLength(1);
    expect(new Set([...first!.items, ...last!.items].map(row => row.item_id)).size).toBe(26);
    expect(first!.items[0]).not.toHaveProperty("destination_zip");
    for (const q of ["camera", "26", "%", "epid:555"]) {
      expect((await adminListings(owner, q, 1, db))?.items.map(row => row.item_id)).toEqual(["26"]);
    }
    expect((await adminListings(owner, "absent", 1, db))?.total).toBe(0);
  } finally { await db.end(); }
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
