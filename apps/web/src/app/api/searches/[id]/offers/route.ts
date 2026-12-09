import { NextResponse } from "next/server";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import { offerBrowserId } from "@/lib/offer-browser";
import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";

import { AccountError, resolveAccount } from "@/lib/account";
import { EbayError } from "@/lib/ebay-client";
import { savedOffers } from "@/lib/offers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ products: {} });
  try {
    if (process.env.HUNT_NEXTJS_BACKEND === "true" || process.env.HUNT_NEXTJS_OFFERS === "true") {
      const products = await savedOffers(id, resolveAccount(request.headers));
      return NextResponse.json({ products }, { headers: { "Cache-Control": "no-store" } });
    }
    await offerBrowserId();
    return forwardJson(await forwardToBusinessApi(`/v1/searches/${id}/offers`));
  } catch (error) {
    if (error instanceof AccountError || error instanceof EbayError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "Saved offers are unavailable." }, { status: 503 });
  }
}
