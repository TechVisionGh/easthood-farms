package gh.easthoodfarms.app.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

// ------------------------------------------------------------------ before sign in

@Composable
fun ForgotPasswordScreen(vm: AppViewModel) {
    var role by rememberSaveable { mutableStateOf("CASHIER") }
    var username by rememberSaveable { mutableStateOf("") }

    ScreenScaffold("Forgot my password", vm) {
        Section("Who are you?") { RoleOptions(role) { role = it } }
        Text(
            if (role == "CEO") {
                "A reset code will be emailed to the recovery email saved in Email setup. It works for 30 minutes."
            } else {
                "Your request goes to the CEO. Nothing is sent until the CEO approves it. " +
                    "The CEO then gives you a code to use under I have a reset code."
            },
        )
        Field("Username", username, { username = it })
        BigButton(if (role == "CEO") "Email me a code" else "Ask the CEO to approve", enabled = !vm.busy && username.isNotBlank()) {
            vm.forgotPassword(username, role)
        }
        BigButton("I already have a code", secondary = true) { vm.back(); vm.go(Screen.ResetWithCode) }
    }
}

@Composable
fun ResetWithCodeScreen(vm: AppViewModel) {
    var username by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var show by rememberSaveable { mutableStateOf(false) }

    ScreenScaffold("Reset with a code", vm) {
        Text("Enter your username, the code you were given and a new password of at least 10 characters.")
        Field("Username", username, { username = it })
        Field("Reset code (like ABCD-2345)", code, { code = it })
        Field("New password", password, { password = it }, KeyboardType.Password, password = !show)
        ShowToggle(show) { show = it }
        BigButton(
            "Change password",
            enabled = !vm.busy && username.isNotBlank() && code.isNotBlank() && password.length >= 10,
        ) { vm.resetWithCode(username, code, password) }
    }
}

// ------------------------------------------------------------------ CEO: requests

@Composable
fun ResetRequestsScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadResetRequests() }
    ScreenScaffold("Password reset requests", vm) {
        Text(
            "When you approve a request, a code is emailed to you, not to the person. " +
                "Give them the code yourself. It works for 30 minutes.",
        )
        if (vm.resetRequests.isEmpty() && !vm.busy) Text("No requests waiting.", fontWeight = FontWeight.Bold)
        vm.resetRequests.forEach { r -> RequestCard(vm, r) }
    }
}

@Composable
private fun RequestCard(vm: AppViewModel, r: gh.easthoodfarms.app.data.ResetRequest) {
    var newPassword by rememberSaveable(r.id) { mutableStateOf("") }
    var show by rememberSaveable(r.id) { mutableStateOf(false) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(8.dp)) {
            Text("${r.name} (${r.roleLabel})", fontWeight = FontWeight.Bold)
            Text("Username ${r.username}. Asked ${prettyTime(r.requestedAt)}.")
            Text("Option 1: type a new password for ${r.name} now.")
            Field("New password for ${r.name} (10 or more characters)", newPassword, { newPassword = it },
                KeyboardType.Password, password = !show)
            ShowToggle(show) { show = it }
            BigButton("Set this password for ${r.name}", enabled = !vm.busy && newPassword.length >= 10) {
                vm.setPasswordForRequest(r.id, newPassword)
                newPassword = ""
            }
            Text("Option 2: email yourself a one-time code to pass on.")
            BigButton("Approve and email me the code for ${r.name}", secondary = true, enabled = !vm.busy) { vm.approveReset(r.id) }
            BigButton("Decline request from ${r.name}", secondary = true, enabled = !vm.busy) { vm.denyReset(r.id) }
        }
    }
}

// ------------------------------------------------------------------ CEO: email setup

@Composable
fun EmailSetupScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadEmail() }
    val current = vm.emailStatus
    var gmailUser by rememberSaveable { mutableStateOf("") }
    var gmailPass by rememberSaveable { mutableStateOf("") }
    var key by rememberSaveable { mutableStateOf("") }
    var sender by rememberSaveable { mutableStateOf("") }
    var mine by rememberSaveable { mutableStateOf("") }
    var show by rememberSaveable { mutableStateOf(false) }

    ScreenScaffold("Email setup", vm) {
        if (current == null) { Text("Loading..."); return@ScreenScaffold }
        Section("Where things stand") {
            Text("Gmail sender: " + current.gmailUser.ifBlank { "not set" } + if (current.gmailReady) " (ready)" else "")
            Text("Your email for reset codes: ${current.ceoEmail.ifBlank { "not set" }}")
        }
        Section("Gmail (recommended, about 500 emails a day)") {
            Text(
                "On the Gmail account: turn on 2-Step Verification, then Google Account, Security, App passwords, " +
                    "create one for Mail, and paste the 16 letters below. Leave a box empty to keep what is saved.",
            )
            Field("Gmail address that sends", gmailUser, { gmailUser = it }, KeyboardType.Email)
            Field("Google app password (16 letters)", gmailPass, { gmailPass = it }, password = !show)
            Field("Your email, where reset codes arrive", mine, { mine = it }, KeyboardType.Email)
            ShowToggle(show) { show = it }
        }
        Section("Or use Brevo instead") {
            Text("Brevo key: ${current.keyLabel}. Sender address: ${current.sender.ifBlank { "not set" }}.")
            Field("Brevo API key", key, { key = it }, password = !show)
            Field("Sender address (verified in Brevo)", sender, { sender = it }, KeyboardType.Email)
        }
        Section("Save") {
            val filled = gmailUser.isNotBlank() || gmailPass.isNotBlank() || key.isNotBlank() || sender.isNotBlank() || mine.isNotBlank()
            BigButton("Save", enabled = !vm.busy && filled) {
                vm.saveEmail(key, sender, mine, gmailUser, gmailPass)
                gmailUser = ""; gmailPass = ""; key = ""; sender = ""; mine = ""
            }
            BigButton("Send a test email", secondary = true, enabled = !vm.busy) { vm.testEmail() }
        }
    }
}
