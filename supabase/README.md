# Easthood Farms backend on Supabase

PostgreSQL database plus two edge functions (Deno / TypeScript). No server to run or patch.

| Piece | Where | Address |
|---|---|---|
| Database | `migrations/20261022000000_easthood_farms.sql` (private schema `farm`) | not public |
| App API | `functions/api` | `https://PROJECT-REF.supabase.co/functions/v1/api/v1/` |
| Payment webhook | `functions/payclaim-webhook` | `https://PROJECT-REF.supabase.co/functions/v1/payclaim-webhook` |
| KYC photos | private Storage bucket `kyc`, created by the migration | not public |

The Android and desktop apps only need the first address. The webhook address is what you paste into Pay and Claim.

## Why it is built this way
- **Tables live in a private schema** (`farm`), which Supabase's public data API does not expose. Row Level Security is also on and nothing is granted to `anon` or `authenticated`, so the public anon key cannot read staff, KYC or sales data. A test proves this.
- **The app uses its own sign-in** (username, password, role, one phone per employee), not Supabase Auth, because staff have usernames rather than email addresses. Passwords are stored as PBKDF2-SHA256 (600,000 rounds). Tokens are stored only as hashes. This is why the functions are deployed with `--no-verify-jwt`; the app and the payment provider authenticate with their own credentials.
- **KYC ID numbers** are encrypted with AES-256-GCM using `KYC_ENCRYPTION_KEY`, which only the function can read. Photos sit in a private bucket and are served only to the assigned manager or the CEO, each view audited.
- **Money rules are unchanged**: credit only on a signed `payment.credited` or a successful claim, amounts come from the provider, every payment and delivery can credit once (database unique constraints plus row locks), and anything unmatched goes to `farm.unmatched_provider_payments` instead of revenue.

## Deploy (about 15 minutes)
1. **Create a Supabase project** (supabase.com). Keep the database password. Free projects pause after about a week without activity, which would make webhooks fail, so use a paid project for live money.
2. **Add three GitHub secrets** (repo Settings > Secrets and variables > Actions > Secrets):
   - `SUPABASE_ACCESS_TOKEN`: Supabase dashboard > Account > Access Tokens.
   - `SUPABASE_PROJECT_REF`: the short id in your project URL.
   - `SUPABASE_DB_PASSWORD`: the database password from step 1.
3. **Run the workflow** Actions > "Deploy Supabase backend" > Run workflow. It applies the migrations and deploys the functions.
4. **Set the function secrets** in the dashboard: Edge Functions > Secrets. The full list with comments is in `supabase/.env.example`. Required: `PAYCLAIM_API_KEY`, `PAYCLAIM_WEBHOOK_SECRET`, `PAYCLAIM_RECEIVING_NUMBER`, `KYC_ENCRYPTION_KEY`, and for first setup `BOOTSTRAP_TOKEN`. Strongly recommended: `DATABASE_URL` set to the Transaction pooler string from Dashboard > Connect.
5. **Connect the webhook.** In the Pay and Claim app, Websites > your site, set the webhook URL to `https://PROJECT-REF.supabase.co/functions/v1/payclaim-webhook`, copy the API key and webhook secret into the secrets above, then press **Send a test**. A row with outcome `ping` should appear in `farm.webhook_deliveries` (Table Editor, choose schema `farm`). A 401 means the secret is wrong. A 503 means it is missing.
6. **Create the first CEO** (below), then delete the `BOOTSTRAP_TOKEN` secret.
7. **Build the apps** with repository variable `API_BASE_URL` = `https://PROJECT-REF.supabase.co/functions/v1/api/v1/` (see `../android/README.md` and `../desktop/README.md`).
8. **Test one small real payment** before relying on it.

## First CEO and staff accounts (PowerShell)
Create the first CEO with step 1. After that the CEO can add managers and cashiers in the app, under **Team and accounts**; steps 2 and 3 are only needed if you prefer PowerShell. Replace the capitals.
```powershell
$base = "https://PROJECT-REF.supabase.co/functions/v1/api/v1"

# 1. First CEO (works only while BOOTSTRAP_TOKEN is set and no CEO exists)
Invoke-RestMethod -Method Post -Uri "$base/bootstrap/" -Headers @{ "x-bootstrap-token" = "YOUR-SETUP-SECRET" } `
  -ContentType "application/json" `
  -Body (@{ username = "ceo"; password = "A-LONG-PASSWORD"; full_name = "Your Full Name" } | ConvertTo-Json)

# 2. Sign in as the CEO
$login = Invoke-RestMethod -Method Post -Uri "$base/auth/login/" -ContentType "application/json" `
  -Body (@{ username = "ceo"; password = "A-LONG-PASSWORD"; role = "CEO"; device_name = "PC" } | ConvertTo-Json)
$h = @{ Authorization = "Bearer $($login.token)" }

# 3. Add a manager, then a cashier who reports to that manager (use the id returned for the manager)
$m = Invoke-RestMethod -Method Post -Uri "$base/staff/" -Headers $h -ContentType "application/json" `
  -Body (@{ username = "kwame"; password = "ANOTHER-LONG-PASSWORD"; role = "MANAGER"; full_name = "Kwame Boateng" } | ConvertTo-Json)
Invoke-RestMethod -Method Post -Uri "$base/staff/" -Headers $h -ContentType "application/json" `
  -Body (@{ username = "ama"; password = "A-THIRD-LONG-PASSWORD"; role = "CASHIER"; reports_to = $m.id; full_name = "Ama Mensah"; branch = "Main" } | ConvertTo-Json)
```
Passwords need at least 10 characters. Only the CEO can add managers and cashiers; managers cannot. Other staff endpoints: `POST staff/{id}/reset-password/` with `{ "password": "..." }` and `POST staff/{id}/active/` with `{ "active": false }` (suspending also signs the person out).

## Reviewing payments that did not match
Open the Supabase dashboard > Table Editor > schema `farm` > `unmatched_provider_payments`. Each row says why it was not credited. Managers and the CEO can also list them with `GET payments/unmatched/` and close one with `POST payments/unmatched/{id}/resolve/` and a note.

## Run the tests
Needs Deno 2 and a throwaway PostgreSQL database.
```
createdb ef_test
TEST_DATABASE_URL=postgres://localhost/ef_test deno test -A supabase/tests
```
94 tests run the real handlers against real PostgreSQL, with a fake payment provider and in-memory photo storage. They cover sign-in and lockout, role limits, KYC and encryption, consent, clock in/out and location batches, cash, MoMo code and claim flows, webhook signatures, duplicate and simultaneous deliveries, and the database lockdown. GitHub also runs them on every push (`supabase-tests.yml`).

## What is not verified yet
- **Nothing has run on a live Supabase project.** The tests could not exercise: the Storage upload and download calls, the exact request path Supabase passes to a function, the `SUPABASE_DB_URL` and pooler connections, and the real Pay and Claim service. Expect to fix small things on the first deploy, and check the function logs in the dashboard if a call fails.
- `GET /references/{code}` ("Check now") assumes the paid response contains a `payment` object with an `id`.
- Not built: MFA, instant push notifications, shift cash reconciliation, refunds, and rotating `KYC_ENCRYPTION_KEY` (changing it makes stored ID numbers unreadable).

## Try it on your own computer
`tests/dev_server.ts` runs the real API on `http://127.0.0.1:8787` with stand-ins for payments, email and photo storage. It wipes its database at the start, so give it a throwaway one:
```
createdb ef_dev
TEST_DATABASE_URL=postgres://localhost/ef_dev deno run -A supabase/tests/dev_server.ts
```

## Android in-app updates
The Android workflow publishes updates through the `app-release` function. Make a long random token, save it as the GitHub secret `EF_RELEASE_TOKEN`, and store only its fingerprint in the database (SQL editor):
```sql
insert into farm.app_settings (key, value) values ('release_token_sha256', encode(sha256('YOUR-LONG-RANDOM-TOKEN'::bytea), 'hex'));
```
