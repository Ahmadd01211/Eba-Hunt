import type { JobView } from "@/lib/api-types";

const labels: Record<JobView["state"], string> = {
  queued: "Waiting to start",
  running: "Search in progress",
  completed: "Search complete",
  partial: "Partial results",
  failed: "Search could not finish",
};

const reasons: Record<string, string> = {
  invalid_search_request: "Invalid search settings. Check the filters and search again.",
  deadline_exceeded: "The search reached its time limit. Try a smaller category.",
  ebay_account_quota_reached: "Your eBay request allowance has been reached. Try again later.",
  ebay_global_quota_reached: "Hunt reached its shared eBay request allowance. Try again later.",
  ebay_quota_unavailable: "Hunt could not check its eBay request allowance. Try again shortly.",
  ebay_rate_limited: "eBay temporarily limited requests. Try again later.",
  api_budget_exhausted: "The search reached its API call limit.",
  candidate_depth_reached: "The search reached its listing limit.",
  taxonomy_limit: "The search reached its category limit. Choose a narrower category.",
  browse_offset_limit: "eBay’s limit on available result pages was reached.",
  discovery_unavailable: "Hunt could not retrieve listings from eBay. Try again shortly.",
  enrichment_unavailable: "Some listing details could not be retrieved from eBay.",
  oauth_network_error: "Hunt could not connect to eBay to authenticate. Try again shortly.",
  search_mode_not_migrated: "This search mode is unavailable. Choose different filters.",
};

export function JobProgress({ job }: { job: JobView }) {
  const codes = new Set(job.reason_codes);
  const active = job.state === "queued" || job.state === "running";
  const incomplete = job.truncated || job.state === "failed" || job.state === "partial";
  const messages = [...codes].filter(code => !["demo_fixture_data", "previous_listings_skipped"].includes(code))
    .map(code => reasons[code] ?? code.replaceAll("_", " "));
  return <div role="status" className="job-progress">
    <span>{labels[job.state]}</span>
    {codes.has("demo_fixture_data") && <span className="sample-label"> · Sample data</span>}
    {(active || incomplete) && <p>{job.progress.discovered} discovered · {job.progress.evaluated} evaluated · {job.progress.matched} matches · {job.progress.unverified} need review</p>}
    {messages.map(message => <p key={message}>{message}</p>)}
    {incomplete && !messages.length && <p>Some listings could not be checked. Try again later.</p>}
  </div>;
}
