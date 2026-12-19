import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { demoSearchJob } from "@/lib/demo-fixtures";
import { JobProgress } from "./JobProgress";

it.each([
  ["invalid_search_request", /invalid.*filters/i],
  ["deadline_exceeded", /time limit/i],
  ["discovery_unavailable", /could not retrieve listings/i],
  ["candidate_depth_reached", /listing limit/i],
  ["api_budget_exhausted", /API call limit/i],
])("explains %s even when a failed job is not marked truncated", (reason, message) => {
  render(<JobProgress job={{ ...demoSearchJob, state: "failed", reason_codes: [reason], truncated: false }} />);
  expect(screen.getByRole("status")).toHaveTextContent(message);
});
