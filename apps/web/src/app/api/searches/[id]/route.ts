import { NextResponse } from "next/server";

import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";
import { demoModeEnabled, demoSearchJob } from "@/lib/demo-fixtures";

import { AccountError, resolveAccount } from "@/lib/account";
import { readOwnedSearch } from "@/lib/search-repository";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ ...demoSearchJob, id });
  try {
    if (process.env.HUNT_NEXTJS_BACKEND === "true" || process.env.HUNT_NEXTJS_SEARCH_READS === "true") {
      const view = await readOwnedSearch(id, resolveAccount(request.headers));
      return NextResponse.json(view ?? { detail: "search_not_found" }, {
        status: view ? 200 : 404,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return forwardJson(await forwardToBusinessApi(`/v1/searches/${encodeURIComponent(id)}`));
  } catch (error) {
    if (error instanceof AccountError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "The search service is unavailable." }, { status: 503 });
  }
}
