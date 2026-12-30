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
            .setTitle("Unlock Easthood Farms")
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
        contentDescription = if (described) "Easthood Farms logo" else null,
        modifier = Modifier.size(size),
    )
}

@Composable
fun LockScreen(vm: AppViewModel) {
    val ctx = LocalContext.current
    var note by remember { mutableStateOf<String?>(null) }
    fun ask() {
        val activity = ctx.findFragmentActivity() ?: return
        AppLock.prompt(activity, onSuccess = { note = null; vm.unlock() }, onFail = { note = it })
    }
    LaunchedEffect(Unit) { ask() }
    ScreenScaffold("Easthood Farms is locked", vm, showBack = false) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { EfLogo(96.dp, described = true) }
        Text("Use your fingerprint or your phone screen lock to open the app.")
        note?.let { Text(it, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
        BigButton("Unlock") { ask() }
        BigButton("Sign out", secondary = true) { vm.logout() }
    }
}

/** Switch on the home screens. */
@Composable
fun AppLockToggle(vm: AppViewModel) {
    val ctx = LocalContext.current
    if (!AppLock.available(ctx)) return
    Section("App lock") {
        Text("Ask for your fingerprint or screen lock when the app is opened or when you come back after a short time away.")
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
}

@Composable
fun StartingScreen(vm: AppViewModel) {
    ScreenScaffold("Easthood Farms", vm, showBack = false) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) { EfLogo(96.dp, described = true) }
        Text("Opening your account. Please wait a moment.", modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}
