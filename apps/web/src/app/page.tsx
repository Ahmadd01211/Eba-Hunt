"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { JobProgress } from "@/components/JobProgress";
import { ResultTable } from "@/components/ResultTable";
import { SearchForm } from "@/components/SearchForm";
import { ApiError, getSearch } from "@/lib/api";
import type { JobView } from "@/lib/api-types";

const STORAGE_KEY = "hunt.last-search-id";
const terminalStates = new Set<JobView["state"]>(["completed", "partial", "failed"]);

export default function HomePage() {
  const [job, setJob] = useState<JobView | null>(null);
  const [notice, setNotice] = useState("");
  const [loadingSaved, setLoadingSaved] = useState(true);
  const requestInFlight = useRef(false);

  const refresh = useCallback(async (id: string, quiet = false) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    try {
      const next = await getSearch(id);
      setJob(next);
      setNotice("");
      if (terminalStates.has(next.state)) localStorage.setItem(STORAGE_KEY, next.id);
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : "Could not refresh search status. Your last results are still shown.");
    } finally {
      requestInFlight.current = false;
      if (!quiet) setLoadingSaved(false);
    }
  }, []);

  useEffect(() => {
    const savedId = localStorage.getItem(STORAGE_KEY);
    if (savedId) void refresh(savedId);
    else setLoadingSaved(false);
  }, [refresh]);

  useEffect(() => {
    if (!job || terminalStates.has(job.state)) return;
    const timer = window.setInterval(() => void refresh(job.id, true), 2000);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.state, refresh]);

  const handleCreated = (created: JobView) => {
    localStorage.setItem(STORAGE_KEY, created.id);
    setJob(created);
    setNotice("");
    void refresh(created.id, true);
  };

  return <main className="shell">
    <header className="topbar"><a className="brand" href="/" aria-label="Hunt home"><span className="brand-mark">H</span><span>hunt<span className="brand-dot">.</span></span></a><nav aria-label="Main navigation"><a href="#search">Product research</a><a href="#results">Results</a></nav><span className="service-status"><i /> Research workspace</span></header>
    <section className="hero"><div className="hero-copy"><p className="eyebrow">MARKET RESEARCH, WITH RECEIPTS</p><h1>Find products with<br /><span>real demand signals.</span></h1><p>Search eBay listings against your filters, then review sales history with clear coverage and uncertainty.</p><div className="hero-chips"><span>Filter results</span><span>Inspect sales evidence</span><span>Know what is missing</span></div></div><div className="hero-art" aria-hidden="true"><div className="art-orbit orbit-one"/><div className="art-orbit orbit-two"/><div className="art-card"><span className="art-card-icon">↗</span><span>Demand signal</span><strong>Evidence first</strong><div className="art-bars"><i/><i/><i/><i/><i/><i/><i/></div></div><div className="art-tag">Live search workflow</div></div></section>
    <section id="search" className="panel search-panel"><SearchForm onCreated={handleCreated} /></section>
    <section id="results" className="results-section"><div className="section-title"><div><p className="eyebrow">YOUR WORKSPACE</p><h2>Search results</h2></div>{job && <span className="job-id">Search {job.id.slice(0, 8)}</span>}</div>
      {loadingSaved && !job && <div className="loading-state">Restoring your latest search…</div>}
      {notice && <div className="notice notice-error" role="status"><span>{notice}</span><button type="button" onClick={() => job && void refresh(job.id)}>Retry</button></div>}
      {job && <><JobProgress job={job} /><ResultTable results={job.results ?? []} searchId={job.id} /></>}
      {!job && !loadingSaved && <ResultTable results={[]} />}
    </section>
    <footer><span className="brand small"><span className="brand-mark">H</span><span>hunt<span className="brand-dot">.</span></span></span><p>Product research built around transparent evidence.</p><span>History availability can vary by listing.</span></footer>
  </main>;
}
