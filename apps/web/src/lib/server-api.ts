import "server-only";

import { headers } from "next/headers";

const businessApiUrl = (process.env.HUNT_BUSINESS_API_URL ?? "http://127.0.0.1:8000").replace(
  /\/$/,
  "",
);

export async function forwardToBusinessApi(path: string, init?: RequestInit): Promise<Response> {
  const forwarded = new Headers(init?.headers);
  if (process.env.HUNT_AUTH_MODE === "gateway") {
    const incoming = await headers();
    if (init?.method === "POST" && incoming.get("sec-fetch-site") === "cross-site") {
      return Response.json({ detail: "Cross-site requests are unavailable." }, { status: 403 });
    }
    for (const header of ["x-hunt-account", "x-hunt-gateway-secret"]) {
      const value = incoming.get(header);
      if (value) forwarded.set(header, value);
    }
  }
  return fetch(`${businessApiUrl}${path}`, {
    ...init,
    headers: forwarded,
    cache: "no-store",
    redirect: "manual",
  });
}

export function forwardJson(response: Response): Response {
  const retryAfter = response.headers.get("Retry-After");
  return new Response(response.body, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "application/json",
      "Cache-Control": "no-store",
      ...(retryAfter ? { "Retry-After": retryAfter } : {}),
    },
  });
}
