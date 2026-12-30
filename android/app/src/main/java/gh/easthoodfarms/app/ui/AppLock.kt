package gh.easthoodfarms.app.ui

import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import gh.easthoodfarms.app.R

fun Context.findFragmentActivity(): FragmentActivity? {
    var c: Context = this
    while (c is ContextWrapper) {
        if (c is FragmentActivity) return c
        c = c.baseContext
    }
    return null
}

/** Fingerprint (or the phone's own PIN, pattern or password) before the app opens. */
object AppLock {
    private const val AUTH = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL

    /** False when the phone has no fingerprint and no screen lock, so there is nothing to ask for. */
    fun available(ctx: Context): Boolean = try {
        BiometricManager.from(ctx).canAuthenticate(AUTH) == BiometricManager.BIOMETRIC_SUCCESS
    } catch (_: Throwable) {
        false
    }

    fun prompt(activity: FragmentActivity, onSuccess: () -> Unit, onFail: (String) -> Unit) {
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = onSuccess()
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) =
                onFail("Not unlocked: $errString. Press Unlock to try again.")
        }
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock Eastward Farms")
            .setSubtitle("Use your fingerprint or your phone screen lock")
            .setAllowedAuthenticators(AUTH)
            .build()
        try {
            BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback).authenticate(info)
        } catch (e: Throwable) {
            onFail("The fingerprint prompt could not open. You can turn the lock off after signing in again.")
        }
    }
}

/** An unlock PIN set inside the app, so the app can lock with no fingerprint and on any phone.
 *  Stored only as a salted SHA-256 hash, never the PIN itself. */
object AppPin {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("ef_ui", Context.MODE_PRIVATE)
    fun has(ctx: Context): Boolean = prefs(ctx).contains("pin_hash")
    fun set(ctx: Context, pin: String) {
        val salt = ByteArray(16).also { java.security.SecureRandom().nextBytes(it) }
        prefs(ctx).edit().putString("pin_salt", salt.toHex()).putString("pin_hash", hash(pin, salt)).apply()
    }
    fun clear(ctx: Context) { prefs(ctx).edit().remove("pin_salt").remove("pin_hash").apply() }
    fun verify(ctx: Context, pin: String): Boolean {
        val p = prefs(ctx)
        val saltHex = p.getString("pin_salt", null) ?: return false
        val stored = p.getString("pin_hash", null) ?: return false
        return hash(pin, saltHex.fromHex()) == stored
    }
    private fun hash(pin: String, salt: ByteArray): String {
        val md = java.security.MessageDigest.getInstance("SHA-256")
        md.update(salt); md.update(pin.toByteArray())
        return md.digest().toHex()
    }
    private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
    private fun String.fromHex() = ByteArray(length / 2) { substring(it * 2, it * 2 + 2).toInt(16).toByte() }
}

/** Short double buzz for anything the person should notice. */
object Haptics {
    fun buzz(ctx: Context) {
        try {
            val v: Vibrator = if (Build.VERSION.SDK_INT >= 31) {
                ctx.getSystemService(VibratorManager::class.java).defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                ctx.getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            if (!v.hasVibrator()) return
            v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 120, 80, 120), -1))
        } catch (_: Exception) {
        }
    }
}

@Composable
fun EfLogo(size: Dp, described: Boolean = false) {
    Image(
        painter = painterResource(R.drawable.ic_logo),
        contentDescription = if (described) "Eastward Farms logo" else null,
        modifier = Modifier.size(size),
    )
}

@Composable
fun LockScreen(vm: AppViewModel) {
    val ctx = LocalContext.current
    var note by remember { mutableStateOf<String?>(null) }
    var pin by remember { mutableStateOf("") }
    val hasPin = remember { AppPin.has(ctx) }
    val bioAvailable = remember { AppLock.available(ctx) }
    fun ask() {
        val activity = ctx.findFragmentActivity() ?: return
        AppLock.prompt(activity, onSuccess = { note = null; vm.unlock() }, onFail = { note = it })
    }
    LaunchedEffect(Unit) { if (bioAvailable) ask() }
    ScreenScaffold("Eastward Farms is locked", vm, showBack = false) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { EfLogo(96.dp, described = true) }
        if (bioAvailable) Text("Use your fingerprint or your phone screen lock to open the app.")
        if (hasPin) {
            Field("App PIN", pin, { pin = it.filter { c -> c.isDigit() }.take(8) }, KeyboardType.NumberPassword)
            BigButton("Unlock with PIN", enabled = pin.length >= 4) {
                if (AppPin.verify(ctx, pin)) { note = null; vm.unlock() } else { note = "That PIN is not right. Try again, or sign out."; pin = "" }
            }
        }
        note?.let { Text(it, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        if (bioAvailable) BigButton("Use fingerprint") { ask() }
        BigButton("Sign out", secondary = true) { vm.logout() }
    }
}

/** Switch on the home screens. */
@Composable
fun AppLockToggle(vm: AppViewModel) {
    val ctx = LocalContext.current
    var pin by remember { mutableStateOf("") }
    Section("App lock") {
        Text("Lock the app when it opens or when you come back after a short time away. Unlock with your fingerprint or a PIN you set here.")
        if (AppLock.available(ctx)) {
            androidx.compose.foundation.layout.Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(if (vm.lockEnabled) "Fingerprint lock is on" else "Fingerprint lock is off", style = MaterialTheme.typography.titleSmall)
                Switch(
                    checked = vm.lockEnabled,
                    onCheckedChange = { vm.turnLock(it) },
                    modifier = Modifier.semantics { contentDescription = "Fingerprint lock" },
                )
            }
        }
        Text(if (vm.hasPin) "App PIN: set" else "App PIN: not set", style = MaterialTheme.typography.titleSmall)
        Text("A PIN works even on a phone with no fingerprint.")
        Field(if (vm.hasPin) "New PIN (4 to 8 digits)" else "Set a PIN (4 to 8 digits)", pin, { pin = it.filter { c -> c.isDigit() }.take(8) }, KeyboardType.NumberPassword)
        BigButton(if (vm.hasPin) "Change PIN" else "Set PIN", enabled = pin.length >= 4) { vm.setPin(pin); pin = "" }
        if (vm.hasPin) BigButton("Remove PIN", secondary = true) { vm.clearPin() }
    }
}

@Composable
fun StartingScreen(vm: AppViewModel) {
    ScreenScaffold("Eastward Farms", vm, showBack = false) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { EfLogo(96.dp, described = true) }
        Text("Opening your account. Please wait a moment.", modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}
