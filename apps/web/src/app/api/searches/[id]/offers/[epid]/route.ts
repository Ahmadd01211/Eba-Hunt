import { NextResponse } from "next/server";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import { offerBrowserId } from "@/lib/offer-browser";
import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";

import { AccountError, resolveAccount } from "@/lib/account";
import { EbayError } from "@/lib/ebay-client";
import { OfferLimit, offerPage } from "@/lib/offers";

async function offers(request: Request, context: { params: Promise<{ id: string; epid: string }> }) {
  const { id, epid } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^(?:\d{1,20}|gtin-\d{14})$/.test(epid)) {
    return NextResponse.json({ detail: "Invalid offer lookup." }, { status: 400 });
  }
  if (demoModeEnabled()) {
    return NextResponse.json({ offers: [], has_more: false, cached: false });
  }
  const offset = new URL(request.url).searchParams.get("offset") ?? "0";
  if (!/^\d{1,4}$/.test(offset)) return NextResponse.json({ detail: "Invalid offer page." }, { status: 400 });
  if (request.method === "POST" && request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ detail: "Cross-site offer lookups are unavailable." }, { status: 403 });
  }
  try {
    if (process.env.HUNT_NEXTJS_BACKEND === "true" || process.env.HUNT_NEXTJS_OFFERS === "true") {
      const account = resolveAccount(request.headers);
      const product = epid.startsWith("gtin-") ? "gtin:" + epid.slice(5) : "epid:" + epid;
      const page = await offerPage(id, product, Number(offset), request.method === "POST", account, await offerBrowserId());
      return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
    }
    return forwardJson(await forwardToBusinessApi(`/v1/searches/${id}/offers/${epid}?offset=${offset}`, {
      method: request.method,
      headers: { "X-Hunt-Browser": await offerBrowserId() },
    }));
  } catch (error) {
    if (error instanceof OfferLimit) {
      return NextResponse.json({ detail: error.message }, { status: 429, headers: { "Retry-After": String(error.seconds) } });
    }
    if (error instanceof AccountError || error instanceof EbayError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "Offer lookup is unavailable." }, { status: 503 });
  }
}

export { offers as GET, offers as POST };
