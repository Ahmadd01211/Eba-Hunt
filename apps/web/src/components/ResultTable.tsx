import type { ListingResult } from "@/lib/api-types";

type Props = { results: ListingResult[] };

function reasonLabel(code: string) {
  const labels: Record<string, string> = {
    pagination_unavailable: "Pagination unavailable",
    history_unavailable: "History unavailable",
    history_blocked: "History access blocked",
    history_rate_limited: "History rate limited",
    history_incomplete: "History incomplete",
  };
  return labels[code] ?? code.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function evidenceLabel(result: ListingResult) {
  const window = result.windows?.[0];
  if (!window || !window.trustworthy || window.observed_units === null || window.observed_units === undefined) {
    return { primary: "Unavailable", detail: "No trustworthy sales total is available." };
  }
  if (window.complete) return { primary: `${window.observed_units} units · complete window`, detail: "All pages in this window were verified." };
  return { primary: `At least ${window.observed_units} observed · incomplete total`, detail: "Incomplete total" };
}

function ResultGroup({ title, results }: Props & { title: string }) {
  if (!results.length) return null;
  return <section className="result-group"><h3>{title}<span>{results.length}</span></h3><div className="table-scroll"><table><thead><tr><th scope="col">Product</th><th scope="col">Filter decision</th><th scope="col">Sales total coverage</th><th scope="col">Price</th><th scope="col">Evidence notes</th></tr></thead><tbody>{results.map((result) => {
    const evidence = evidenceLabel(result);
    const reasons = [...new Set([...(result.windows ?? []).flatMap((window) => window.reason_codes ?? []), ...(result.conditions ?? []).filter((condition) => condition.state === "unresolved").map((condition) => condition.name)])];
    const decisionLabel = result.decision === "verified_match" ? "Verified match" : result.decision === "unverified" ? "Unverified" : "Rejected";
    const coverage = result.windows?.length
      ? result.windows.map((window) => `${window.start.slice(0, 10)} to ${window.end.slice(0, 10)} · ${window.page_refs?.length ?? 0} page(s)`).join("; ")
      : "No history window recorded";
    return <tr key={result.listing.item_id}><td><a href={result.listing.url} target="_blank" rel="noreferrer">{result.listing.title}</a><small>Item {result.listing.item_id}</small></td><td><span className={`decision decision-${result.decision}`}>{decisionLabel}</span></td><td><strong>{evidence.primary}</strong><small>{evidence.detail}<br />Window / pages: {coverage}</small></td><td>{result.listing.price == null ? "—" : `${result.listing.currency ?? ""} ${result.listing.price}`}</td><td>{reasons.length ? <ul>{reasons.map((reason) => <li key={reason}>{reasonLabel(reason)}</li>)}</ul> : <span className="muted">No coverage issues reported</span>}</td></tr>;
  })}</tbody></table></div></section>;
}

export function ResultTable({ results }: Props) {
  const groups = [
    { title: "Verified matches", items: results.filter((result) => result.decision === "verified_match") },
    { title: "Needs review", items: results.filter((result) => result.decision === "unverified") },
    { title: "Does not match", items: results.filter((result) => result.decision === "rejected") },
  ];
  if (!results.length) return <div className="empty-results"><span aria-hidden="true">⌕</span><h3>No product results yet</h3><p>Start a search to see products and their sales evidence here.</p></div>;
  return <div className="results-list">{groups.map((group) => <ResultGroup key={group.title} title={group.title} results={group.items} />)}</div>;
}
