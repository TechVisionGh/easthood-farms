package gh.easthoodfarms.app.ui

import android.Manifest
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import gh.easthoodfarms.app.location.hasLocationPermission

// ------------------------------------------------------------------ sign in

@Composable
fun LoginScreen(vm: AppViewModel) {
    // The username and role used last time are filled in, so people only type the password.
    val prefs = LocalContext.current.getSharedPreferences("ef_ui", android.content.Context.MODE_PRIVATE)
    var role by rememberSaveable { mutableStateOf(prefs.getString("last_role", "CASHIER") ?: "CASHIER") }
    var username by rememberSaveable { mutableStateOf(prefs.getString("last_username", "") ?: "") }
    var password by rememberSaveable { mutableStateOf("") }

    ScreenScaffold("Eastward Farms", vm, showBack = false) {
        androidx.compose.foundation.layout.Column(
            Modifier.fillMaxWidth(),
            horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally,
        ) {
            EfLogo(112.dp, described = true)
            Text("Poultry farm management", style = MaterialTheme.typography.titleLarge)
        }
        FarmBanner("Welcome to Eastward Farms", "Manage your farm, production and sales in one place.")
        if (!vm.isConfigured) {
            Text(
                "This build has no server address yet. Rebuild the app with your backend address (see README).",
                color = MaterialTheme.colorScheme.error,
            )
        }
        Section("Sign in as") {
            RoleOptions(role) { role = it }
        }
        Field("Username", username, { username = it })
        Field("Password", password, { password = it }, KeyboardType.Password, password = true)
        BigButton("Sign in", enabled = !vm.busy && username.isNotBlank() && password.isNotEmpty() && vm.isConfigured) {
            vm.login(username, password, role)
        }
        BigButton("Forgot my password", secondary = true, enabled = !vm.busy) { vm.go(Screen.ForgotPassword) }
        BigButton("I have a reset code", secondary = true, enabled = !vm.busy) { vm.go(Screen.ResetWithCode) }
        Text(
            "Once you sign in, you stay signed in on this phone until you choose Sign out.",
            style = MaterialTheme.typography.bodySmall,
        )
        Text("App version ${gh.easthoodfarms.app.BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun RoleOptions(selected: String, onSelect: (String) -> Unit) {
    val options = listOf("CASHIER" to "Cashier", "MANAGER" to "Production Manager", "CEO" to "General Manager")
    Column(Modifier.selectableGroup()) {
        options.forEach { (value, label) ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .selectable(selected = selected == value, onClick = { onSelect(value) }, role = Role.RadioButton)
                    .padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                RadioButton(selected = selected == value, onClick = null)
                Text(label, modifier = Modifier.padding(start = 12.dp))
            }
        }
    }
}

// ------------------------------------------------------------------ cashier home (KYC, consent, clock in)

private fun permissionsToAsk(): Array<String> {
    val list = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
    if (Build.VERSION.SDK_INT >= 33) list.add(Manifest.permission.POST_NOTIFICATIONS)
    return list.toTypedArray()
}

@Composable
fun CashierHomeScreen(vm: AppViewModel) {
    val me = vm.me ?: return
    val ctx = LocalContext.current
    var pending by rememberSaveable { mutableStateOf("") }

    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        if (hasLocationPermission(ctx)) {
            when (pending) {
                "consent" -> vm.setConsent(true)
                "clockin" -> vm.clockIn()
            }
        } else {
            vm.say("Location permission was not allowed. Open Android settings, choose Apps, Eastward Farms, Permissions, and allow Location.")
        }
        pending = ""
    }

    ScreenScaffold("My work, ${me.name}", vm, showBack = false) {
        Text("Before you can sell: your KYC is approved, location sharing is allowed, and you are clocked in.")

        Section("1. KYC") {
            Text("Status: ${kycLabel(me.kycStatus)}")
            if (me.kycNote.isNotBlank()) Text("Reviewer note: ${me.kycNote}")
            when (me.kycStatus) {
                "NOT_SUBMITTED" -> BigButton("Start KYC") { vm.go(Screen.Kyc) }
                "REJECTED" -> BigButton("Fix and resubmit KYC") { vm.go(Screen.Kyc) }
                "PENDING" -> Text("Your manager is reviewing it.")
            }
        }

        Section("2. Location sharing") {
            Text(
                "While you are clocked in, this app records your phone's location about every " +
                    "${maxOf(1, me.policy.pingIntervalSeconds / 60)} minutes and shows a notification so you always know. " +
                    "It stops when you clock out. You can turn it off, but then you cannot clock in."
            )
            Text("Status: ${if (me.consent) "Allowed" else "Not allowed"}")
            if (me.consent) {
                BigButton("Turn location sharing off", secondary = true, enabled = !me.clockedIn) { vm.setConsent(false) }
                if (me.clockedIn) Text("Clock out first if you want to turn it off.")
            } else {
                BigButton("I agree, allow location sharing") {
                    if (hasLocationPermission(ctx)) vm.setConsent(true) else {
                        pending = "consent"; permissionLauncher.launch(permissionsToAsk())
                    }
                }
            }
        }

        Section("3. Clock in") {
            if (me.policy.workplaceConfigured) Text("Clock-in is allowed only within the approved workplace. Enable precise location.")
            if (me.clockedIn) {
                Text("You clocked in at ${prettyTime(me.clockInAt)}.")
                BigButton("Go to POS") { vm.showPos() }
                BigButton("Clock out", secondary = true, enabled = !vm.busy) { vm.clockOut() }
            } else {
                val ready = me.kycStatus == "APPROVED" && me.consent
                if (!ready) Text("Finish steps 1 and 2 first.")
                BigButton("Clock in", enabled = ready && !vm.busy) {
                    if (hasLocationPermission(ctx)) vm.clockIn() else {
                        pending = "clockin"; permissionLauncher.launch(permissionsToAsk())
                    }
                }
            }
        }

        AppLockToggle(vm)
        BigButton("Sign out", secondary = true) { vm.logout() }
    }
}

/** Clock in and out for managers. Their shift and location are visible to the CEO. */
@Composable
fun MyShiftSection(vm: AppViewModel) {
    val me = vm.me ?: return
    val ctx = LocalContext.current
    var pending by rememberSaveable { mutableStateOf("") }
    val permissionLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        if (hasLocationPermission(ctx)) {
            when (pending) {
                "consent" -> vm.setConsent(true)
                "clockin" -> vm.clockIn()
            }
        } else {
            vm.say("Location permission was not allowed. Open Android settings, choose Apps, Eastward Farms, Permissions, and allow Location.")
        }
        pending = ""
    }
    Section("My shift") {
        Text(
            "Your clock in and clock out times, and your phone's location while you are clocked in, are visible to the CEO. " +
                "The location is recorded about every ${maxOf(1, me.policy.pingIntervalSeconds / 60)} minutes and a notification shows while it runs.",
        )
        Text("Location sharing: ${if (me.consent) "Allowed" else "Not allowed"}")
        if (me.policy.workplaceConfigured) Text("Clock-in is allowed only within the approved workplace. Enable precise location.")
        if (!me.consent) {
            BigButton("I agree, allow location sharing") {
                if (hasLocationPermission(ctx)) vm.setConsent(true) else {
                    pending = "consent"; permissionLauncher.launch(permissionsToAsk())
                }
            }
        }
        if (me.clockedIn) {
            Text("You clocked in at ${prettyTime(me.clockInAt)}.")
            BigButton("Clock out", enabled = !vm.busy) { vm.clockOut() }
        } else {
            if (!me.consent) Text("Allow location sharing first, then you can clock in.")
            BigButton("Clock in", enabled = me.consent && !vm.busy) {
                if (hasLocationPermission(ctx)) vm.clockIn() else {
                    pending = "clockin"; permissionLauncher.launch(permissionsToAsk())
                }
            }
        }
        if (me.consent && !me.clockedIn) {
            BigButton("Turn location sharing off", secondary = true) { vm.setConsent(false) }
        }
    }
}

fun kycLabel(status: String) = when (status) {
    "NOT_SUBMITTED" -> "Not submitted"
    "PENDING" -> "Waiting for review"
    "APPROVED" -> "Approved"
    "REJECTED" -> "Rejected, please resubmit"
    else -> status
}

// ------------------------------------------------------------------ KYC form

@Composable
fun KycScreen(vm: AppViewModel) {
    val ctx = LocalContext.current
    var legalName by rememberSaveable { mutableStateOf("") }
    var dob by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf("") }
    var emName by rememberSaveable { mutableStateOf("") }
    var emPhone by rememberSaveable { mutableStateOf("") }
    var idType by rememberSaveable { mutableStateOf("Ghana Card") }
    var idNumber by rememberSaveable { mutableStateOf("") }
    var idUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    var selfieUri by rememberSaveable { mutableStateOf<Uri?>(null) }
    var target by rememberSaveable { mutableStateOf("") }
    var cameraUri by rememberSaveable { mutableStateOf<Uri?>(null) }

    val takePhoto = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri
        if (ok && uri != null) {
            if (target == "id") idUri = uri else selfieUri = uri
            vm.say(if (target == "id") "ID photo added." else "Selfie added.")
        } else vm.say("No photo was captured. You can try again or choose from your gallery.")
    }
    val pickPhoto = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            if (target == "id") idUri = uri else selfieUri = uri
            vm.say(if (target == "id") "ID photo added." else "Selfie added.")
        }
    }

    @Composable
    fun PhotoPicker(which: String, title: String, uri: Uri?) {
        Section(title) {
            Text(if (uri != null) "Photo added." else "No photo yet.")
            BigButton("Take photo: $title", secondary = true) {
                target = which
                try {
                    val u = newPhotoUri(ctx); cameraUri = u; takePhoto.launch(u)
                } catch (_: Exception) { vm.say("The camera could not be opened. Choose a photo from your gallery instead.") }
            }
            BigButton("Choose from gallery: $title", secondary = true) { target = which; try { pickPhoto.launch("image/*") } catch (_: Exception) { vm.say("The gallery could not be opened. Try taking a photo instead.") } }
        }
    }

    ScreenScaffold("KYC details", vm) {
        Text("Your manager reviews this. The ID number is stored encrypted, and the photos can be seen only by your supervisors.")
        Field("Full legal name", legalName, { legalName = it })
        Field("Date of birth (YYYY-MM-DD)", dob, { dob = it }, KeyboardType.Ascii)
        Field("Residential address", address, { address = it })
        Field("Emergency contact name", emName, { emName = it })
        Field("Emergency contact phone", emPhone, { emPhone = it }, KeyboardType.Phone)
        Section("ID type") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("Ghana Card", "Voter ID", "Passport", "Driver's licence").forEach { t ->
                    FilterChip(selected = idType == t, onClick = { idType = t }, label = { Text(t) })
                }
            }
        }
        Field("ID number", idNumber, { idNumber = it })
        PhotoPicker("id", "Photo of the ID (front)", idUri)
        PhotoPicker("selfie", "Selfie", selfieUri)

        val complete = listOf(legalName, dob, address, emName, emPhone, idNumber).all { it.isNotBlank() } &&
            idUri != null && selfieUri != null
        val validDob = runCatching { java.time.LocalDate.parse(dob.trim()) }.getOrNull()
        val validDate = validDob != null && !validDob.isAfter(java.time.LocalDate.now().minusYears(18))
        if (!complete) Text("Fill in every field and add both photos to continue.")
        if (dob.isNotBlank() && !validDate) Text("Enter a valid date of birth in YYYY-MM-DD format for an adult.")
        BigButton("Submit for review", enabled = complete && validDate && !vm.busy) {
            vm.submitKyc(
                mapOf(
                    "legal_name" to legalName.trim(), "date_of_birth" to dob.trim(),
                    "residential_address" to address.trim(), "emergency_contact_name" to emName.trim(),
                    "emergency_contact_phone" to emPhone.trim(), "id_type" to idType, "id_number" to idNumber.trim(),
                ),
                idUri!!, selfieUri!!,
            )
        }
    }
}
