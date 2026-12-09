import { expect, it } from "vitest";
import { alignHistory, historyConditions } from "./history-evidence";

const request = {
  job_id: "1", item_id: "123456789", max_requests: 1, deadline: "2026-12-09T12:00:00Z",
  window_end: "2026-12-09T00:00:00Z", windows: [{ days: 1, minimum: 3, maximum: 9 }],
};
const partial = {
  start: "2026-12-08T00:00:00Z", end: request.window_end,
  observed_units: 4, complete: false, trustworthy: true,
};

it("uses trustworthy partial history only as a lower bound", () => {
  const [window] = alignHistory(request, { windows: [partial] });
  expect(historyConditions(window, 3, 9).map(({ state }) => state)).toEqual(["pass", "unresolved"]);
});

it("rejects duplicate windows and contradictory complete evidence", () => {
  for (const windows of [[partial, partial], [{ ...partial, complete: true, trustworthy: false }]]) {
    const [window] = alignHistory(request, { windows });
    expect(window.observed_units).toBeNull();
    expect(historyConditions(window, 3, 9).map(({ state }) => state)).toEqual(["unresolved", "unresolved"]);
  }
});
