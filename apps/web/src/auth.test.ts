// @vitest-environment node
import type { NextAuthConfig } from "next-auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Exercise the registered callbacks without Next's request/cookie context.
const { capture, valid } = vi.hoisted(() => ({
  capture: vi.fn((_config: NextAuthConfig) => ({})),
  valid: vi.fn(),
}));
vi.mock("next-auth", () => ({ default: capture }));
vi.mock("./lib/password-accounts", () => ({
  passwordConfigured: () => true, passwordSessionValid: valid, authenticatePassword: vi.fn(),
}));

beforeEach(() => {
  vi.stubEnv("HUNT_AUTH_MODE", "accounts");
  vi.stubEnv("HUNT_DEMO_MODE", undefined);
  vi.stubEnv("AUTH_SECRET", "x".repeat(32));
  vi.stubEnv("AUTH_GOOGLE_ID", "test");
  vi.stubEnv("AUTH_GOOGLE_SECRET", "test");
  vi.resetModules();
});
afterEach(() => vi.unstubAllEnvs());

async function registeredJwt() {
  await import("./auth");
  return capture.mock.calls[0][0].callbacks!.jwt!;
}

it("preserves Google's existing subject key even if a password identity uses the same email", async () => {
  const jwt = await registeredJwt();
  const token = await jwt({
    token: { email: "both@example.invalid" }, user: { id: "unused" },
    account: { provider: "google", providerAccountId: "123", type: "oidc" },
  });
  expect(token).toMatchObject({
    huntAccountId: "ce2d31cbf3c8945b0767c9f47a1fd655a58307c809f716c2be7a5cac1ecf6405",
    huntProvider: "google",
  });
});

it("keeps the credential owner and rejects the session after its server-side version changes", async () => {
  const jwt = await registeredJwt();
  const id = "d".repeat(64);
  valid.mockImplementation(async (owner, version) => owner === id && version === 4);
  const token = await jwt({
    token: { email: "both@example.invalid" }, user: { id, ...{ credentialVersion: 4 } },
    account: { provider: "credentials", providerAccountId: id, type: "credentials" },
  });
  expect(token).toMatchObject({ huntAccountId: id, huntProvider: "credentials" });
  if (!token) throw new Error("Expected a verified identity");
  expect(await jwt({ token, user: {}, account: null })).toMatchObject({ huntAccountId: id });
  valid.mockResolvedValue(false);
  expect(await jwt({ token, user: {}, account: null })).toBeNull();
});
