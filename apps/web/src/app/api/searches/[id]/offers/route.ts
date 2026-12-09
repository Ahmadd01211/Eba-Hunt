import { NextResponse } from "next/server";
import { demoModeEnabled } from "@/lib/demo-fixtures";
import { offerBrowserId } from "@/lib/offer-browser";
import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ products: {} });
  try {
    await offerBrowserId();
    return forwardJson(await forwardToBusinessApi(`/v1/searches/${id}/offers`));
  } catch {
    return NextResponse.json({ detail: "Saved offers are unavailable." }, { status: 503 });
  }
}
