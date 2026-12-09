import { auth, googleConfigured, signOut } from "@/auth";
import ResearchWorkspace from "@/components/ResearchWorkspace";
import { demoModeEnabled } from "@/lib/demo-fixtures";

export default async function HomePage() {
  if (demoModeEnabled() || process.env.HUNT_AUTH_MODE !== "google") return <ResearchWorkspace />;

  const configured = googleConfigured();
  const session = configured ? await auth() : null;
  if (!session || !("huntAccountId" in session) || !session.huntAccountId) {
    return (
      <main style={{ maxWidth: 480, margin: "5rem auto", padding: "1.5rem" }}>
        <h1>Sign in to Hunt</h1>
        <p>Sign in to start a search and access your saved results.</p>
        {configured ? <a href="/api/auth/signin?callbackUrl=%2F">Continue with Google</a>
          : <p>Google sign-in is being configured. Please try again later.</p>}
      </main>
    );
  }

  return (
    <>
      <form action={async () => {
        "use server";
        await signOut({ redirectTo: "/" });
      }} style={{ display: "flex", justifyContent: "flex-end", padding: "0.75rem 1rem" }}>
        <button type="submit">Sign out</button>
      </form>
      <ResearchWorkspace />
    </>
  );
}
