package gh.easthoodfarms.app.ui

import android.Manifest
import android.content.Intent
import gh.easthoodfarms.app.location.hasLocationPermission
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private fun eventLabel(kind: String) = when (kind) {
    "POSITION" -> "Position"
    "PERMISSION_GRANTED" -> "Permission granted"
    "PERMISSION_DENIED" -> "Location blocked on the phone"
    "POSITION_UNAVAILABLE" -> "Position unavailable"
    else -> kind
}

// ------------------------------------------------------------------ list

@Composable
fun StaffListScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadHome() }
    val pendingKyc = vm.staff.count { it.kycStatus == "PENDING" }

    val isCeo = vm.me?.isCeoLike == true
    ScreenScaffold(if (isCeo) "CEO home" else "Cashiers", vm, showBack = false) {
        val overview = vm.homeOverview
        val missing = if (vm.busy) "Loading" else "Unavailable"
        FarmBanner("Farm overview", (vm.me?.name.orEmpty()) + " · " + if (isCeo) "General management" else "Production management")
        FarmMetricGrid(listOf(
            FarmMetric("Live birds", overview?.birds?.toString() ?: missing, overview?.activeFlocks?.let { "$it active flocks" } ?: "Approved birds"),
            FarmMetric("Eggs today", overview?.eggs ?: if (overview?.recorded == 0) "Not recorded" else missing,
                overview?.let { it.date + " · " + (it.recorded ?: "?") + "/" + (it.dailyFlocks ?: "?") + " flocks recorded" + (it.eggs?.toLongOrNull()?.let { n -> " · " + (n / 30) + " crates + " + (n % 30) + " loose eggs" } ?: "") } ?: "Approved records"),
            FarmMetric("Flock approvals", overview?.pending?.toString() ?: missing, "Daily records waiting"),
            FarmMetric("Stock alerts", overview?.alerts?.toString() ?: missing, "Low or out of stock"),
            FarmMetric("Staff on shift", overview?.onShift?.toString() ?: missing, overview?.staffCount?.let { "Of $it staff" } ?: "Your team"),
            FarmMetric("KYC awaiting review", overview?.staffCount?.let { pendingKyc.toString() } ?: missing, "Staff verification"),
        ))
        Section("Farm health and biosecurity alerts") {
            val alerts = overview?.farmAlerts
            if (alerts == null) Text(if (vm.busy) "Loading alerts" else "Alerts unavailable. Refresh to try again.")
            else {
                Text(alerts.vaccines.size.toString() + " vaccination reminders due within 7 days; " + alerts.operations.sumOf { it.count } + " open follow-ups.")
                alerts.vaccines.take(20).forEach { alert ->
                    BigButton(alert.flock + ": " + alert.name + ", " + alert.status.replace('_',' ').lowercase() + " (" + alert.date + ")", secondary = true) { vm.go(Screen.FlockInsightsScreen(alert.flockId)) }
                }
                alerts.operations.take(20).forEach { alert ->
                    BigButton(alert.flock + ": " + alert.count + " open biosecurity follow-ups", secondary = true) { vm.go(Screen.FlockInsightsScreen(alert.flockId)) }
                }
                if (alerts.vaccines.size > 20 || alerts.operations.size > 20) Text("Open Birds to review remaining flocks.")
            }
        }
        BigButton("Refresh overview", secondary = true, enabled = !vm.busy) { vm.loadHome() }
        if (!isCeo) MyShiftSection(vm) else WorkplaceSettings(vm)
        Section("Farm operations") {
            if (isCeo) {
                BigButton("Stock: approve and load") { vm.go(Screen.Stock) }
                BigButton("Birds: flocks and daily records", secondary = true) { vm.go(Screen.Flocks) }
            } else {
                // One daily record: eggs, deaths and birds. Once the CEO approves it, the eggs go into stock.
                BigButton("Daily record: eggs, deaths and birds") { vm.go(Screen.RecordFlocks) }
                BigButton("Birds: flocks and records sent", secondary = true) { vm.go(Screen.Flocks) }
                BigButton("Stock: view", secondary = true) { vm.go(Screen.Stock) }
            }
            BigButton("Download reports", secondary = true) { vm.go(Screen.Reports) }
        }
        Section("Finance and sales") {
            BigButton("Expenditure", secondary = true) { vm.go(Screen.Expenses) }
            BigButton("Credit owed by customers", secondary = true) { vm.go(Screen.CreditList) }
            if (isCeo) BigButton("Products and prices", secondary = true) { vm.go(Screen.Products) }
            if (isCeo) BigButton("Payments setup (Pay and Claim)", secondary = true) { vm.go(Screen.PaymentsSetup) }
            BigButton("Unmatched payments", secondary = true) { vm.go(Screen.Unmatched) }
        }
        Section("Team and account") {
            BigButton("Team and accounts", secondary = true) { vm.go(Screen.Team) }
            if (isCeo) BigButton("Password reset requests", secondary = true) { vm.go(Screen.ResetRequests) }
            if (isCeo) BigButton("Email setup", secondary = true) { vm.go(Screen.EmailSetup) }
        }
        if (pendingKyc > 0) Text("$pendingKyc KYC submission${if (pendingKyc > 1) "s" else ""} waiting for your review.", fontWeight = FontWeight.Bold)
        if (overview?.staffCount == null && !vm.busy) Text("Staff information is unavailable. Refresh the overview to try again.")
        if (overview?.staffCount == 0 && !vm.busy) {
            Text(if (isCeo) "There are no managers or cashiers yet. Open Team and accounts to add them."
                 else "No cashiers are assigned to you yet.")
        }
        vm.staff.forEach { r ->
            val isMgr = r.role == "MANAGER"
            val who = if (isMgr) "Manager ${r.name}" else r.name
            val summary = "$who. ${if (r.onShift) "On shift" else "Off shift"}. ${r.state}." +
                (if (isMgr) "" else " KYC ${kycLabel(r.kycStatus)}.") + " Last event ${prettyTime(r.lastEventAt)}."
            Card(Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) { vm.go(Screen.StaffDetailScreen(r.id)) }
                .semantics { contentDescription = "$summary Double tap to open." }) {
                Column(Modifier.padding(12.dp)) {
                    Text(who, fontWeight = FontWeight.Bold)
                    Text(if (r.onShift) "On shift since ${prettyTime(r.clockInAt)}" else "Off shift")
                    Text("Location: ${r.state}${if (!r.consent) " (not consented)" else ""}")
                    if (!isMgr) Text("KYC: ${kycLabel(r.kycStatus)}")
                    Text("Last event: ${prettyTime(r.lastEventAt)}")
                }
            }
        }
        AppLockToggle(vm)
        BigButton("Sign out", secondary = true) { vm.logout() }
    }
}

// ------------------------------------------------------------------ detail and KYC review

@Composable
fun StaffDetailScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadStaffDetail(id) }
    val detail = vm.staffDetail?.takeIf { it.row.id == id }
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var note by rememberSaveable { mutableStateOf("") }
    var photo by remember { mutableStateOf<Pair<String, ByteArray>?>(null) }

    ScreenScaffold(detail?.row?.name ?: "Staff member", vm) {
        if (detail == null) { Text("Loading..."); return@ScreenScaffold }
        val row = detail.row

        Section("Right now") {
            Text(row.state, fontWeight = FontWeight.Bold)
            if (row.role != "MANAGER") Text("KYC: ${kycLabel(row.kycStatus)}")
            val pos = row.lastPosition
            if (pos != null) {
                Text("Last known position: ${pos.latitude}, ${pos.longitude} at ${prettyTime(pos.at)}" +
                    (pos.accuracyM?.let { ", accuracy about ${it.toInt()} m" } ?: ""))
                BigButton("Open in Maps", secondary = true) {
                    val uri = Uri.parse("https://www.google.com/maps/search/?api=1&query=${pos.latitude},${pos.longitude}")
                    ctx.startActivity(Intent(Intent.ACTION_VIEW, uri))
                }
            } else Text("No position received yet.")
        }

        detail.kyc?.let { kyc ->
            Section("KYC") {
                Text("Status: ${kycLabel(kyc.status)}")
                Text("Legal name: ${kyc.legalName}")
                Text("Date of birth: ${kyc.dateOfBirth ?: "-"}")
                Text("Address: ${kyc.address}")
                Text("Emergency contact: ${kyc.emergencyContact}")
                Text("${kyc.idType} number: " + (vm.revealedId ?: "ends in ${kyc.idLast4}"))
                BigButton("Show full ID number (this is logged)", secondary = true) { vm.revealId(id) }
                BigButton("View ID photo", secondary = true) {
                    scope.launch { vm.loadKycImage(id, "id")?.let { photo = "ID photo" to it } }
                }
                BigButton("View selfie", secondary = true) {
                    scope.launch { vm.loadKycImage(id, "selfie")?.let { photo = "Selfie" to it } }
                }
                if (kyc.status == "PENDING") {
                    Field("Note (required if you reject)", note, { note = it })
                    BigButton("Approve", enabled = !vm.busy) { vm.decideKyc(id, true, note) }
                    BigButton("Reject", danger = true, enabled = !vm.busy && note.isNotBlank()) { vm.decideKyc(id, false, note) }
                }
            }
        }

        Section("Shifts") {
            if (detail.shifts.isEmpty()) Text("No shifts yet.")
            detail.shifts.forEach {
                Text("${prettyTime(it.clockInAt)} to ${if (it.clockOutAt != null) prettyTime(it.clockOutAt) else "still on shift"} (${minutesLabel(it.minutes)})")
                if (it.latitude != null && it.longitude != null) {
                    Text("Clock-in location: ${it.latitude}, ${it.longitude}" + (it.accuracy?.let { a -> ", accuracy about ${a.toInt()} m" } ?: ""))
                    BigButton("Open clock-in location in Google Maps", secondary = true) {
                        ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/search/?api=1&query=${it.latitude},${it.longitude}")))
                    }
                }
            }
        }

        Section("Location events (latest 100)") {
            if (detail.events.isEmpty()) Text("No location events yet.")
            detail.events.take(100).forEach {
                val where = if (it.latitude != null) " ${it.latitude}, ${it.longitude}" else ""
                Text("${prettyTime(it.at)}: ${eventLabel(it.kind)}$where")
            }
            Text(
                "Gaps mean the phone was not sending: the app closed, no signal, battery saver, or location off. " +
                    "A gap alone does not prove the person was away."
            )
        }

        photo?.let { shown ->
            val title = shown.first
            val bytes = shown.second
            val bmp = remember(bytes) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
            AlertDialog(
                onDismissRequest = { photo = null },
                confirmButton = { TextButton(onClick = { photo = null }) { Text("Close") } },
                title = { Text(title) },
                text = {
                    if (bmp != null) {
                        Image(bitmap = bmp.asImageBitmap(), contentDescription = "$title of ${row.name}",
                            modifier = Modifier.fillMaxWidth().heightIn(max = 420.dp))
                    } else Text("The photo could not be shown.")
                },
            )
        }
    }
}

@Composable
private fun WorkplaceSettings(vm: AppViewModel) {
    val site = vm.me?.policy?.workplace
    val ctx = LocalContext.current
    var name by rememberSaveable(site?.name) { mutableStateOf(site?.name ?: "") }
    var lat by rememberSaveable(site?.latitude) { mutableStateOf(site?.latitude ?: "") }
    var lng by rememberSaveable(site?.longitude) { mutableStateOf(site?.longitude ?: "") }
    var radius by rememberSaveable(site?.radius) { mutableStateOf(site?.radius?.toString() ?: "100") }
    val pick = { vm.pickWorkplaceHere { a, b -> lat = a; lng = b } }
    val askPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        if (hasLocationPermission(ctx)) pick()
        else vm.say("Location permission was not allowed. Open Android settings, choose Apps, Eastward Farms, Permissions, and allow precise Location.")
    }
    Section("Workplace clock-in") {
        Text(if (site == null) "Not set yet, so nobody can clock in. Stand at the centre of the farm and use your current location." else "Clock-in is allowed only within ${site.radius} metres of ${site.name}.")
        Text("Staff can clock in only when their phone or computer shows they are inside this area. Simulated locations are refused.")
        Field("Workplace name", name, { name = it })
        BigButton("Use my current location", enabled = !vm.busy) {
            if (hasLocationPermission(ctx)) pick()
            else askPermission.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }
        Field("Workplace latitude", lat, { lat = it })
        Field("Workplace longitude", lng, { lng = it })
        if (lat.isNotBlank() && lng.isNotBlank()) {
            BigButton("Check the workplace on Google Maps", enabled = true) {
                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/search/?api=1&query=${lat.trim()},${lng.trim()}")))
            }
        }
        Field("Allowed distance from the centre, in metres (25 to 2000)", radius, { radius = it })
        BigButton("Save workplace and enforce clock-in", enabled = !vm.busy && name.isNotBlank() && lat.isNotBlank() && lng.isNotBlank() && radius.isNotBlank()) {
            vm.saveWorkplace(name, lat, lng, radius)
        }
    }
}
