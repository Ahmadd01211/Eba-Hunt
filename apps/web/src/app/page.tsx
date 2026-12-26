import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth, googleConfigured, signOut } from "@/auth";
import ResearchWorkspace from "@/components/ResearchWorkspace";
import { AccountError, resolveAccount } from "@/lib/account";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import { passwordConfigured } from "@/lib/password-accounts";
import { isAdmin, recordGoogleAccount } from "@/lib/admin";

async function endSession() {
  "use server";
  await signOut({ redirectTo: "/login" });
}

export default async function HomePage() {
  if (demoModeEnabled()) return <ResearchWorkspace />;
  const mode = process.env.HUNT_AUTH_MODE ?? "local";
  if (mode === "local" && process.env.VERCEL !== "1") return <ResearchWorkspace />;
  if (mode === "gateway") {
    try {
      const owner = resolveAccount(new Headers(await headers()));
      if (owner) return <ResearchWorkspace accountId={owner} provider="gateway" />;
    } catch (error) {
      if (!(error instanceof AccountError)) throw error;
    }
    return <main className="gateway-notice"><h1>Sign in to Hunt</h1><p>Open Hunt through your organization’s sign-in portal.</p></main>;
  }
  if (!["google", "accounts"].includes(mode) || (!googleConfigured() && !passwordConfigured())) redirect("/login");
  const session = await auth();
  const owner = session && "huntAccountId" in session ? session.huntAccountId : null;
  if (!session || typeof owner !== "string" || !/^[a-f0-9]{64}$/.test(owner)) redirect("/login");
  const provider = "huntProvider" in session && session.huntProvider === "credentials" ? "credentials" : "google";
  if (provider === "google") await recordGoogleAccount(owner);
  return <ResearchWorkspace accountId={owner} admin={isAdmin(owner)} email={session.user?.email ?? undefined}
    provider={provider} signOutAction={endSession} />;
}
