import { redirect, notFound } from "next/navigation";
import { auth } from "@/auth";
import { HuntBrand } from "@/components/HuntBrand";
import { adminOverview, isAdmin, recordGoogleAccount } from "@/lib/admin";
import styles from "./admin.module.css";

export const metadata = { title: "Admin dashboard | Hunt", robots: { index: false, follow: false } };
const number = new Intl.NumberFormat("en-US");

function Breakdown({ title, rows }: { title: string; rows: [string, number][] }) {
  const total = rows.reduce((sum, [, n]) => sum + n, 0);
  return <section>
    <h2>{title}</h2>
    <div className={styles.bar} aria-hidden="true">
      {rows.map(([label, n]) => <span key={label} style={{ flexGrow: n }} />)}
    </div>
    <dl>{rows.map(([label, n]) => <div key={label}><dt>{label}</dt>
      <dd>{number.format(n)} <small>{total ? Math.round(100 * n / total) : 0}%</small></dd></div>)}</dl>
  </section>;
}

export default async function AdminPage() {
  if (!["accounts", "google"].includes(process.env.HUNT_AUTH_MODE ?? "") || process.env.HUNT_DEMO_MODE === "true") notFound();
  const session = await auth();
  const id = session?.huntAccountId;
  if (!id || !/^[a-f0-9]{64}$/.test(id)) redirect("/login");
  if (!isAdmin(id)) {
    if (process.env.HUNT_ADMIN_ACCOUNT_ID?.trim()) notFound();
    return <main className={styles.setup}>
      <a href="/"><HuntBrand /></a>
      <h1>Admin access is off</h1>
      <p>Only the deployment owner can enable this dashboard. To use this account, set <code>HUNT_ADMIN_ACCOUNT_ID</code> in Vercel to your account ID below and redeploy.</p>
      <label htmlFor="owner">Your Hunt account ID</label>
      <input id="owner" readOnly value={id} />
      <a href="/">Back to research</a>
    </main>;
  }
  if (session.huntProvider === "google") await recordGoogleAccount(id);
  const stats = await adminOverview(id).catch(() => undefined);
  return <div className={styles.page}>
    <header><div><a href="/"><HuntBrand /></a><a href="/">Back to research</a></div></header>
    <main>
      <div className={styles.heading}>
        <div><h1>Admin dashboard</h1>
          {stats && <p>Updated {new Date().toUTCString()}</p>}</div>
        <a href="/admin">Refresh counts</a>
      </div>
      {!stats ? <p role="alert">Database totals are unavailable. Check the database connection and migrations, then refresh.</p> : <>
        <div className={styles.metrics}>
          <section><h2>Users</h2><strong>{number.format(stats.users)}</strong><p>{number.format(stats.active)} searched in the last 7 days</p></section>
          <section><h2>Identified products</h2><strong>{number.format(stats.products)}</strong><p>Distinct eBay product IDs and GTINs</p></section>
          <section><h2>Listings</h2><strong>{number.format(stats.listings)}</strong><p>{number.format(stats.fresh)} observed in the last hour</p>
            <a className={styles.browse} href="/admin/listings">View all listings →</a>
          </section>
          <section><h2>Searches</h2><strong>{number.format(stats.searches)}</strong><p>Last 24 hours</p></section>
        </div>
        <div className={styles.details}>
          <Breakdown title="Accounts" rows={[["Google", stats.google], ["Verified email", stats.email], ["Earlier search accounts", stats.legacy]]} />
          <Breakdown title="Listing coverage" rows={[["Linked to a product", stats.listings - stats.unlinked], ["Missing a product ID", stats.unlinked]]} />
        </div>
        <footer>Counts reflect stored records. Separate sign-ins count as separate accounts. Earlier Google users without saved searches appear when they return. Multiple listings can share a product ID.</footer>
      </>}
    </main>
  </div>;
}
