import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { HuntBrand } from "@/components/HuntBrand";
import { adminListings, isAdmin, listingPageSize } from "@/lib/admin";
import styles from "../admin.module.css";

export const metadata = { title: "Stored listings | Hunt", robots: { index: false, follow: false } };
const domains = new Map([["EBAY_US","com"], ["EBAY_GB","co.uk"], ["EBAY_CA","ca"], ["EBAY_AU","com.au"]]);
const timestamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

export default async function Listings({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!["accounts", "google"].includes(process.env.HUNT_AUTH_MODE ?? "") || process.env.HUNT_DEMO_MODE === "true") notFound();
  const id = (await auth())?.huntAccountId;
  if (!id) redirect("/login");
  if (!isAdmin(id)) notFound();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0,120).replaceAll("\0","") : "";
  const page = typeof params.page === "string" && /^[1-9]\d{0,8}$/.test(params.page) ? Number(params.page) : 1;
  const href = (n: number) => "/admin/listings?" + new URLSearchParams({ ...(q ? { q } : {}), page: String(n) });
  const data = await adminListings(id, q, page).catch(() => undefined);
  if (data && !data.items.length && page > 1) redirect(href(1));
  const start = (page - 1) * listingPageSize;
  return <div className={styles.page}>
    <header><div><a href="/"><HuntBrand /></a><a href="/admin">Back to dashboard</a></div></header>
    <main>
      <h1>Stored listings</h1>
      <p>Newest observations first. Prices reflect the last check. Open a title to check availability on eBay.</p>
      <form className={styles.filter} method="get" action="/admin/listings">
        <input type="search" name="q" maxLength={120} defaultValue={q} aria-label="Search by title, item ID or product ID" placeholder="Title, item ID or product ID" />
        <button>Search</button>{q && <a href="/admin/listings">Clear</a>}
      </form>
      {!data ? <p role="alert">Listings could not be loaded. <a href={href(page)}>Try again</a></p> :
        !data.items.length ? <p>{q ? "No listings match your search." : "No listings have been saved yet."}</p> : <>
          <div className={styles.pager}>
            <span>{start+1}–{start+data.items.length} of {data.total.toLocaleString("en-US")} listings</span>
            <nav aria-label="Listing pages">
              {page > 1 && <a href={href(page-1)}>← Previous</a>}
              {start+data.items.length < data.total && <a href={href(page+1)}>Next →</a>}
            </nav>
          </div>
          <table className={styles.listings} aria-label="Stored marketplace listings">
            <thead><tr><th>Listing</th><th>Saved price</th><th>Product ID</th><th>Last seen (UTC)</th></tr></thead>
            <tbody>{data.items.map(row => {
              const domain = domains.get(row.marketplace);
              const title = row.title || "Item " + row.item_id;
              return <tr key={row.marketplace + "/" + row.item_id}>
                <td>{domain && /^\d{9,15}$/.test(row.item_id)
                  ? <a target="_blank" rel="noreferrer" href={"https://www.ebay." + domain + "/itm/" + row.item_id}>{title}</a>
                  : title}<small>{row.marketplace} · {row.item_id}{row.brand && " · " + row.brand}</small></td>
                <td data-label="Saved price">{row.price ? [row.currency, row.price].join(" ") : "Unknown"}</td>
                <td data-label="Product ID">{row.product_key || "Unlinked"}</td>
                <td data-label="Last seen (UTC)"><time dateTime={row.observed_at.toISOString()}>{timestamp.format(row.observed_at)}</time></td>
              </tr>;
            })}</tbody>
          </table>
          <div className={styles.pager}><a href="#top">Back to top ↑</a>
            <nav aria-label="More listing pages">
              {page > 1 && <a href={href(page-1)}>← Previous</a>}
              {start+data.items.length < data.total && <a href={href(page+1)}>Next →</a>}
            </nav>
          </div>
        </>}
    </main>
  </div>;
}
