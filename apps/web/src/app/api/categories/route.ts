import { NextResponse } from "next/server";

import { demoCategories, demoModeEnabled } from "@/lib/demo-fixtures";
import { loadEbayCategories } from "@/lib/ebay-categories";
import { AccountError } from "@/lib/account";
import { EbayError } from "@/lib/ebay-client";

export async function GET(request: Request) {
  const marketplace = new URL(request.url).searchParams.get("marketplace") ?? "";
  if (!/^[A-Z0-9_]{1,32}$/.test(marketplace)) {
    return NextResponse.json({ detail: "Choose a supported marketplace." }, { status: 400 });
  }
  if (demoModeEnabled()) return NextResponse.json({ marketplace, categories: demoCategories });
  try {
    const categories = await loadEbayCategories(marketplace, request.headers);
    return NextResponse.json({ marketplace, categories }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof EbayError || error instanceof AccountError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "The category service is unavailable." }, { status: 503 });
  }
}
