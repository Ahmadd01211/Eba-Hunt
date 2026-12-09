import { NextResponse } from "next/server";

import { demoModeEnabled, demoSearchJob } from "@/lib/demo-fixtures";

import { AccountError, currentAccount } from "@/lib/account";
import { readOwnedSearch } from "@/lib/search-repository";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return NextResponse.json({ detail: "Invalid search ID." }, { status: 400 });
  if (demoModeEnabled()) return NextResponse.json({ ...demoSearchJob, id });
  try {
    const view = await readOwnedSearch(id, await currentAccount(request.headers));
    return NextResponse.json(view ?? { detail: "search_not_found" }, {
      status: view ? 200 : 404,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AccountError) {
      return NextResponse.json({ detail: error.message }, { status: error.status });
    }
    return NextResponse.json({ detail: "The search service is unavailable." }, { status: 503 });
  }
}
