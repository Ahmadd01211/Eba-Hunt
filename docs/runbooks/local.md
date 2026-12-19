# Local development services

Run `powershell -NoProfile -File .\tools\docker.ps1 -Action Build` from the
repository root. This starts Next.js, PostgreSQL, Redis, the local dispatcher,
and the private collector. The one-shot migration container applies the
database schema before the web service starts. Configure the eBay application
credentials in the private .env file for live listing search. Open
http://127.0.0.1:3000 for connected search or http://127.0.0.1:3001 for the demo.

When upgrading a checkout that still runs the legacy containers, stop the
old Hunt worker and API before applying migration 0009 so two runtimes
cannot process the same search. Preserve the PostgreSQL and Redis volumes.

To run the web integration checks after starting the local database, set
HUNT_TEST_POSTGRES=1 and run `npm test -- --run` from apps/web.

## Start the private history collector

Set a strong internal service token in the current PowerShell session before starting the collector:

```powershell
$env:HUNT_COLLECTOR_TOKEN = "<at least 32 random characters>"
docker compose -p huntdev -f infrastructure\compose.yaml up -d --build collector
```

The collector has no host-published port. Other Compose services reach it on the private Compose network at `http://collector:8001`; requests require `Authorization: Bearer $HUNT_COLLECTOR_TOKEN`. Its Redis controls share a request budget, origin cooldown, and concurrency slots. Compressed, sanitized purchase-table HTML is written to the private `hunt-history-private` volume; scripts, attributes, and buyer IDs are stripped, and expired files are purged every 60 seconds after the configured retention (24 hours by default). Do not use the local placeholder database password or a development token in deployment.

The collector only requests the fixed eBay purchase-history path for a numeric item ID. An external login redirect, an access block, or a challenge page stops collection and starts a shared cooldown. Current parser evidence cannot establish pagination, so a fetched page remains partial; live eBay access and complete-history behavior are not verified by local tests.

## Use the local collector tester page

The tester gives you a small browser form to submit one item number and inspect the collector response. It binds to this PC only. Its internal service token stays in the local Python process and is never sent to the browser.

In PowerShell, create a temporary strong internal token in the current terminal session:

```powershell
$tokenBytes = [byte[]]::new(32)
[Security.Cryptography.RandomNumberGenerator]::Fill($tokenBytes)
$env:HUNT_COLLECTOR_TOKEN = [Convert]::ToBase64String($tokenBytes)
```

Start the collector with its port exposed only to this PC:

```powershell
docker compose -p huntdev -f infrastructure\compose.yaml -f infrastructure\compose.collector-ui.yaml up -d --build collector
```

In that same terminal session, start the tester:

```powershell
.venv\Scripts\uv.exe run python tools\collector_tester\server.py
```

Open <http://127.0.0.1:8765>, enter an eBay item number and choose a period. Keep the terminal open while using the page; press Ctrl+C to stop it. The token is removed when that terminal session ends.

For listing `327446274870`, **Preview saved sample (offline)** displays the parser output from the checked-in sample without contacting eBay. The sample has202 rows and213 quantity units; it is partial evidence and is kept separate from a fresh collector request.

To inspect a newer page that you can open while signed in, save that purchase-history page as an HTML file in your browser, then select it in **Inspect a freshly saved purchase-history page**. The local tester parses the file in memory and does not save it or send it to eBay. Check that the page belongs to the item number entered; the tool does not establish item identity, stable sale IDs or complete history coverage.

The current collector may return one page only. `pagination_unavailable` means partial history and must not be treated as a complete sold-history result. The page talks only to the local collector; it does not make eBay requests itself.

## Inspect a saved purchase-history page offline

To see which rows and fields the parser extracts without making any network requests:

```powershell
.venv\Scripts\uv.exe run python tools\history_inspect.py tests\fixtures\history\user-table-327446274870.html --row-limit 5
```

The JSON report includes parsed row and unit counts, a small sample, parsing errors, and explicit completeness and identity flags. `parsed_partial` means the table was recognized; it does not establish complete sales history.

## Run collector tests

```powershell
.\.venv\Scripts\uv.exe run pytest tests\unit\test_retry.py tests\unit\test_collector.py tests\unit\test_collector_config.py tests\unit\test_collector_app.py -v
.\.venv\Scripts\uv.exe run pytest -m integration tests\integration\test_collector.py tests\integration\test_storage.py -v
```

The integration suite uses only the dedicated local Redis database 15 on port 56380, synthetic HTML, and an in-memory HTTP transport. It makes no eBay requests.

## Stop services

```powershell
docker compose -p huntdev -f infrastructure\compose.yaml down
```

Use `down -v` only when intentionally deleting the local development database and Redis data.


## Rebuild and retain only current unused-image tags

Use `powershell -NoProfile -File .\tools\docker.ps1 -Action Build` from D:\hunt. This builds three stable images (`hunt-business-api:local`, `hunt-collector:local`, `hunt-web:local`), restarts the services and waits for health before deleting unreferenced older Hunt images. The old API image tag is reused by the one-shot migration task. The web, demo, and local dispatcher share the Next.js image.

`-Action Preview` lists cleanup candidates without deleting. `-Action Clean` removes only eligible unused Hunt images without rebuilding. Images referenced by running or stopped containers, current stable tags, other projects, volumes and build cache are retained. Removal never uses --force. A failed build or failed health wait skips cleanup. Running plain Docker Compose directly does not invoke this cleanup.

For a standalone demo without API credentials, first build its shared image with `docker compose -p huntdev -f infrastructure/compose.yaml build web`, then run `docker compose -p huntdev -f infrastructure/compose.yaml --profile demo up -d --no-deps web-demo`.


## Offer lookup and coverage

PostgreSQL keeps the latest offer per marketplace and listing ID in `marketplace_offers`. The migration seeds it from historical search results. Search-specific decisions still live in `job_results`. A saved offer seen at a different ZIP is shown without its saved shipping cost or estimated delivery.

A completed search loads saved offer groups in one application request. The bulk read uses PostgreSQL and Redis only. Explicit **Find more offers** and **Load more offers** requests reuse a cached page when available. Pages expire after 15 minutes and offers remain in PostgreSQL. The UI shows the fetch time or most recent saved observation.

The business API defaults to 20 uncached offer pages per browser per hour (`HUNT_OFFER_BROWSER_HOURLY_LIMIT`) and 200 across the instance per 24 hours (`HUNT_OFFER_GLOBAL_DAILY_LIMIT`). The global limit applies across replicas that share Redis. Browser limits use an HTTP-only cookie. For a public deployment, keep the business API private, enable secure cookies with `HUNT_SECURE_COOKIES=true` in the web service, and use an authenticated account identity when that is available.


## Account mode, shared eBay quota, and retention

The local Compose stack defaults to `HUNT_AUTH_MODE=local` and is bound to loopback. Existing local searches retain their local ownership. Hosted mode is `HUNT_AUTH_MODE=gateway` on the web and business API services. Put the web app behind a sign-in gateway connected to your identity provider. Restrict direct ingress to both services. The gateway must remove client-supplied `X-Hunt-Account` and `X-Hunt-Gateway-Secret` headers, then inject its verified issuer-and-subject identity and a shared secret over a trusted connection. Configure the secret on the business API as `HUNT_AUTH_GATEWAY_SECRET` (at least 32 characters). Keep it out of browser code and gateway logs. Enable `HUNT_SECURE_COOKIES=true` on the web service when using HTTPS. Existing anonymous searches stay local. Authenticated searches and job-linked offers require the owning account. The cached marketplace offers themselves are shared.

Use the same `HUNT_EBAY_QUOTA_NAMESPACE`, quota settings, and durable Redis deployment for Next.js replicas using the same eBay credentials. The default allowance is 4,000 official eBay requests per deployment and 250 per account in 24-hour counter windows. The guard covers Browse, Taxonomy, and token requests. It is an app-side ceiling to configure against the assigned eBay quotas. Saved and cached offers spend zero upstream requests. The manual offer limits above also apply, with the authenticated account replacing the browser cookie when available. Configure production Redis persistence and alerts for quota errors.

Redis offer pages expire after 15 minutes. Automatic offer reuse defaults to observations from the last 24 hours (`HUNT_SAVED_OFFER_MAX_AGE_HOURS`). A search can still show its own historical result after that cutoff. Set `HUNT_SEARCH_RETENTION_DAYS=90` and `HUNT_OFFER_RETENTION_DAYS=30` to enable the suggested data retention policy. Both default to zero until configured. Cleanup runs in bounded batches and deletes only terminal searches and old marketplace snapshots. Review backups and data policy before enabling removal.


## New products and identifier coverage

Completed searches show identifier coverage and separate views for new matching products and new matching offers on known products. The comparison uses listings saved before that search began for the same account and search settings. An offer without a catalog ID stays visible in All products. Possible duplicates flags similar titles for manual comparison and never merges listings by title. Model, size, and pack details appear when available in the original response or an item-detail lookup already made for the search.


## Verify the Next.js backend in a protected preview

1. Back up the staging database and apply Alembic migrations through
   0008_browse_cursor. Alembic runs as a release task and does not require
   a long-running Python business API.
2. Configure
   HUNT_DATABASE_URL, HUNT_REDIS_URL, EBAY_CLIENT_ID, EBAY_CLIENT_SECRET,
   HUNT_AUTH_MODE=gateway, HUNT_AUTH_GATEWAY_SECRET, HUNT_SECURE_COOKIES=true,
   and a CRON_SECRET of at least 32 characters. Use Redis TLS for a
   public-network connection. Route access through the trusted sign-in
   gateway, which must strip client-supplied Hunt authentication headers.
3. Configure a scheduler to call GET /api/internal/search-dispatch with
   Authorization: Bearer <CRON_SECRET>. Verify that jobs continue after
   the browser closes and confirm an expired worker lease can be reclaimed.
   The scheduler must run frequently enough for the configured job deadline.
4. Smoke-test categories, balanced search, results, account isolation, CSV
   export, saved offers, and loading more offers. Keep the existing Python
   business worker running until any jobs it owns are drained.
5. Host the private Python scraper separately. When live history evidence
   has been approved, set HUNT_ENABLE_HISTORY=true, HUNT_COLLECTOR_URL to
   its HTTPS service endpoint, and HUNT_COLLECTOR_TOKEN to the shared
   token. Until then, searches use unknown evidence for sold-history checks.

Do not point the production domain at this preview before completing the
hosted checks. Retention remains off when its configured day counts are zero.

To verify a domain after promotion, open /api/release on that domain. It
reports the running backend, demo/live mode, and Git revision when Vercel
provides it. Compare the revision with the deployment shown in Vercel. A
404 on this endpoint alongside a successful build means the domain is
serving a deployment without the release check.

For direct Google sign-in, set HUNT_AUTH_MODE=google and configure
AUTH_GOOGLE_ID, AUTH_GOOGLE_SECRET, and an independent AUTH_SECRET of at
least 32 characters. Register https://orbitworks.click/api/auth/callback/google
as an authorized redirect URI on your Google OAuth web client. For preview
testing, also register the exact preview origin with the same path.
Google accounts are keyed by their verified provider ID. Existing gateway
searches retain their original account owners.

## Hunt account preview

Use apps/web as the Vercel project root. The public /demo uses sample cameras and lenses without accessing private results. For account testing keep HUNT_DEMO_MODE=false. Use a separate preview PostgreSQL database. After draining the legacy worker, run the following from the repository root with HUNT_DATABASE_URL pointing to the preview database.

```powershell
python -m alembic -c services/business-api/alembic.ini upgrade head
```

Confirm the migration reaches 0010_password_accounts. Set HUNT_AUTH_MODE=accounts, AUTH_SECRET (at least 32 random characters), HUNT_DATABASE_URL, HUNT_MAIL_FROM (verified sender), RESEND_API_KEY and HUNT_APP_URL (the exact HTTPS origin, without a path). If HUNT_APP_URL is omitted on Vercel the deployment URL is used. Leave HUNT_TEST_MAIL_URL unset. For Google, configure AUTH_GOOGLE_ID and AUTH_GOOGLE_SECRET with the exact preview callback. Existing google mode also supports email accounts when configured. Google and email identities remain separate.

Configure HUNT_REDIS_URL, EBAY_CLIENT_ID and EBAY_CLIENT_SECRET for live listings. Submission starts the worker after returning a response. Schedule the protected dispatch endpoint described above for abandoned jobs and verify its execution in deployment logs. Keep HUNT_ENABLE_HISTORY=false. Verify /api/release against the pushed revision. Test /signup, /login and /forgot-password, then check an owned result from another signed-in browser.

For isolated local account tests, use only a disposable migrated Hunt database on loopback port 54329 with the existing local test settings. From apps/web run npm run build then npx playwright test --config playwright.accounts.config.ts. This captures email in memory on localhost and does not use eBay credentials.
