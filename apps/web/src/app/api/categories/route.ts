import { NextResponse } from "next/server";

import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";
import { demoCategories, demoModeEnabled } from "@/lib/demo-fixtures";

export async function GET(request: Request) {
  const marketplace = new URL(request.url).searchParams.get("marketplace") ?? "";
  if (!/^[A-Z0-9_]{1,32}$/.test(marketplace)) {
    return NextResponse.json({ detail: "Choose a supported marketplace." }, { status: 400 });
  }
  if (demoModeEnabled()) return NextResponse.json({ marketplace, categories: demoCategories });
  try {
    const response = await forwardToBusinessApi(
      `/v1/categories?marketplace=${encodeURIComponent(marketplace)}`,
    );
    return forwardJson(response);
  } catch {
    return NextResponse.json({ detail: "The category service is unavailable." }, { status: 503 });
  }
}
