import type { JobView } from "@/lib/api-types";

const labels: Record<JobView["state"], string> = {
  queued: "Waiting to start",
  running: "Search in progress",
  completed: "Search complete",
  partial: "Search finished with partial results",
  failed: "Search could not finish",
};

export function JobProgress({ job }: { job: JobView }) {
  const { progress } = job;
  const reasons = new Set(job.reason_codes);
  let stopMessage = "This search could only check part of the available listings.";
  if (reasons.has("ebay_account_quota_reached")) {
    stopMessage = "Your eBay request allowance has been reached. Saved results are still available.";
  } else if (reasons.has("ebay_global_quota_reached")) {
    stopMessage = "Hunt reached its shared eBay request allowance. Try again later.";
  } else if (reasons.has("ebay_quota_unavailable")) {
    stopMessage = "Hunt could not check its eBay request allowance. Try again shortly.";
  } else if (reasons.has("api_budget_exhausted")) {
    stopMessage = "This search reached its API call limit. Results may be incomplete.";
  } else if (reasons.has("candidate_depth_reached")) {
    stopMessage = "This search reached its listing limit. There may be more listings to evaluate.";
  } else if (reasons.has("oauth_network_error")) {
    stopMessage = "Hunt could not connect to eBay to authenticate. Try again shortly.";
  }
  return <section className="job-progress" aria-live="polite" aria-label="Search progress">
    <div className="progress-heading"><div><p className="eyebrow">SEARCH STATUS</p><h2>{labels[job.state]}</h2></div><span className={`state-pill state-${job.state}`}>{job.state}</span></div>
    <div className="progress-stats"><span><strong>{progress.discovered}</strong> discovered</span><span><strong>{progress.evaluated}</strong> evaluated</span><span><strong>{progress.matched}</strong> matches</span><span><strong>{progress.unverified}</strong> need review</span></div>
    {job.truncated && <p className="notice">{stopMessage}</p>}
    {job.reason_codes?.length ? <p className="reason-line">{job.reason_codes.map((reason) => reason.replaceAll("_", " ")).join(" · ")}</p> : null}
  </section>;
}
