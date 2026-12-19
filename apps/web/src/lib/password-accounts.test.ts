// @vitest-environment node
import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { database } from "./search-repository";

const deliveries = vi.hoisted(() => [] as (() => Promise<void>)[]);
vi.mock("next/server", () => ({ after: (callback: () => Promise<void>) => deliveries.push(callback) }));

async function finishResponse() {
  await Promise.all(deliveries.splice(0).map((deliver) => deliver()));
}

const password = "a strong test passphrase";
const other = "another random phrase";

beforeEach(() => {
  vi.stubEnv("HUNT_AUTH_MODE", "accounts");
  vi.stubEnv("HUNT_DEMO_MODE", undefined);
  vi.stubEnv("AUTH_SECRET", randomUUID());
  vi.stubEnv("HUNT_DATABASE_URL", "postgresql://hunt:local-dev-only@127.0.0.1:54329/hunt");
  vi.stubEnv("HUNT_APP_URL", "http://127.0.0.1:3020");
  vi.stubEnv("HUNT_TEST_MAIL_URL", "http://127.0.0.1:3021/mail");
  for (const name of ["VERCEL", "VERCEL_URL", "RESEND_API_KEY", "HUNT_MAIL_FROM"]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  deliveries.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("disables password access in local, gateway, demo and incomplete hosted configurations", async () => {
  const { passwordConfigured } = await import("./password-accounts");
  expect(passwordConfigured()).toBe(true);
  vi.stubEnv("HUNT_AUTH_MODE", "google");
  expect(passwordConfigured()).toBe(true);
  vi.stubEnv("HUNT_DEMO_MODE", "true");
  expect(passwordConfigured()).toBe(false);
  vi.stubEnv("HUNT_DEMO_MODE", undefined);
  for (const mode of [undefined, "local", "gateway"]) {
    vi.stubEnv("HUNT_AUTH_MODE", mode);
    expect(passwordConfigured()).toBe(false);
  }
  vi.stubEnv("HUNT_AUTH_MODE", "accounts");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("AUTH_SECRET", "short");
  expect(passwordConfigured()).toBe(false);
});

it("allows a test sink only when both endpoints are explicit loopback and outside Vercel", async () => {
  const { mailConfigured } = await import("./password-accounts");
  expect(mailConfigured()).toBe(true);
  vi.stubEnv("HUNT_TEST_MAIL_URL", "http://localhost.example.org/mail");
  expect(mailConfigured()).toBe(false);
  vi.stubEnv("HUNT_TEST_MAIL_URL", "http://127.0.0.1:3021/mail");
  vi.stubEnv("VERCEL", "1");
  expect(mailConfigured()).toBe(false);
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("HUNT_APP_URL", "https://example.org");
  expect(mailConfigured()).toBe(false);
  vi.stubEnv("HUNT_TEST_MAIL_URL", undefined);
  vi.stubEnv("HUNT_MAIL_FROM", "Hunt <noreply@example.org>");
  vi.stubEnv("RESEND_API_KEY", randomUUID());
  expect(mailConfigured()).toBe(true);
  vi.stubEnv("HUNT_APP_URL", "http://example.org");
  expect(mailConfigured()).toBe(false);
  vi.stubEnv("HUNT_APP_URL", undefined);
  vi.stubEnv("VERCEL_URL", "sample.vercel.app");
  expect(mailConfigured()).toBe(true);
});

it("rejects malformed addresses, short or oversized passwords, and invalid tokens before querying", async () => {
  const { registerAccount, verifyAccount, resetPassword } = await import("./password-accounts");
  for (const email of ["", "a@", "x y@example.org", "a@example.org\nb@example.org", "x".repeat(250) + "@example.org"]) {
    await expect(registerAccount(email, password)).rejects.toMatchObject({ code: "email" });
  }
  for (const bad of ["", "x".repeat(11), "🔐".repeat(6), "a".repeat(129)]) {
    await expect(registerAccount("test@example.org", bad)).rejects.toMatchObject({ code: "password" });
  }
  await expect(verifyAccount("bad", password)).rejects.toMatchObject({ code: "token" });
  await expect(resetPassword("", password)).rejects.toMatchObject({ code: "token" });
});

describe.skipIf(process.env.HUNT_TEST_POSTGRES !== "1")("PostgreSQL email accounts", () => {
  let email: string;
  let messages: { to: string; text: string }[];
  beforeEach(() => {
    email = randomUUID() + "@example.invalid";
    messages = [];
    vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
      if (String(url) !== "http://127.0.0.1:3021/mail" || options.redirect !== "error") {
        throw new Error("Unexpected mail transport");
      }
      messages.push(JSON.parse(String(options.body)));
      return new Response(null, { status: 202 });
    });
  });
  afterEach(async () => {
    await database().query("DELETE FROM password_accounts WHERE email = $1", [email]);
    await database().query("DELETE FROM pending_signups WHERE email = $1", [email]);
  });

  async function lastToken(path: string) {
    await finishResponse();
    const message = messages.at(-1);
    expect(message?.to).toBe(email);
    const url = new URL(message!.text.match(/http:\/\/\S+/)![0]);
    expect(url.origin + url.pathname + url.search).toBe("http://127.0.0.1:3020/" + path);
    return new URLSearchParams(url.hash.slice(1)).get("token")!;
  }

  it("binds each verification to its pending password and keeps a verified account immutable on retry", async () => {
    const { registerAccount, verifyAccount, authenticatePassword } = await import("./password-accounts");
    await registerAccount("  " + email.toUpperCase() + " ", password);
    expect(messages).toHaveLength(0);
    const first = await lastToken("verify-email");
    const pending = await database().query("SELECT * FROM pending_signups WHERE email = $1", [email]);
    expect(pending.rows[0].token_hash).toBe(createHash("sha256").update(first).digest("hex"));
    expect(JSON.stringify(pending.rows)).not.toContain(password);
    expect(await authenticatePassword(email, password)).toBeNull();
    await registerAccount(email, other);
    const second = await lastToken("verify-email");
    expect(second).not.toBe(first);
    await expect(verifyAccount(first, other)).rejects.toMatchObject({ code: "verification" });
    await verifyAccount(first, password);
    await expect(verifyAccount(first, password)).rejects.toMatchObject({ code: "token" });
    await expect(verifyAccount(second, other)).rejects.toMatchObject({ code: "token" });
    await expect(registerAccount(email, other)).resolves.toBeUndefined();
    await finishResponse();
    expect(messages).toHaveLength(2);
    expect(await authenticatePassword(email, other)).toBeNull();
    expect(await authenticatePassword(email.toUpperCase(), password)).toMatchObject({
      id: expect.stringMatching(/^[a-f0-9]{64}$/), email, credentialVersion: 1,
    });
  });

  it("rejects expired links and never discloses an unknown address in recovery results", async () => {
    const { registerAccount, verifyAccount, requestPasswordReset, resetPassword } = await import("./password-accounts");
    await expect(requestPasswordReset(email)).resolves.toBeUndefined();
    await finishResponse();
    expect(messages).toHaveLength(0);
    await registerAccount(email, password);
    await database().query("UPDATE pending_signups SET expires_at = now() WHERE email = $1", [email]);
    await expect(verifyAccount(await lastToken("verify-email"), password)).rejects.toMatchObject({ code: "token" });
    await registerAccount(email, other);
    await verifyAccount(await lastToken("verify-email"), other);
    await expect(requestPasswordReset(email)).resolves.toBeUndefined();
    const token = await lastToken("reset-password");
    const reset = await database().query(
      "SELECT reset_hash, reset_expires_at BETWEEN now() + interval '29 minutes' AND now() + interval '30 minutes' AS valid FROM password_accounts WHERE email = $1", [email],
    );
    expect(reset.rows[0]).toEqual({ reset_hash: createHash("sha256").update(token).digest("hex"), valid: true });
    await database().query("UPDATE password_accounts SET reset_expires_at = now() WHERE email = $1", [email]);
    await expect(resetPassword(token, password)).rejects.toMatchObject({ code: "token" });
  });

  it("lets one concurrent reset succeed, revokes prior sessions, and rejects replay", async () => {
    const { registerAccount, verifyAccount, requestPasswordReset, resetPassword, authenticatePassword, passwordSessionValid } = await import("./password-accounts");
    await registerAccount(email, password);
    await verifyAccount(await lastToken("verify-email"), password);
    const account = (await authenticatePassword(email, password))!;
    expect(await passwordSessionValid(account.id, account.credentialVersion)).toBe(true);
    await requestPasswordReset(email);
    const token = await lastToken("reset-password");
    await expect(resetPassword(token, "short")).rejects.toMatchObject({ code: "password" });
    const results = await Promise.allSettled([resetPassword(token, other), resetPassword(token, other)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(resetPassword(token, password)).rejects.toMatchObject({ code: "token" });
    expect(await passwordSessionValid(account.id, account.credentialVersion)).toBe(false);
    expect(await authenticatePassword(email, password)).toBeNull();
    expect(await authenticatePassword(email, other)).toMatchObject({ id: account.id, credentialVersion: 2 });
  });

  it("limits parallel requests per normalized address and throttles login independently", async () => {
    const { registerAccount, verifyAccount, requestPasswordReset, authenticatePassword } = await import("./password-accounts");
    await registerAccount(email, password);
    await verifyAccount(await lastToken("verify-email"), password);
    for (const fn of [requestPasswordReset, (address: string) => registerAccount(address, password)]) {
      const attempts = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => fn(i % 2 ? email : email.toUpperCase())));
      expect(attempts.some((r) => r.status === "rejected" && r.reason.code === "rate")).toBe(true);
    }
    for (let i = 0; i < 8; i++) expect(await authenticatePassword(email, other)).toBeNull();
    expect(await authenticatePassword(email, password)).toBeNull();
  }, 15000);
});
