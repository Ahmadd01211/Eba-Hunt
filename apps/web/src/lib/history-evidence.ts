import type { components } from "./api-types.generated";

type Request = components["schemas"]["CollectionRequest"];
type Window = components["schemas"]["WindowEvidence"];
type Condition = components["schemas"]["ConditionResult"];

function unknown(start: string, end: string): Window {
  return { start, end, observed_units: null, complete: false, trustworthy: false, reason_codes: ["history_unavailable"] };
}

export function alignHistory(payload: Request, response: unknown): Window[] {
  const windows = (response as { windows?: unknown } | null)?.windows;
  return payload.windows.map(({ days }) => {
    const end = new Date(payload.window_end).toISOString();
    const start = new Date(Date.parse(end) - days * 86400000).toISOString();
    if (!Array.isArray(windows)) return unknown(start, end);
    const matching = windows.filter((window) => window && typeof window === "object" &&
      typeof window.start === "string" && /(?:Z|\+00:00)$/.test(window.start) &&
      typeof window.end === "string" && /(?:Z|\+00:00)$/.test(window.end) &&
      Date.parse(window.start) === Date.parse(start) && Date.parse(window.end) === Date.parse(end));
    const window = matching[0];
    if (matching.length !== 1 || typeof window.complete !== "boolean" || typeof window.trustworthy !== "boolean" ||
        (window.observed_units !== null && (!Number.isSafeInteger(window.observed_units) || window.observed_units < 0)) ||
        (window.trustworthy && window.observed_units === null) || (window.complete && !window.trustworthy)) {
      return unknown(start, end);
    }
    const reasonCodes = Array.isArray(window.reason_codes)
      ? window.reason_codes.filter((reason: unknown): reason is string => typeof reason === "string" && /^[a-z0-9_]{1,64}$/.test(reason))
      : [];
    return { start, end, complete: window.complete, trustworthy: window.trustworthy,
      observed_units: window.observed_units, reason_codes: reasonCodes };
  });
}

export function historyConditions(window: Window, minimum: number | null, maximum: number | null): Condition[] {
  const count = window.trustworthy ? window.observed_units : null;
  const conditions: Condition[] = [];
  if (minimum !== null) {
    const state = count === null ? "unresolved" : count >= minimum ? "pass" : window.complete ? "fail" : "unresolved";
    conditions.push({ name: "sales_minimum", state, reason: state === "unresolved" ? "history_unavailable_or_incomplete" : "sales_minimum_compared" });
  }
  if (maximum !== null) {
    const state = count === null ? "unresolved" : count > maximum ? "fail" : window.complete ? "pass" : "unresolved";
    conditions.push({ name: "sales_maximum", state, reason: state === "unresolved" ? "history_unavailable_or_incomplete" : "sales_maximum_compared" });
  }
  return conditions;
}
