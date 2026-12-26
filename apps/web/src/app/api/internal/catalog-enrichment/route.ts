import { createHash, timingSafeEqual } from "node:crypto";
import { enrichCatalog } from "@/lib/catalog-enrichment";
import { getEbayClient, reserveEbayQuota } from "@/lib/ebay-categories";
import { database } from "@/lib/search-repository";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (secret.length < 32 || !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest("Bearer " + secret))) {
    return new Response(null, { status: 401 });
  }
  if (process.env.HUNT_DEMO_MODE === "true") return new Response(null, { status: 204 });
  try {
    const client = getEbayClient();
    const stats = await enrichCatalog(database(), (market, id) =>
      client.legacyDetails(market, id, () => reserveEbayQuota("catalog-enrichment")), 75);
    return Response.json(stats, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ detail: "Catalog enrichment unavailable." }, { status: 503 });
  }
}
