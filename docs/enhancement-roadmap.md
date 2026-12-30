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
