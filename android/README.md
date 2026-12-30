# Eastward Farms Android app

Native Android (Kotlin, Jetpack Compose, minimum Android 8.0). It talks only to the Eastward Farms backend in `../supabase` (Supabase edge functions).

## Status
The app compiles and builds an APK. It has not been tested on a real phone yet under the Eastward Farms name. Test it on a phone before giving it to staff, especially location tracking on the Android versions your cashiers use.

## Build the APK without installing anything (GitHub)
1. The repository already contains the workflow at `.github/workflows/android.yml`.
2. In the repository: Settings > Secrets and variables > Actions > Variables > New variable.
   Name `API_BASE_URL`, value `https://YOUR-PROJECT-REF.supabase.co/functions/v1/api/v1/` (https, ending in a slash).
3. Open the Actions tab, run **Build Android APK**. When it finishes, download `easthood-farms-debug-apk` and install `app-debug.apk` on the phone (allow installs from your file manager or browser when asked).

Or locally with Android Studio: open the `android` folder, set `apiBaseUrl` in `gradle.properties`, press Run.

The debug APK is fine for your own staff. For Google Play you need a signed release build, which is a separate step.

## What staff see
**Cashier:** sign in, KYC form with camera or gallery photos, location agreement and Android permission, clock in (needs a fresh GPS fix), then the till: new sale, pay by cash with live change, Mobile Money with a code that confirms itself, or Mobile Money manual by transaction ID, then a shareable receipt. A visible notification shows whenever location is being shared.

**Manager and CEO:** the list of cashiers with shift and location state, last known position with a Maps link, shifts, the location event log, and KYC review with ID photo, selfie, full ID number on request (logged), approve or reject with a reason.

## Location tracking: what it does and does not do
- Records a point about every 2 minutes while clocked in, through a foreground service with a notification. Points wait in encrypted storage when there is no signal and upload later with their original times.
- Stops at clock-out, when consent is withdrawn, or when the session ends.
- The phone's battery saver or an aggressive manufacturer setting (common on some Android brands) can still stop it; the manager then sees a gap. Ask staff to exclude Eastward Farms from battery optimisation.
- A cashier can turn off location in Android settings; the manager sees "Location blocked on the phone" rather than silence.
- Positions can be spoofed with mock-location apps. Treat them as evidence to review.

## Accessibility
Written for TalkBack: every control has a text label, headings are marked, status and change messages are live regions, the reference code is read letter by letter, and touch targets are at least 52 dp. Please test with TalkBack on a real phone and report what is awkward.

## Not included
Instant push notifications (background alerts are checked about every 15 minutes), offline selling, restarting the tracker after a phone reboot (the cashier opens the app), release signing, iOS.

## Updating the app without uninstalling

Android installs a new APK over the old app only when it is signed with the same key and has a higher
version number. The version number comes from the CI run number. For the key, add two repository secrets
(Settings, Secrets and variables, Actions): `EF_KEYSTORE_BASE64` (the keystore file, base64 encoded) and
`EF_KEYSTORE_PASSWORD`. Without them, or without the `API_BASE_URL` variable, CI still builds a test APK but does not
publish it, because a throwaway key would block later updates. Never commit the keystore or its password.

## Stock alerts
The Stock screen shows **Inventory alerts** to the CEO and managers: every product on sale whose approved stock is at or below its warning level, including products that are out of stock. A warning level of zero turns the alert off for that product.
