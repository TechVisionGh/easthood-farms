<img src="brand/logo.svg" width="96" alt="Eastward Farms logo: a hen facing east under a golden sunrise arch">

# Eastward Farms

Poultry farm sales, stock, birds and staff records: cash and Mobile Money (Pay and Claim) at the till, credit customers, daily stock and flock records approved by the CEO, expenses, reports, cashier KYC, and shift and location tracking.

- `android/` Android app (Kotlin, Jetpack Compose). See [android/README.md](android/README.md).
- `desktop/` Windows desktop app with the same features. See [desktop/README.md](desktop/README.md).
- `supabase/` Backend: PostgreSQL schema and edge functions. **Start with [supabase/README.md](supabase/README.md).**
- `brand/` The logo.
- `.github/workflows/` Test the backend and desktop app, build the APK and the Windows installer, and deploy the backend (run by hand).

Both apps use the same backend and the same accounts. An account works on one device at a time: signing in on the computer signs the person out on the phone, and the other way round.

## Set up
1. Create a **new** Supabase project for Eastward Farms and deploy the backend ([supabase/README.md](supabase/README.md)). Do not share a project with another farm: their records would mix.
2. In this repository, Settings > Secrets and variables > Actions > **Variables**, add `API_BASE_URL` = `https://YOUR-PROJECT-REF.supabase.co/functions/v1/api/v1/`.
3. Add the Android signing secrets ([android/README.md](android/README.md)).
4. Actions tab: run **Build Android APK** and **Desktop app**.

Until step 2 is done, both apps open but say they have no server address yet.

Never commit secrets, keystores or real keys. This repository is public. Backend secrets live in Supabase function secrets; only `supabase/.env.example` (placeholders) belongs in git.
