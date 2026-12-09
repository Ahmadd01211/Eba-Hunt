import { googleConfigured, handlers } from "@/auth";

export function GET(request: Parameters<typeof handlers.GET>[0]) {
  if (process.env.HUNT_AUTH_MODE !== "google" || !googleConfigured()) return new Response(null, { status: 404 });
  return handlers.GET(request);
}

export function POST(request: Parameters<typeof handlers.POST>[0]) {
  if (process.env.HUNT_AUTH_MODE !== "google" || !googleConfigured()) return new Response(null, { status: 404 });
  return handlers.POST(request);
}
