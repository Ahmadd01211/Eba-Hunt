"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { JobProgress } from "@/components/JobProgress";
import { ResultTable } from "@/components/ResultTable";
import { SearchForm } from "@/components/SearchForm";
import { ApiError, getSearch } from "@/lib/api";
import type { JobView } from "@/lib/api-types";

const STORAGE_KEY = "hunt.last-search-id";
function rememberSearch(id: string) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Search still works when browser storage is unavailable.
  }
}

const terminalStates = new Set<JobView["state"]>(["completed", "partial", "failed"]);

export default function HomePage() {
  const [job, setJob] = useState<JobView | null>(null);
  const [notice, setNotice] = useState("");
  const [loadingSaved, setLoadingSaved] = useState(true);
  const activeSearch = useRef<string | null>(null);
  const pendingSearch = useRef<string | null>(null);

  const refresh = useCallback(async (id: string, quiet = false) => {
    if (activeSearch.current !== id || pendingSearch.current === id) return;
    pendingSearch.current = id;
    try {
      const next = await getSearch(id);
      if (activeSearch.current !== id) return;
      setJob(next);
      setNotice("");
    } catch (error) {
      if (activeSearch.current !== id) return;
      if (error instanceof ApiError && error.status === 404) {
        activeSearch.current = null;
        setLoadingSaved(false);
        setJob(null);
        setNotice("");
        try {
          if (localStorage.getItem(STORAGE_KEY) === id) localStorage.removeItem(STORAGE_KEY);
        } catch {
          // Storage may be unavailable.
        }
        return;
      }
      setNotice(error instanceof ApiError ? error.message : "Could not refresh search status. Your last results are still shown.");
    } finally {
      if (pendingSearch.current === id) pendingSearch.current = null;
      if (!quiet && activeSearch.current === id) setLoadingSaved(false);
    }
  }, []);

  useEffect(() => {
    try {
      const savedId = localStorage.getItem(STORAGE_KEY);
      if (savedId) {
        activeSearch.current = savedId;
        void refresh(savedId);
        return;
      }
    } catch {
      // The browser can deny storage access.
    }
    setLoadingSaved(false);
  }, [refresh]);

  useEffect(() => {
    if (!job || terminalStates.has(job.state)) return;
    const timer = window.setInterval(() => void refresh(job.id, true), 2000);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.state, refresh]);

  const handleCreated = (created: JobView) => {
    activeSearch.current = created.id;
    rememberSearch(created.id);
    setLoadingSaved(false);
    setJob(created);
    setNotice("");
    void refresh(created.id, true);
    if (window.matchMedia("(max-width:1000px)").matches) window.setTimeout(() => document.getElementById("results")?.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth", block:"start"}), 100);
  };

  return <main className="shell">
    <a className="skip-link" href="#results">Skip to results</a>
    <header className="topbar"><a className="brand" href="/" aria-label="Hunt home"><span className="brand-mark">H</span><span>hunt<span className="brand-dot">.</span></span></a><nav aria-label="Main navigation"><a href="#search">Product research</a><a href="#results">Results</a></nav><span className="service-status"><i /> Research workspace</span></header>
    <section className="workspace-heading"><div><h1>Listing research</h1><p>Choose a category, then compare listings by price, seller feedback, and delivery.</p></div><span className="market-badge"><span aria-hidden="true">US</span> eBay United States <small>USD</small></span></section>
    <div className="research-workspace">
    <section id="search" className="panel search-panel" aria-label="Product filters"><SearchForm onCreated={handleCreated} /></section>
    <section id="results" className="results-section"><div className="section-title"><div><h2>Search results</h2></div>{job && <span className="job-id">Search {job.id.slice(0, 8)}</span>}</div>
      {loadingSaved && !job && <div className="loading-state">Restoring your latest searchâ€¦</div>}
      {notice && <div className="notice notice-error" role="status"><span>{notice}</span><button type="button" onClick={() => {
        const id = activeSearch.current;
        if (id) void refresh(id);
      }}>Retry</button></div>}
      {job && <><JobProgress job={job} />{job.results?.length || !terminalStates.has(job.state) || !job.reason_codes?.includes("previous_listings_skipped")
        ? <ResultTable results={job.results ?? []} relatedOffers={job.related_offers} searchId={job.id} searchHistory={job.search_history} loadSavedOffers={terminalStates.has(job.state)} />
        : <div className="empty-results"><h3>No unseen listings found</h3><p>Listings returned by earlier searches with the same settings were skipped. Try adjusting your filters or checking again later.</p></div>}</>}
      {!job && !loadingSaved && <ResultTable results={[]} />}
    </section>
    </div>
    <footer><span className="brand small"><span className="brand-mark">H</span><span>hunt<span className="brand-dot">.</span></span></span><p>Find products. Compare clearly.</p><span>eBay US listings | Prices and delivery can change.</span></footer>
  </main>;
}
