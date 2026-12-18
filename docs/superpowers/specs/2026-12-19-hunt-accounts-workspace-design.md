# Hunt accounts and listing research

19 December 2026 · Proposed release for live testing

## Intent

Hunt helps people researching eBay US listings compare the same product across sellers. A visitor should be able to create an account, return to their work, recover access, and understand why an item did or did not match their filters. The release should be testable at a GitHub-backed Vercel URL before changes reach the current production domain.

## Approaches

Ahmad selected A with the account screens shown in chat. A keeps filters beside a comparison table. Aligned prices, delivery estimates, feedback scores and expandable offers make scanning many products fast. B placed filters above a roomier list with more space for seller details, at the cost of fewer products per screen. Both use a single column on small screens.

The product stays in the existing Next.js application. Reusing Auth.js preserves Google identities and avoids a second session system. New email accounts use PostgreSQL. A separate hosted identity provider would require a new account migration and service configuration. The technical choices below are proposed defaults.

## Research workflow

- Use a slim header with a simple viewfinder mark, Hunt wordmark, Research, Saved searches, marketplace and currency, and an account menu with sign out. Keep account and navigation actions reachable on phones.
- Keep the category picker and subcategory search, paired prices, ZIP and condition, brand, seller feedback and delivery filters. Put seller and brand lists, balancing and search budgets in Advanced filters. Keep Search listings visible, allow Reset, and let users name and apply saved filters.
- The initial view explains how to choose a category. Show the submitted category and destination above results when known. Distinguish a first visit, restoring, queued, running, empty, partial, failed, expired session and completed states. Preserve prior results on transient errors. Show a recovery action when useful.
- Show product, price and shipping, seller and feedback, estimated delivery, and status. Use text and icons for Match, Needs review and Excluded. Expand a row for criteria, item links, model details, existing sales evidence and seller offers. Preserve the existing sorts, CSV export of the current view, new-product, new-offer and duplicate views. Count distinct products separately from listings. Distinguish unknown shipping and sales from zero. Use actual results and keep synthetic examples confined to clearly labeled demo and test states.
- Phones show stacked rows with a Filters control, a full-width editing view and an easy return to results. Use keyboard-operable controls, a visible focus ring, associated labels and errors, status announcements, reduced motion and at least 44-pixel touch targets. Verify phone widths down to 320 pixels, tablet and desktop, keyboard operation and text zoom.
- Use white, a pale neutral filter background, dark ink and deep green (#106149) actions. Use local system sans-serif type for controls and numbers and Georgia for page titles. Prefer hairline rules, compact spacing and no custom font downloads, gradients, decorative charts, promotional hero or animation library.

## Accounts

- Visitors see a dedicated sign-in screen with email, password visibility control, Forgot password, Create account and Google where configured. Keep Google sign-in available for existing users. Offer separate signup, verification, forgot-password, reset and confirmation screens. Check server-side access on the workspace and each private API. Keep existing local, demo and trusted gateway modes usable and separate. Never fall back to public access when hosted configuration is incomplete.
- Email registration requires email and a password of at least 12 characters. Validate on the server, limit input length, use a salted memory-hard hash and verify mailbox control before allowing access. Bind verification to the pending signup. Provide a safe retry and handle stale or reused tokens. A repeated signup cannot overwrite an existing account. Never merge users based on an email match. Preserve all existing Google and gateway owner IDs. Google-only users continue to recover their Google password through Google.
- Store the minimum credentials, verification and hashed single-use token data in an additive Alembic migration after 0009. Use a stable opaque owner key for password accounts. Use Auth.js sessions with a server-checked credential version so password changes invalidate earlier sessions. Scope browser presets and latest-search restoration to the signed-in account. Preserve unscoped legacy browser data in local mode and avoid exposing it to unrelated signed-in users.
- A recovery request gives the same confirmation for registered and unknown addresses. Send a single-use reset link valid for 30 minutes to eligible accounts. Use a trusted configured origin, keep tokens out of application logs and analytics, and consume only on a successful password change. Confirm the new password, return to sign-in, and offer a fresh link on expired or used links. Rate-limit signup, login and recovery with shared storage. Validate same-origin mutations. Keep secrets server-side.
- Use an environment-configured transactional email sender, with a local test mail sink for automated checks. No real email is sent by the test suite. Without sender configuration, expose honest setup guidance and preserve configured Google access. Live verification and recovery require a verified sender. Never put credentials, reset links or test mailboxes in public previews or Git.

## Search reliability and scope

Preserve the current search contract and PostgreSQL ownership checks. Start processing persisted jobs promptly after submission using the existing leased worker and retain the protected scheduled dispatcher for recovery. Verify the actual scheduler independently of deployment status. Bound execution by time, quota and candidate count. Report truncation, timeouts and provider failures accurately, limit transient retries, reject malformed saved jobs cleanly and retain resumable progress. Restore missing item details where required within the request budget and persist reusable offer observations while respecting destination-specific shipping.

Keep the private collector separate. Live purchase history remains disabled pending authorized, verified coverage. No access bypass, fabricated sales, destructive migrations, historical account reassignment, subscription system or forced production switch is in scope.

## Delivery and checks

1. Work from GitHub main at `2f90602`, using a dedicated branch. Keep the older checkout, local settings and credentials intact. Follow the repository Docker instructions for any full local rebuild.
2. Test with isolated PostgreSQL and deterministic provider and mail fixtures. Cover signup, mailbox confirmation, sign in and out, reset expiry and reuse, invalid credentials, account switching, cross-account access, filters, saved searches, offers, CSV, job recovery, partial data, and keyboard and mobile flows. Run unit, browser, integration, static and production build checks. Resolve observed regressions and report remaining unverified cases.
3. Push reviewed changes to the GitHub branch for a Vercel preview. Check deployment status and the served revision. Confirm the preview has authentication secrets, a permitted callback URL, an isolated migrated database, Redis, eBay credentials, mail delivery and scheduled recovery before claiming end-to-end live readiness. A missing provider must be reported separately from a successful build. Keep the existing live domain unchanged during preview testing.

The builder may choose internal component boundaries, database indexes, email transport implementation and exact layout breakpoints while preserving this behavior.


## Acceptance details from design review

- The approved account layouts have one narrow, left-aligned form on a plain light background, the Hunt mark above a serif heading, permanent labels, password visibility controls, and one full-width green action. Keep Forgot password beside the sign-in password label. Follow the main action with an “or” divider, Google when available, and a link to switch forms. The recovery request includes a Google account hint. A successful reset directs the user back to sign-in. No email addresses or access tokens appear in confirmation URLs.
- A verified email/password identity and a Google identity can use the same address and remain separate. Show the sign-in method in account context and explain on signup that existing Google users should continue with Google to keep their searches. Password recovery affects only the email/password identity. No Google address index or automatic linking is needed.
- Start new jobs from the submission request with Next.js after-response processing. The existing authenticated dispatch endpoint remains the retry path for interrupted jobs. Verify a scheduled invocation against an isolated preview from provider execution logs or a controlled queued job completed without browser polling. Document any required scheduler configuration. A manual invocation verifies the endpoint only. Keep production schedules untouched and report unavailable evidence.
