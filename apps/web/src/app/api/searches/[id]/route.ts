import { NextResponse } from "next/server";

import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";
import { demoModeEnabled, demoSearchJob } from "@/lib/demo-fixtures";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ ...demoSearchJob, id });
  try {
    return forwardJson(await forwardToBusinessApi(`/v1/searches/${encodeURIComponent(id)}`));
  } catch {
    return NextResponse.json({ detail: "The search service is unavailable." }, { status: 503 });
  }
}
