import type { components } from "./api-types.generated";

type ListingResult = components["schemas"]["ListingResult"];
type EvidenceWindow = NonNullable<ListingResult["windows"]>[number];

const headers = [
  "item_id",
  "title",
  "url",
  "filter_decision",
  "condition_evidence",
  "price",
  "currency",
  "shipping",
  "estimated_delivery_start",
  "estimated_delivery_end",
  "window_start",
  "window_end",
  "observed_units",
  "evidence_status",
  "trustworthy",
  "page_count",
  "page_references",
  "reason_codes",
];

function safeCell(value: string | number | boolean | null | undefined): string {
  let text = value == null ? "" : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function rowFor(
  result: ListingResult,
  window: EvidenceWindow | null,
): (string | number | boolean | null | undefined)[] {
  const conditions = result.conditions.map(({ name, state, reason }) => `${name}:${state}:${reason}`).join(" | ");
  const status = !window || window.observed_units == null
    ? "unavailable"
    : !window.trustworthy
      ? "untrusted"
    : window.complete
      ? "complete"
      : "incomplete";
  const reasons = [...new Set(window?.reason_codes ?? [])].join("|");
  return [
    result.listing.item_id,
    result.listing.title,
    result.listing.url,
    result.decision,
    conditions,
    result.listing.price,
    result.listing.currency,
    result.listing.shipping,
    result.listing.estimated_delivery_start,
    result.listing.estimated_delivery_end,
    window?.start,
    window?.end,
    window?.observed_units,
    status,
    window?.trustworthy ?? false,
    window?.page_refs?.length ?? 0,
    (window?.page_refs ?? []).join("|"),
    reasons,
  ];
}

export function resultsToCsv(results: ListingResult[]): string {
  const rows = [headers, ...results.flatMap((result) => {
    const evidenceWindows = result.windows ?? [];
    const windows: (EvidenceWindow | null)[] = evidenceWindows.length ? evidenceWindows : [null];
    return windows.map((window) => rowFor(result, window));
  })];
  return rows.map((row) => row.map(safeCell).join(",")).join("\r\n");
}

export function downloadResultsCsv(results: ListingResult[], searchId?: string): void {
  const fileId = searchId?.replace(/[^A-Za-z0-9_-]/g, "") || "results";
  const blob = new Blob(["\uFEFF", resultsToCsv(results)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `hunt-${fileId}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
