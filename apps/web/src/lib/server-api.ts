import "server-only";

const businessApiUrl = (process.env.HUNT_BUSINESS_API_URL ?? "http://127.0.0.1:8000").replace(
  /\/$/,
  "",
);

export async function forwardToBusinessApi(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${businessApiUrl}${path}`, {
    ...init,
    cache: "no-store",
    redirect: "manual",
  });
}

export function forwardJson(response: Response): Response {
  return new Response(response.body, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "application/json",
      "Cache-Control": "no-store",
    },
  });
}
