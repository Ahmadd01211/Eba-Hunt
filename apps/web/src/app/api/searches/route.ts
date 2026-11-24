import { NextResponse } from "next/server";

import { forwardJson, forwardToBusinessApi } from "@/lib/server-api";
import { demoModeEnabled, demoSearchJob } from "@/lib/demo-fixtures";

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
    const response = await forwardToBusinessApi("/v1/searches", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body,
    });
    return forwardJson(response);
  } catch {
    return NextResponse.json({ detail: "The search service is unavailable." }, { status: 503 });
  }
}
