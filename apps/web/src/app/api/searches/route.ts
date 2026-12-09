import { NextResponse } from "next/server";

import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";
import { demoModeEnabled, demoSearchJob } from "@/lib/demo-fixtures";

import { AccountError, resolveAccount } from "@/lib/account";
import { parseSearchRequest, SearchInputError } from "@/lib/search-input";
import { createOwnedSearch, SearchConflict } from "@/lib/search-repository";

export async function POST(request: Request) {
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return NextResponse.json({ detail: "A valid request key is required." }, { status: 400 });
  }
  const body = await request.text();
  if (body.length > 100_000) {
    return NextResponse.json({ detail: "Search request is too large." }, { status: 413 });
  }
  if (demoModeEnabled()) {
    try {
      const parsedBody: unknown = JSON.parse(body);
      if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
        throw new Error("invalid_body");
      }
      return NextResponse.json(demoSearchJob, { status: 202 });
    } catch {
      return NextResponse.json({ detail: "Invalid demo search request." }, { status: 400 });
    }
  }
  try {
    if (process.env.HUNT_NEXTJS_BACKEND === "true" || process.env.HUNT_NEXTJS_SEARCH_WRITES === "true") {
      if (request.headers.get("sec-fetch-site") === "cross-site") {
        return NextResponse.json({ detail: "Cross-site requests are unavailable." }, { status: 403 });
      }
      const account = resolveAccount(request.headers);
      const input = parseSearchRequest(JSON.parse(body));
      const view = await createOwnedSearch(input, idempotencyKey, account);
      return NextResponse.json(view, {
        status: 202,
        headers: { Location: "/api/searches/" + view.id, "Cache-Control": "no-store" },
      });
    }
    const response = await forwardToBusinessApi("/v1/searches", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body,
    });
    return forwardJson(response);
  } catch (error) {
    if (error instanceof AccountError || error instanceof SearchConflict || error instanceof SearchInputError) {
      const status = error instanceof AccountError ? error.status : error instanceof SearchConflict ? 409 : 422;
      return NextResponse.json({ detail: error.message }, { status });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ detail: "Invalid search request." }, { status: 422 });
    }
    return NextResponse.json({ detail: "The search service is unavailable." }, { status: 503 });
  }
}
