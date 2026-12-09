import "server-only";

import { alignHistory } from "./history-evidence";
import type { components } from "./api-types.generated";

export async function collectHistory(payload: components["schemas"]["CollectionRequest"]) {
  const raw = process.env.HUNT_COLLECTOR_URL;
  const token = process.env.HUNT_COLLECTOR_TOKEN ?? "";
  if (process.env.HUNT_ENABLE_HISTORY !== "true" || !raw || token.length < 32) {
    return alignHistory(payload, null);
  }
  try {
    const url = new URL(raw);
    if (url.username || url.password ||
        (url.protocol !== "https:" && (process.env.VERCEL === "1" || url.protocol !== "http:"))) {
      return alignHistory(payload, null);
    }
    const remaining = Math.min(15000, Date.parse(payload.deadline) - Date.now());
    if (!Number.isFinite(remaining) || remaining <= 0) return alignHistory(payload, null);
    const response = await fetch(new URL("/v1/collections", url), {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(remaining),
      cache: "no-store",
    });
    return alignHistory(payload, response.ok ? await response.json() : null);
  } catch {
    return alignHistory(payload, null);
  }
}
