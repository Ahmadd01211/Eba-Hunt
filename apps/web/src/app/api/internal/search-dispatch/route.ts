import { createHash, timingSafeEqual } from "node:crypto";
import { getEbayClient, reserveEbayQuota } from "@/lib/ebay-categories";
import { collectHistory } from "@/lib/history-client";
import { database } from "@/lib/search-repository";
import { pruneExpiredData } from "@/lib/retention";
import { runBrowseSearch } from "@/lib/search-runner";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(request: Request) {
  if (process.env.HUNT_NEXTJS_BACKEND !== "true" && process.env.HUNT_NEXTJS_DISPATCH !== "true") return new Response(null, { status: 404 });
  const secret = process.env.CRON_SECRET ?? "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const actual = request.headers.get("authorization") ?? "";
  if (secret.length < 32 || !timingSafeEqual(digest(actual), digest("Bearer " + secret))) {
    return new Response(null, { status: 401 });
  }

  try {
    const db = database();
    const available = await db.query<{ id: string }>(`
      SELECT id FROM jobs
      WHERE runner = 'nextjs' AND (
        state = 'queued' OR (state = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= now()))
      )
      ORDER BY created_at, id LIMIT 1
    `);
    const id = available.rows[0]?.id;
    const processed = id ? await runBrowseSearch(db, id, getEbayClient(), reserveEbayQuota, collectHistory) : false;
    if (process.env.HUNT_NEXTJS_BACKEND === "true") await pruneExpiredData(db);
    return Response.json({ processed: processed === true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ detail: "Search dispatch unavailable." }, { status: 503 });
  }
}
