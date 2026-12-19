import { createHash, timingSafeEqual } from "node:crypto";

export class AccountError extends Error {
  constructor(readonly status: number, detail: string) {
    super(detail);
  }
}
const digest = (value: string) => createHash("sha256").update(value).digest();

export function resolveAccount(headers: Headers): string | null {
  const mode = process.env.HUNT_AUTH_MODE ?? "local";
  if (mode === "local" && process.env.VERCEL !== "1") return null;
  const expected = process.env.HUNT_AUTH_GATEWAY_SECRET ?? "";
  if (mode !== "gateway" || expected.length < 32) {
    throw new AccountError(503, "Account authentication is unconfigured.");
  }
  const secret = headers.get("x-hunt-gateway-secret") ?? "";
  const subject = headers.get("x-hunt-account") ?? "";
  if (!/^[!-~]{1,255}$/.test(subject) || !timingSafeEqual(digest(secret), digest(expected))) {
    throw new AccountError(401, "Sign in to access Hunt.");
  }
  return digest(subject).toString("hex");
}

export async function currentAccount(headers: Headers): Promise<string | null> {
  const mode = process.env.HUNT_AUTH_MODE;
  if (mode !== "google" && mode !== "accounts") return resolveAccount(headers);
  const { auth, googleConfigured } = await import("@/auth");
  const { passwordConfigured } = await import("./password-accounts");
  if (!googleConfigured() && !passwordConfigured()) {
    throw new AccountError(503, "Account authentication is unconfigured.");
  }
  const session = await auth();
  const id = session && "huntAccountId" in session ? session.huntAccountId : null;
  if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) {
    throw new AccountError(401, "Sign in to access Hunt.");
  }
  return id;
}
