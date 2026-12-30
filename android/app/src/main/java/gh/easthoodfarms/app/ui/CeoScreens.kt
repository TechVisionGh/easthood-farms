package gh.easthoodfarms.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.Checkbox
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

/** A checkbox that reads as one control to TalkBack: "Show what I type, checkbox, not checked". */
@Composable
internal fun ShowToggle(checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .toggleable(value = checked, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Text("Show what I type", Modifier.padding(start = 8.dp))
    }
}

// ------------------------------------------------------------------ Pay and Claim setup

@Composable
fun PaymentsSetupScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadPayclaim() }
    val ctx = LocalContext.current
    val current = vm.payclaim
    var apiKey by rememberSaveable { mutableStateOf("") }
    var secret by rememberSaveable { mutableStateOf("") }
    var number by rememberSaveable { mutableStateOf("") }
    var numberTouched by rememberSaveable { mutableStateOf(false) }
    var show by rememberSaveable { mutableStateOf(false) }
    val shownNumber = if (numberTouched) number else current?.receivingNumber.orEmpty()

    ScreenScaffold("Payments setup", vm) {
        if (current == null) { Text("Loading..."); return@ScreenScaffold }

        Section("Where things stand") {
            Text("API key: ${current.apiKey.label}")
            Text("Webhook secret: ${current.webhookSecret.label}")
            Text("MoMo number cashiers show customers: ${current.receivingNumber.ifBlank { "not set" }}")
            Text("Saved keys are kept encrypted and are never shown again.")
        }

        Section("Enter your Pay and Claim details") {
            Text("Leave a box empty to keep what is already saved.")
            Field("API key (starts with pck_live_)", apiKey, { apiKey = it }, password = !show)
            Field("Webhook secret (starts with whsec_)", secret, { secret = it }, password = !show)
            Field("MoMo number customers pay to", shownNumber, { number = it; numberTouched = true }, KeyboardType.Phone)
            ShowToggle(show) { show = it }
            BigButton(
                "Save",
                enabled = !vm.busy && (apiKey.isNotBlank() || secret.isNotBlank() || (numberTouched && number.isNotBlank())),
            ) {
                vm.savePayclaim(apiKey, secret, if (numberTouched) number else "")
                apiKey = ""; secret = ""; number = ""; numberTouched = false
            }
            BigButton("Test connection", secondary = true, enabled = !vm.busy) { vm.testPayclaim() }
        }

        Section("Tell Pay and Claim where to send payments") {
            Text("In your Pay and Claim account, set the webhook address to this, then press Send a test there.")
            Text(current.webhookUrl.ifBlank { "Address not available yet." }, fontWeight = FontWeight.Bold)
            if (current.webhookUrl.isNotBlank()) {
                BigButton("Copy webhook address", secondary = true) {
                    val clip = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clip.setPrimaryClip(ClipData.newPlainText("Webhook address", current.webhookUrl))
                    vm.say("Webhook address copied.")
                }
            }
        }
    }
}

// ------------------------------------------------------------------ team

@Composable
fun TeamScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadTeam() }
    val isCeo = vm.me?.isCeoLike == true
    ScreenScaffold("Team and accounts", vm) {
        if (isCeo) {
            BigButton("Add a general manager") { vm.go(Screen.AddPerson("CEO")) }
            BigButton("Add a production manager") { vm.go(Screen.AddPerson("MANAGER")) }
            BigButton("Add a cashier", secondary = true) { vm.go(Screen.AddPerson("CASHIER")) }
        } else {
            Text("Only a manager can add accounts. Ask your general manager if someone new needs an account.")
        }
        if (vm.team.isEmpty() && !vm.busy) Text("Nobody has been added yet.")
        vm.team.forEach { m ->
            val summary = "${m.name}. ${m.roleLabel}. ${if (m.active) "Active" else "Suspended"}."
            Card(Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) { vm.go(Screen.TeamMemberScreen(m.id)) }
                .semantics { contentDescription = "$summary Double tap to open." }) {
                Column(Modifier.padding(12.dp)) {
                    Text(m.name, fontWeight = FontWeight.Bold)
                    Text("${m.roleLabel}, username ${m.username}")
                    Text(if (m.active) "Active" else "Suspended")
                }
            }
        }
    }
}

@Composable
fun TeamMemberScreen(vm: AppViewModel, id: Long) {
    val m = vm.team.firstOrNull { it.id == id }
    var password by rememberSaveable { mutableStateOf("") }
    var show by rememberSaveable { mutableStateOf(false) }
    var newRole by rememberSaveable { mutableStateOf("") }
    var mgrId by rememberSaveable { mutableStateOf(-1L) }
    val isCeo = vm.me?.isCeoLike == true
    val managers = vm.team.filter { it.role == "MANAGER" && it.active && it.id != id }
    ScreenScaffold(m?.name ?: "Account", vm) {
        if (m == null) { Text("This account is not in the list. Go back and refresh."); return@ScreenScaffold }
        Section("Account") {
            Text("${m.roleLabel}, username ${m.username}")
            if (m.branch.isNotBlank()) Text("Branch: ${m.branch}")
            Text(if (m.active) "Active" else "Suspended. They cannot sign in.")
            BigButton(if (m.active) "Suspend this account" else "Make active again", danger = m.active, enabled = !vm.busy) {
                vm.setActive(m.id, !m.active)
            }
        }
        if (isCeo) {
            Section("Change role") {
                Text("Move this person between the three roles. A General Manager can add and manage staff, like you.")
                listOf("CASHIER" to "Cashier", "MANAGER" to "Production Manager", "CEO" to "General Manager").forEach { (value, lab) ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()
                        .selectable(selected = newRole == value, role = Role.RadioButton) { newRole = value }.padding(vertical = 2.dp)) {
                        RadioButton(selected = newRole == value, onClick = null)
                        Text(lab, modifier = Modifier.padding(start = 8.dp))
                    }
                }
                if (newRole == "CASHIER") {
                    Text("Reports to which production manager:")
                    managers.forEach { mm ->
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()
                            .selectable(selected = mgrId == mm.id, role = Role.RadioButton) { mgrId = mm.id }.padding(vertical = 2.dp)) {
                            RadioButton(selected = mgrId == mm.id, onClick = null)
                            Text(mm.name, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
                val ready = newRole.isNotBlank() && newRole != m.role && (newRole != "CASHIER" || mgrId > 0)
                BigButton("Change role", enabled = !vm.busy && ready) {
                    vm.changeRole(m.id, newRole, if (newRole == "CASHIER") mgrId else null); newRole = ""
                }
            }
        }
        Section("Set a new password") {
            Text("They are signed out everywhere and must use the new password. Tell them in person.")
            Field("New password (10 or more characters)", password, { password = it }, password = !show)
            ShowToggle(show) { show = it }
            BigButton("Change password", enabled = !vm.busy && password.length >= 10) {
                vm.resetPassword(m.id, password)
                password = ""
            }
        }
    }
}

@Composable
fun AddPersonScreen(vm: AppViewModel, role: String) {
    LaunchedEffect(Unit) { vm.loadTeam() }
    val isCeo = vm.me?.isCeoLike == true
    val needsManager = role == "CASHIER" && isCeo
    val managers = vm.team.filter { it.role == "MANAGER" && it.active }
    var name by rememberSaveable { mutableStateOf("") }
    var username by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var phone by rememberSaveable { mutableStateOf("") }
    var branch by rememberSaveable { mutableStateOf("Main") }
    var managerId by rememberSaveable { mutableStateOf(-1L) }
    var show by rememberSaveable { mutableStateOf(false) }

    val label = when (role) { "CEO" -> "general manager"; "MANAGER" -> "production manager"; else -> "cashier" }
    val ready = name.isNotBlank() && username.trim().length >= 3 && password.length >= 10 &&
        (!needsManager || managerId > 0)

    ScreenScaffold("Add a $label", vm) {
        Section("Details") {
            Field("Full name", name, { name = it })
            Field("Username for signing in", username, { username = it })
            Field("Password (10 or more characters)", password, { password = it }, password = !show)
            ShowToggle(show) { show = it }
            Field("Phone number (optional)", phone, { phone = it }, KeyboardType.Phone)
            Field("Branch", branch, { branch = it })
        }
        if (needsManager) {
            Section("Who does this cashier report to?") {
                if (managers.isEmpty()) {
                    Text("Add a production manager first. Every cashier reports to one.")
                }
                managers.forEach { m ->
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .selectable(selected = managerId == m.id, role = Role.RadioButton) { managerId = m.id },
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        RadioButton(selected = managerId == m.id, onClick = null)
                        Text(m.name)
                    }
                }
            }
        }
        BigButton("Create $label account", enabled = !vm.busy && ready) {
            vm.createStaff(
                username, password, role, name, phone, branch,
                if (role == "CASHIER" && isCeo) managerId else null,
            )
        }
        if (!ready) Text("Fill in the name, a username of 3 or more characters and a password of 10 or more.")
    }
}

// ------------------------------------------------------------------ unmatched payments

@Composable
fun UnmatchedScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadUnmatched() }
    var settling by rememberSaveable { mutableStateOf(-1L) }
    var note by rememberSaveable { mutableStateOf("") }
    val open = vm.unmatched.filter { !it.resolved }

    ScreenScaffold("Unmatched payments", vm) {
        Text("Money Pay and Claim reported that Eastward Farms did not count as a sale. None of it is counted as revenue until you settle it.")
        if (open.isEmpty() && !vm.busy) Text("Nothing waiting. Every payment is accounted for.")
        open.forEach { p ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(p.reasonLabel, fontWeight = FontWeight.Bold)
                    Text("Amount: GHS ${p.amount ?: "unknown"}")
                    if (p.payerName.isNotBlank()) Text("Paid by: ${p.payerName}")
                    if (p.network.isNotBlank()) Text("Network: ${p.network}")
                    if (p.transactionId.isNotBlank()) Text("Transaction ID: ${p.transactionId}")
                    if (p.referenceCode.isNotBlank()) Text("Code: ${p.referenceCode}")
                    Text("Received: ${prettyTime(p.createdAt)}")
                    BigButton("Mark as settled", secondary = true) { settling = p.id; note = "" }
                }
            }
        }
        val settled = vm.unmatched.count { it.resolved }
        if (settled > 0) Text("$settled earlier item${if (settled > 1) "s" else ""} already settled.")
    }

    if (settling > 0) {
        AlertDialog(
            onDismissRequest = { settling = -1 },
            title = { Text("How was this settled?") },
            text = { Field("Short note (for example: refunded the customer)", note, { note = it }) },
            confirmButton = {
                TextButton(enabled = note.isNotBlank(), onClick = { vm.resolveUnmatched(settling, note); settling = -1 }) { Text("Save") }
            },
            dismissButton = { TextButton(onClick = { settling = -1 }) { Text("Cancel") } },
        )
    }
}
