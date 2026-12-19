# Hunt accounts and comparison workspace implementation plan

**Goal**
Ship the approved table workspace, email accounts, password recovery and reliable job processing on a GitHub-backed preview.

**Architecture**
Use Auth.js sessions with separate Google and password identities. Extend PostgreSQL through Alembic, keep the leased search worker, and share a small set of CSS and icon primitives across account and research pages.

**Tech stack**
Next.js App Router, React, PostgreSQL, Node crypto, Vitest and Playwright.

**Spec**
[Approved design](../specs/2026-12-19-hunt-accounts-workspace-design.md)

## Global constraints

Keep the existing owner IDs and API contracts. No secrets or test tokens in version control, no production schema changes, no live history, no third-party font or UI runtime. Follow the repository Docker instructions for full rebuilds. Work in the existing linked worktree.

## Review focus

- Expired, concurrent or replayed reset links must fail safely.
- An earlier session must lose access after password reset.
- A second account on one device cannot see the first account’s presets or results.
- A stopped search must distinguish caps, deadline, provider failure and malformed input.
- A 320-pixel viewport must have readable offers and actions without page overflow.

### 1. Auth store and session

- [ ] Add tests in `apps/web/src/lib/password-accounts.test.ts` for unverified sign-in, one-time consumption, expiry, normalized email, throttling and revocation. Run them red with Vitest.
- [ ] Add migration 0010 after 0009 and `password-accounts.ts` for salted hashes, server-side limits, pending signups and verified accounts. Implement `registerAccount(email,password)`, `verifyAccount(token)`, `requestPasswordReset(email)`, `resetPassword(token,password)` and mail delivery. Use 12-character minimums, 30-minute recovery and a test-only local mail transport.
- [ ] Extend `auth.ts` and `lib/account.ts` for credential sessions, provider isolation and version checks. Verify with an isolated database and existing Google and gateway tests.

### 2. Account pages and integration

- [ ] Test sign-in, signup, recovery, errors, expired links and form semantics in `apps/web/src/components/AccountForm.test.tsx`. Expect failure before creating the form.
- [ ] Add public auth routes, form actions, header identity and scoped styling to `apps/web/src/app` and `src/components/AccountForm.tsx`. Guard the home page and connect Auth.js, keeping demo, gateway and local modes.
- [ ] Run browser checks for registration, verification, password sign-in, sign-out, reset and two separate browser contexts with test email only.

### 3. Comparison workspace

- [ ] Add tests for scoped storage, filter reset, navigation, responsive rows, expanded offers and empty states to `apps/web/src/components` and `apps/web/tests/search.spec.ts`. Check failures before making UI changes.
- [ ] Update ResearchWorkspace, SearchForm, CategoryPicker, JobProgress, ResultTable, presets, globals.css and workspace.css. Use the approved mockups, local fonts and 44-pixel targets. Accept account identity and a sign-out action as props. Retain all filters, evidence, offer and CSV features.
- [ ] Verify keyboard and touch interactions, multiple viewport widths and browser overflow using Playwright.

### 4. Job reliability

- [ ] Add focused failing tests for malformed jobs, interruption, quota and truncation in `apps/web/src/lib/search-runner.test.ts` and the existing database tests.
- [ ] Change `src/app/api/searches/route.ts` to start the persisted job with Next.js after. Keep the existing scheduled recovery route. In `lib/search-runner.ts` and `lib/search-lease.ts` add bounded retries, enrichment, accurate reasons and fenced offer persistence.
- [ ] Run worker tests against isolated PostgreSQL. Verify saved observations, account ownership and recovered leases.

### 5. Release

- [ ] Document environment names, migration and provider requirements. Run Vitest, Playwright, the production build, offline Python and integration tests where supported, and git diff checks. Review staged paths and correct defects.
- [ ] Commit only reviewed deliverables and push the feature branch. Check GitHub status, Vercel URL and revision. Distinguish preview protection and missing provider credentials from verified behavior.
