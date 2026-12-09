import { expect, it, vi } from "vitest";
import { resolveAccount } from "./account";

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
