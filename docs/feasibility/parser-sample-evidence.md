# Saved purchase-history parser feasibility

## Observed sample

User supplied `Item Purchase History.html` for listing327446274870 and a screenshot of the bottom of the table. The original file was read as UTF-8 without executing scripts or loading resources, and was not modified. Source SHA256: `4d21055adaec30339e40438febe1fa047483e1d6b08a88ee2c90305eedaf2d09`.

The native purchase table contains202 data rows and213 units (194 quantity1 rows,5 quantity2 rows,3 quantity3 rows). The screenshot analytics panel claims203 orders/214 units, so it differs by one row and unit. Cause is unknown; neither the screenshot panel nor normalized fixture is treated as an authoritative complete total. Row count is not independently verified order count.

The parser was also run locally against the original, unmodified401583-byte capture and returned the same202 rows/213 units, without row errors. There are159 special-offer rows with hidden prices and43 rows with explicit USD prices. Hidden amounts remain null. Observed dates span2026-11-21T23:40:30Z through2026-11-24T00:46:55Z, converting explicit PST offsets. Source row ordering is not strictly descending; scanning must not stop at the first old row to infer window coverage.

## Implemented and tested

- `services/sold-history-collector/src/hunt_collector/history_parser.py`: inert standard-library HTML parser; identifies purchase table from required headers, tolerates reordered columns and nested text, ignores analytics/scripts, never stores masked buyer IDs.
- Quantities are positive integers. Bad quantity/date/row shapes are reported and prevent a deceptively complete aggregate; valid prefix rows are retained.
- Explicit PST/PDT timestamps normalize to aware UTC. Missing timezone or ambiguous date remains an error.
- Unknown and special-offer prices remain unknown, separate from quantities; exact USD amounts use Decimal.
- Identical rows and same-time variation rows are preserved. There is no transaction identity inferred from buyer/date/variation. The213 quantity sum is a raw-row observation, not a deduplicated lower bound across pages/retries.
- The sanitized table-only fixture retains quantities/dates/variation/price text. Masked buyers, account/session metadata, scripts, links and extension analytics were excluded. `tests/fixtures/history/manifest.json` records original/fixture hashes and transformations. It is normalized test data, not a full faithful HTML archive.

Seventeen new behavior tests were observed failing before the initial implementation. All were then made green. Independent review found no blockers for single-capture feasibility; a date-overflow input was subsequently reproduced and fixed with a regression test. Additional failure-path tests characterize malformed tables, duplicate headers, row widths, invalid dates/quantities and unknown prices.

The parser extracts saved table text; it does not evaluate CSS or reconstruct browser-rendered visibility. Hidden text could affect values in other captures. This is another reason it cannot certify production evidence from arbitrary pages without further validation. The current real sample matches the independent table-text audit.

## Gates that remain open

- No stable transaction IDs or table links exist in this capture. Deduplication across pages/retries is not proven; `has_stable_transaction_ids=false` and `trustworthy_lower_bound=false`.
- No pagination controls were observed, but their absence in one saved page does not prove authoritative exhaustion or completeness. `coverage_complete=false`.
- This sample covers a few observed dates, not complete7/30/90-day windows.
- Live unauthenticated server probes still redirect to sign-in. User-supplied offline HTML does not establish deployable collection access or permitted automated collection scope.
- Phase0's parser exploration has progressed; P0-3 as a whole and the live-MVP GO gate have not passed. M4's production integration is not complete.

## Next evidence to collect

Compare a fresh browser page/save to the visible native purchase table, resolve the203/214 versus202/213 discrepancy, and obtain another permitted sample that demonstrates source limits/pagination or explicit exhaustion. Establish whether a stable per-purchase identifier or trustworthy alternative is actually available. In parallel, confirm an approved server access method and deployment environment. Do not switch on sales verification or treat missing history as zero to bypass these gates.

## Verification result

104 offline tests passed;2 live cases excluded. Ruff and scoped Git whitespace checks passed. Original source hash remained unchanged. CSS-rendered visibility support remains a documented limitation, not a production-compatibility claim.
