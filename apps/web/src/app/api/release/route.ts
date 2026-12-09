import { demoModeEnabled } from "@/lib/demo-fixtures";

export function GET() {
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  return Response.json({
    backend: "nextjs",
    mode: demoModeEnabled() ? "demo" : "live",
    revision: commit && /^[a-f0-9]{40}$/i.test(commit) ? commit.slice(0, 12) : null,
  }, { headers: { "Cache-Control": "no-store" } });
}
