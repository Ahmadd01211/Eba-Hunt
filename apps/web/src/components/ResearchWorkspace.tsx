"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HuntBrand } from "./HuntBrand";
import { JobProgress } from "./JobProgress";
import { ResultTable } from "./ResultTable";
import { activeFilters, SearchForm } from "./SearchForm";
import { Icon } from "./WorkspaceIcon";
import { ApiError, getSearch } from "@/lib/api";
import type { JobView } from "@/lib/api-types";
import {
  deleteSearchPreset, normalizePresetValues, readSearchPresets, scopedKey, type SearchPresetValues,
} from "@/lib/search-presets";

type WorkspaceProps = {
  admin?: boolean;
  accountId?: string;
  email?: string;
  provider?: string;
  signOutAction?: () => Promise<void>;
  sample?: boolean;
};

const terminal = new Set<JobView["state"]>(["completed", "partial", "failed"]);

function presetSummary(v: SearchPresetValues) {
  const price = v.minPrice && v.maxPrice ? `$${v.minPrice}–${v.maxPrice}` :
    v.maxPrice ? `Up to $${v.maxPrice}` : v.minPrice ? `From $${v.minPrice}` : "";
  const days = v.deliveryDays ? `Delivery ${v.deliveryOperator === "gt" ? "over" : "within"} ${v.deliveryDays} days` : "";
  return [v.categoryName || (v.categoryId && "Category " + v.categoryId), price,
    v.itemCondition === "new" ? "New" : v.itemCondition === "used" ? "Used" : "", days].filter(Boolean).join(" · ");
}

function SavedSearches({ accountId, apply }: {
  accountId?: string;
  apply: (values?: SearchPresetValues) => void;
}) {
  const [presets, setPresets] = useState(() => readSearchPresets(undefined, accountId));
  const [notice, setNotice] = useState("");
  return <section className="saved-searches">
    <h1 tabIndex={-1}>Saved searches</h1>
    <p>Saved in this browser{accountId ? " for your account" : ""}.</p>
    {notice && <p role="status">{notice}</p>}
    {!presets.length && <h2>No saved searches yet</h2>}
    {presets.map(({ name, values }) => <article key={name}>
      <details className="popup">
        <summary aria-label={`Options for ${name}`}>•••</summary>
        <div><button onClick={() => {
          const remaining = deleteSearchPreset(name, undefined, accountId);
          setPresets(remaining);
          setNotice(remaining.some(entry => entry.name === name) ? "Could not delete this search." : "Saved search deleted.");
        }}>Delete search</button></div>
      </details>
      <h2>{name}</h2>
      <p>{presetSummary(values)}</p>
      {values.marketplace === "EBAY_US" ? <button onClick={() => apply(values)}>Apply filters <Icon name="arrow" /></button>
        : <p>This saved search belongs to another marketplace.</p>}
    </article>)}
    <button className="primary" onClick={() => apply()}>New search <Icon name="arrow" /></button>
  </section>;
}

export default function ResearchWorkspace(props: WorkspaceProps) {
  return <Workspace key={props.accountId ?? ""} {...props} />;
}

function Workspace({ accountId, admin, email, provider, signOutAction, sample = false }: WorkspaceProps) {
  const storageKey = scopedKey("hunt.last-search-id", accountId);
  const filtersKey = scopedKey("hunt.last-filters", accountId);
  const [job, setJob] = useState<JobView>();
  const [submitted, setSubmitted] = useState<SearchPresetValues>();
  const [draft, setDraft] = useState<{ version: number; values?: SearchPresetValues }>({ version: 0 });
  const [notice, setNotice] = useState("");
  const [expired, setExpired] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [saved, setSaved] = useState(false);
  const [editing, setEditing] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const active = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const account = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const count = activeFilters(submitted);

  const refresh = useCallback(async (id: string) => {
    if (active.current !== id || pending.current === id) return;
    pending.current = id;
    try {
      const next = await getSearch(id, sample);
      if (active.current !== id) return;
      setJob(next);
      setNotice("");
    } catch (error) {
      if (active.current !== id) return;
      if (error instanceof ApiError && error.status === 404) {
        active.current = null;
        setJob(undefined);
        setSubmitted(undefined);
        setNotice("Your previous search is no longer available.");
        try {
          if (localStorage.getItem(storageKey) === id) {
            localStorage.removeItem(storageKey);
            localStorage.removeItem(filtersKey);
          }
        } catch { /* Storage may be blocked. */ }
      } else if (error instanceof ApiError && error.status === 401) {
        setExpired(true);
        setNotice("Your session has ended.");
      } else setNotice("Could not refresh the search. Check your connection and try again.");
    } finally {
      if (pending.current === id) pending.current = null;
      if (!active.current || active.current === id) setRestoring(false);
    }
  }, [filtersKey, storageKey, sample]);

  useEffect(() => {
    try {
      const id = localStorage.getItem(storageKey);
      if (id) {
        active.current = id;
        void refresh(id);
        const previous = JSON.parse(localStorage.getItem(filtersKey) ?? "null");
        const values = previous?.id === id && normalizePresetValues(previous.values);
        if (values) {
          setSubmitted(values);
          setDraft({ version: 1, values });
        }
        return;
      }
    } catch { /* Storage may be blocked or the last filter snapshot unreadable. */ }
    if (!active.current) setRestoring(false);
  }, [refresh, storageKey, filtersKey]);

  useEffect(() => {
    if (!job || terminal.has(job.state) || expired) return;
    const timer = window.setInterval(() => void refresh(job.id), 2000);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.state, expired, refresh]);

  useEffect(() => {
    if (!accountOpen) return;
    function dismiss(event: Event) {
      if (!account.current?.contains(event.target as Node)) setAccountOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [accountOpen]);

  function focusNext(selector: string) {
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>(selector)?.focus());
  }

  function navigate(showSaved: boolean) {
    setAccountOpen(false);
    setSaved(showSaved);
    setEditing(false);
    focusNext(showSaved ? ".saved-searches h1" : "#results");
  }

  function edit(values?: SearchPresetValues) {
    if (saved) setDraft(old => ({ version: old.version + 1, values }));
    setSaved(false);
    setEditing(true);
    focusNext(".search-form select");
  }

  function close() {
    setEditing(false);
    focusNext(".open-filters");
  }

  function created(next: JobView, values: SearchPresetValues) {
    active.current = next.id;
    try {
      localStorage.setItem(storageKey, next.id);
      localStorage.setItem(filtersKey, JSON.stringify({ id: next.id, values }));
    } catch { /* Continue without restoring this search on reload. */ }
    setRestoring(false);
    setSubmitted(values);
    setJob(next);
    setEditing(false);
    setNotice("");
    if (!terminal.has(next.state)) void refresh(next.id);
    focusNext("#results");
  }

  const initials = email?.split("@")[0].split(/[._+-]/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const method = sample ? "Sample workspace" : provider === "google" ? "Google" :
    provider === "credentials" ? "Email and password" : provider === "gateway" ? "Gateway" : "Local workspace";
  const navigation = <>
    <button aria-current={!saved ? "page" : undefined} onClick={() => navigate(false)}>Research</button>
    <button aria-current={saved ? "page" : undefined} onClick={() => navigate(true)}>Saved searches</button>
  </>;
  const mobileFilters = <button className="mobile-only outline open-filters" onClick={() => edit()}>
    <Icon name="filter" />Filters{count ? ` (${count})` : ""}
  </button>;
  const progress = job && <JobProgress job={job} />;
  const title = job ? submitted?.categoryName || "Search results" : "Listing research";
  const skipped = job?.reason_codes?.includes("previous_listings_skipped");

  return <div ref={stage} className={`hunt-workspace${editing ? " editing" : ""}`}
    onKeyDown={event => {
      if (event.key !== "Escape") return;
      if (accountOpen) {
        setAccountOpen(false);
        account.current?.querySelector("button")?.focus();
      } else if (editing) close();
    }}>
    {!saved && <a className="skip-link" href="#results">Skip to results</a>}
    <header className="topbar">
      <button className="home" aria-label="Hunt home" onClick={() => navigate(false)}><HuntBrand /></button>
      <nav aria-label="Main navigation">{navigation}</nav>
      <span className="market">eBay US <span>/</span> USD</span>
      <div ref={account} className="popup account">
        <button aria-label="Account menu" aria-expanded={accountOpen} onClick={() => setAccountOpen(!accountOpen)}>
          <span className="avatar">{initials || <Icon name="user" />}</span><Icon name="down" />
        </button>
        {accountOpen && <div>
          {email && <strong>{email}</strong>}
          <p>{method}</p>
          {admin && !sample && <a href="/admin">Admin dashboard</a>}
          <nav className="mobile-only" aria-label="Workspace navigation">{navigation}</nav>
          {signOutAction && !sample && <form action={signOutAction}><button>Sign out</button></form>}
        </div>}
      </div>
    </header>
    <main>
      {saved && <SavedSearches accountId={accountId} apply={edit} />}
      <div className="research-workspace" hidden={saved}>
        <aside aria-label="Product filters">
          <SearchForm key={draft.version} initial={draft.values} onCreated={created} accountId={accountId} onClose={close} sample={sample} />
        </aside>
        <section id="results" tabIndex={-1} aria-label="Search results">
          {notice && <div className="notice" role="alert">{notice}
            {expired ? <a href="/login">Sign in again</a> :
              active.current && <button onClick={() => active.current && void refresh(active.current)}>Retry</button>}
          </div>}
          {job?.results?.length ? <ResultTable key={job.id} results={job.results} relatedOffers={job.related_offers}
            searchId={sample ? undefined : job.id} sample={sample} searchHistory={job.search_history}
            loadSavedOffers={terminal.has(job.state)} title={title} zip={submitted?.zip}
            filters={mobileFilters} progress={progress} /> :
            <>
              <h1>{title}</h1>
              {job && submitted?.zip && <p>Shipping to {submitted.zip}</p>}
              {mobileFilters}
              {restoring ? <p role="status">Restoring your latest search…</p> : progress}
              {!job && !restoring && !expired && <div className="empty-results">
                <h2>Choose a category to start</h2>
                <p>Use the filters to narrow your search, then select Search listings to compare prices, sellers and delivery estimates.</p>
              </div>}
              {job && terminal.has(job.state) && job.state !== "failed" && <div className="empty-results">
                <h2>{skipped ? "No unseen listings found" : "No listings found"}</h2>
                <p>{skipped ? "Listings from earlier searches with the same settings were skipped." : "Try a broader category or fewer filters."}</p>
              </div>}
            </>}
        </section>
      </div>
    </main>
  </div>;
}
