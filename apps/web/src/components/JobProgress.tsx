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
  return <section className="job-progress" aria-live="polite" aria-label="Search progress">
    <div className="progress-heading"><div><p className="eyebrow">SEARCH STATUS</p><h2>{labels[job.state]}</h2></div><span className={`state-pill state-${job.state}`}>{job.state}</span></div>
    <div className="progress-stats"><span><strong>{progress.discovered}</strong> discovered</span><span><strong>{progress.evaluated}</strong> evaluated</span><span><strong>{progress.matched}</strong> matches</span><span><strong>{progress.unverified}</strong> need review</span></div>
    {job.truncated && <p className="notice">Search stopped at its configured budget. Results may be incomplete.</p>}
    {job.reason_codes?.length ? <p className="reason-line">{job.reason_codes.map((reason) => reason.replaceAll("_", " ")).join(" · ")}</p> : null}
  </section>;
}
