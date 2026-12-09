import { NextResponse } from "next/server";
import { demoModeEnabled } from "@/lib/demo-fixtures";

import { AccountError, currentAccount } from "@/lib/account";
import { EbayError } from "@/lib/ebay-client";
import { savedOffers } from "@/lib/offers";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ products: {} });
  try {
    const products = await savedOffers(id, await currentAccount(request.headers));
    return NextResponse.json({ products }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AccountError || error instanceof EbayError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "Saved offers are unavailable." }, { status: 503 });
  }
}
