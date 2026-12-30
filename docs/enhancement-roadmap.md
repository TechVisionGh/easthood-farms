# Eastward Farms enhancement programme

This plan distinguishes existing backend functions from features still needing Android screens or live validation. Do not enable new money-handling workflows without database tests and a real-device acceptance test.

## Existing backend capabilities to retain
- CEO, manager and cashier roles; single active session; staff KYC and audit trails.
- Cash and Mobile Money payment verification, unmatched payments, credit, and receipts.
- Flocks, bird movements, production, stock movements, expenses, and CSV reports.
- Consent-based location tracking only during shifts.

## Phase 1: staff operations and finance
1. Android CEO staff onboarding, activation, password resets, and manager assignment.
2. Unmatched payment review screen; immutable resolution history.
3. Shift close-out with counted cash, expected cash, differences and CEO review.
4. Refund/reversal workflows with provider reconciliation and explicit approval.
5. Device compilation, TalkBack review, real payment tests, signed Android release updates.

## Phase 2: farm operations
1. Flock lifecycle UI: placement, breed, age, mortality, culling, transfers, sales.
2. Daily egg production, grading, breakage, trays and crates, stock posting.
3. Feed and medicine stock: purchasing, consumption, batches, expiry, low-stock alerts.
4. Vaccination and veterinary schedules, records and reminders.
5. Daily operational dashboard and manager approval queue.

## Phase 3: intelligence and notifications
1. Branch-level profit and loss, feed conversion, mortality trends and production yield.
2. Push notifications for stock thresholds, pending approvals and reconciliations.
3. Offline drafts with safe synchronization and duplicate-prevention keys.
4. Exports, backup/restore drills and least-privilege access review.

## First implemented increment
- `GET /stock/alerts` for CEO and manager, based on ledger-derived available stock.
- Threshold of zero disables alerts for that product.
- Products at or below a positive low-stock threshold are included.
- Out-of-stock products have status `OUT_OF_STOCK`.
- No stock or financial data is modified.

## Release gate
Run Deno backend tests, compile Android, verify all role permissions, test payment idempotency and reversals, and approve the deployment separately. This branch is not a production release.

## December 2026 review: water and house conditions, security and next priorities

The feature review used [HabFarms (Ghana)](https://www.habfarm.com/), [AviaCore](https://kraalsense.com/solutions/aviacore-poultry-management/), [Farmbrite](https://www.farmbrite.com/solutions/chicken-and-poultry), [Decima Farm](https://decimafarm.com/poultry-farm-management-software), [Eggbase](https://www.eggbase.co.uk/) and [Poultrix](https://www.poultrix.com/Overview.html). Product pages describe vendor offerings, not independently verified performance.

Implemented in this increment: per-flock daily water, optional temperature and humidity, recent history, ml per closing bird, input validation, duplicate prevention, audit attribution; Android and Windows screens and both server implementations. Readings are manually entered, not sensor data. Managers and CEO/owner can record observations; cashiers cannot. A zero reading is distinct from an omitted measurement. A separate approved correction workflow and age/breed-specific thresholds are follow-up work; do not interpret readings as diagnoses.

Security changes: authorize APK uploads before accepting the multipart file; invalidate old sessions on role changes; serialize successful logins on the employee row and confirm the credentials and role have not changed; prevent staff self-reporting assignments; reject impossible calendar dates. New test coverage and CI for the Node/MariaDB backend.

Remaining priorities (not implemented in this increment):
- Owner confirmed 30 eggs per crate. Individual eggs are now the explicit production unit, with full crates and loose eggs shown at entry, precise crate-equivalent calculations in feed and estimated profit, and cracked eggs excluded from the estimated value. Existing quantities are preserved, with ungraded records flagged for review; reconcile old ungraded records and stock ledger separately before relying on historical estimates. Actual sales receipts are never recomputed.
- Feed/medicine batch stock and expiry, daily water/feed trend alerts, vaccine schedules with vet-approved withdrawal dates, biosecurity visitor and cleaning logs.
- Actual realized farm margins versus estimated production value, reconciliation of eggs and bird sales to stock, cash close-out, refunds with approval and payment idempotency.
- Flock lifecycle transfers, house-level benchmarks by breed and age, inventory lot traceability, offline drafts with safe synchronization.
- Accessibility: keyboard and screen-reader journeys, error recovery, TalkBack and Windows tests.
- Security: backup/restore rehearsal, restrict deployment credentials, verify token expiry, server rate limits, dependency audits, staff KYC/location retention controls and device signing.

Release gate: deploy the appropriate backend and database migration on a test environment before distributing the new clients; verify role revocation, payments and existing records. Do not merge or deploy automatically before CI passes.

## Combined farm intelligence increment
- Performance & biosecurity on each flock: two seven-day periods, daily details limited to the last 14 completed UTC days, approved egg totals, 30 eggs per crate, weighted closing-bird laying rate, feed per crate on days with both measurements, deaths and estimated margin at current configured prices less recorded feed/health costs. This is not realized profit or complete cash accounting; historical ungraded eggs retain their recorded value subject to review.
- Forecast repeats the last seven approved days only for an active flock with stable closing counts. No breed thresholds or treatment schedules are invented; owner-defined laying/feed targets can be changed or cleared by CEO/owner only.
- Vaccine reminders use the latest recorded dose of a given vaccine name (case-insensitive), due through the next seven days. They appear in the home dashboard and per-flock screen. These are recorded reminders, not veterinary instructions or guaranteed background notifications.
- Biosecurity and lot traceability records: cleaning, disinfection, visitors, pest control, inspection, incoming and outgoing batches; date, reference, details, staff attribution, follow-up and recorded resolution. This is a manual register, not automatic inventory lot allocation or barcode scanning. Open follow-ups are shown on the home dashboard.
- Deploy additive MySQL table creation (server/db/flock-insights.sql is applied at startup) or Postgres migration 20261024000000_flock_insights.sql before the new clients. Never run the destructive fresh-install schema on production data. Back up the database first. Verify APIs with authorized and cashier accounts before publishing.
