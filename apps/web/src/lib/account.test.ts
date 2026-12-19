import { expect, it, vi } from "vitest";
import { resolveAccount } from "./account";

vi.mock("@/auth", () => ({ auth: vi.fn(), googleConfigured: () => true }));

it("rejects unauthenticated requests in accounts mode even with an asserted account", async () => {
  vi.stubEnv("HUNT_AUTH_MODE", "accounts");
  const { auth } = await import("@/auth");
  const { currentAccount } = await import("./account");
  const headers = new Headers({ "x-hunt-account": "forged" });
  try {
    vi.mocked(auth as () => Promise<unknown>).mockResolvedValueOnce(null);
    await expect(currentAccount(headers)).rejects.toMatchObject({ status: 401 });
    const id = "b".repeat(64);
    vi.mocked(auth as () => Promise<unknown>).mockResolvedValueOnce({
      expires: "2030-01-01", huntProvider: "google", huntAccountId: id,
    });
    await expect(currentAccount(headers)).resolves.toBe(id);
  } finally {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  }
});

it("never treats a missing or local Vercel auth mode as anonymous live access", () => {
  vi.stubEnv("VERCEL", "1");
  try {
    for (const mode of [undefined, "local"]) {
      vi.stubEnv("HUNT_AUTH_MODE", mode);
      expect(() => resolveAccount(new Headers())).toThrow("Account authentication is unconfigured.");
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("matches the Python account hash and rejects an untrusted assertion", () => {
  vi.stubEnv("HUNT_AUTH_MODE", "gateway");
  vi.stubEnv("HUNT_AUTH_GATEWAY_SECRET", "x".repeat(32));
  try {
    const headers = new Headers({ "x-hunt-account": "abc", "x-hunt-gateway-secret": "x".repeat(32) });
    expect(resolveAccount(headers)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    headers.set("x-hunt-gateway-secret", "incorrect");
    expect(() => resolveAccount(headers)).toThrow("Sign in to access Hunt.");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("requires a verified session in Google mode and ignores gateway headers", async () => {
  vi.stubEnv("HUNT_AUTH_MODE", "google");
  const headers = new Headers({ "x-hunt-account": "forged" });
  const { currentAccount } = await import("./account");
  const { auth } = await import("@/auth");
  try {
    vi.mocked(auth as () => Promise<unknown>).mockResolvedValueOnce(null);
    await expect(currentAccount(headers)).rejects.toMatchObject({ status: 401 });
    const id = "a".repeat(64);
    vi.mocked(auth as () => Promise<unknown>).mockResolvedValueOnce({ expires: "2030-01-01", huntAccountId: id });
    await expect(currentAccount(headers)).resolves.toBe(id);
  } finally {
    vi.unstubAllEnvs();
  }
});
