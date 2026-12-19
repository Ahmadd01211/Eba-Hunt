import type { CategoryNode, JobView, SearchRequest } from "./api-types";

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function readResponse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof body?.detail === "string" ? body.detail : `Request failed (${response.status})`;
    throw new ApiError(detail, response.status);
  }
  return body as T;
}

export async function createSearch(input: SearchRequest, key: string, sample = false): Promise<JobView> {
  if (sample) return (await import("./sample-search")).createSample(input);
  const response = await fetch("/api/searches", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(input),
    cache: "no-store",
  });
  return readResponse<JobView>(response);
}

export async function getSearch(id: string, sample = false): Promise<JobView> {
  if (sample) {
    const saved = (await import("./sample-search")).readSample(id);
    if (!saved) throw new ApiError("Sample search unavailable.", 404);
    return saved;
  }
  const response = await fetch(`/api/searches/${encodeURIComponent(id)}`, { cache: "no-store" });
  return readResponse<JobView>(response);
}

export async function getCategories(marketplace: string, sample = false): Promise<CategoryNode[]> {
  if (sample) return (await import("./sample-search")).sampleCategories;
  const response = await fetch(`/api/categories?marketplace=${encodeURIComponent(marketplace)}`, {
    cache: "no-store",
  });
  const body = await readResponse<{ categories: CategoryNode[] }>(response);
  return body.categories;
}
