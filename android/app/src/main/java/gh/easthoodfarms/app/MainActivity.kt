package gh.easthoodfarms.app

import android.os.Bundle
import androidx.fragment.app.FragmentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import gh.easthoodfarms.app.ui.AppViewModel
import gh.easthoodfarms.app.ui.CashierHomeScreen
import gh.easthoodfarms.app.ui.KycScreen
import gh.easthoodfarms.app.ui.LoginScreen
import gh.easthoodfarms.app.ui.NewSaleScreen
import gh.easthoodfarms.app.ui.EfTheme
import gh.easthoodfarms.app.ui.PosScreen
import gh.easthoodfarms.app.ui.ReceiptScreen
import gh.easthoodfarms.app.ui.SaleDetailScreen
import gh.easthoodfarms.app.ui.Screen
import gh.easthoodfarms.app.ui.StaffDetailScreen
import gh.easthoodfarms.app.ui.StaffListScreen
import gh.easthoodfarms.app.ui.AddPersonScreen
import gh.easthoodfarms.app.ui.PaymentsSetupScreen
import gh.easthoodfarms.app.ui.TeamMemberScreen
import gh.easthoodfarms.app.ui.TeamScreen
import gh.easthoodfarms.app.ui.EmailSetupScreen
import gh.easthoodfarms.app.ui.ForgotPasswordScreen
import gh.easthoodfarms.app.ui.ResetRequestsScreen
import gh.easthoodfarms.app.ui.ResetWithCodeScreen
import gh.easthoodfarms.app.ui.FlocksScreen
import gh.easthoodfarms.app.ui.FlockApprovalsScreen
import gh.easthoodfarms.app.ui.FlockFeedScreen
import gh.easthoodfarms.app.ui.FlockEnvironmentScreen
import gh.easthoodfarms.app.ui.FlockInsightsScreen
import gh.easthoodfarms.app.ui.FlockHealthScreen
import gh.easthoodfarms.app.ui.FlockWeightScreen
import gh.easthoodfarms.app.ui.FlockProfitScreen
import gh.easthoodfarms.app.ui.FlockPricesScreen
import gh.easthoodfarms.app.ui.RecordFlocksScreen
import gh.easthoodfarms.app.ui.UnmatchedScreen
import gh.easthoodfarms.app.ui.AddExpenseScreen
import gh.easthoodfarms.app.ui.CreditDetailScreen
import gh.easthoodfarms.app.ui.CreditListScreen
import gh.easthoodfarms.app.ui.CreditSettingsScreen
import gh.easthoodfarms.app.ui.ExpensesScreen
import gh.easthoodfarms.app.ui.ProductsScreen
import gh.easthoodfarms.app.ui.RecordStockScreen
import gh.easthoodfarms.app.ui.ReportsScreen
import gh.easthoodfarms.app.ui.StockAlertsPanel
import gh.easthoodfarms.app.ui.StockScreen

class MainActivity : FragmentActivity() {
    private val vm: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { EfTheme { AppRoot(vm) } }
    }

    override fun onStop() {
        gh.easthoodfarms.app.Alerts.appVisible = false
        vm.noteLeft()
        super.onStop()
    }

    override fun onStart() {
        super.onStart()
        gh.easthoodfarms.app.Alerts.appVisible = true
        vm.lockIfAway()
    }
}

@Composable
private fun AppRoot(vm: AppViewModel) {
    BackHandler(enabled = vm.stack.size > 1) { vm.back() }
    // Re-check our state when the app comes back to the front (for example after the manager approved KYC).
    val ctx = androidx.compose.ui.platform.LocalContext.current
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (vm.me != null) vm.refreshMe(); vm.resumeUpdate(ctx) }
    // Every notice is spoken aloud for screen reader users and also gives a short buzz.
    val view = androidx.compose.ui.platform.LocalView.current
    fun speak(text: String) { @Suppress("DEPRECATION") view.announceForAccessibility(text) }
    LaunchedEffect(Unit) {
        snapshotFlow { vm.messageSeq }.collect { seq ->
            val text = vm.message
            if (seq > 0 && text != null) {
                gh.easthoodfarms.app.ui.Haptics.buzz(ctx)
                delay(350) // lets the new screen's title finish first
                speak(text)
            }
        }
    }
    LaunchedEffect(Unit) {
        snapshotFlow { vm.update?.code }.collect { code ->
            if (code != null) {
                gh.easthoodfarms.app.ui.Haptics.buzz(ctx)
                delay(350)
                speak("A new version of Eastward Farms is ready. Find the Update now button near the top of the screen.")
            }
        }
    }
    LaunchedEffect(Unit) {
        snapshotFlow { vm.updateStatus }.collect { text -> if (!text.isNullOrBlank()) speak(text) }
    }
    // If something takes more than a moment, say so, so the screen never feels frozen.
    LaunchedEffect(Unit) {
        snapshotFlow { vm.busy }.collectLatest { busy ->
            if (busy) {
                delay(900)
                speak("Please wait, working.")
            }
        }
    }
    // While the app is open, look for new work every minute.
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    LaunchedEffect(vm.me?.userId) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) { vm.pollAlerts(); delay(60_000) }
        }
    }

    // Ask once, after sign-in, for permission to show notifications (Android 13 and later).
    val askNotify = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestPermission(),
    ) { granted -> if (!granted) vm.say("Notifications are off, so alerts will not appear when the app is closed. You can allow them in Android settings, under Apps, Eastward Farms, Notifications.") }
    LaunchedEffect(vm.me?.userId) {
        if (vm.me != null && !gh.easthoodfarms.app.Alerts.canNotify(ctx)) {
            val prefs = gh.easthoodfarms.app.Alerts.prefs(ctx)
            if (!prefs.getBoolean("asked", false)) {
                prefs.edit().putBoolean("asked", true).apply()
                askNotify.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    if (vm.locked) { gh.easthoodfarms.app.ui.LockScreen(vm); return }
    if (vm.starting) { gh.easthoodfarms.app.ui.StartingScreen(vm); return }
    when (val s = vm.screen) {
        Screen.Login -> LoginScreen(vm)
        Screen.CashierHome -> CashierHomeScreen(vm)
        Screen.Kyc -> KycScreen(vm)
        Screen.Pos -> PosScreen(vm)
        Screen.NewSale -> NewSaleScreen(vm)
        is Screen.SaleDetail -> SaleDetailScreen(vm, s.id)
        is Screen.Receipt -> ReceiptScreen(vm, s.id)
        Screen.StaffList -> StaffListScreen(vm)
        is Screen.StaffDetailScreen -> StaffDetailScreen(vm, s.id)
        Screen.Team -> TeamScreen(vm)
        is Screen.TeamMemberScreen -> TeamMemberScreen(vm, s.id)
        is Screen.AddPerson -> AddPersonScreen(vm, s.role)
        Screen.PaymentsSetup -> PaymentsSetupScreen(vm)
        Screen.Unmatched -> UnmatchedScreen(vm)
        Screen.ForgotPassword -> ForgotPasswordScreen(vm)
        Screen.ResetWithCode -> ResetWithCodeScreen(vm)
        Screen.ResetRequests -> ResetRequestsScreen(vm)
        Screen.EmailSetup -> EmailSetupScreen(vm)
        Screen.Stock -> androidx.compose.foundation.layout.Column {
            StockAlertsPanel(vm)
            androidx.compose.foundation.layout.Box(
                modifier = androidx.compose.ui.Modifier.weight(1f)
            ) { StockScreen(vm) }
        }
        Screen.RecordStock -> RecordStockScreen(vm)
        Screen.Flocks -> FlocksScreen(vm)
        Screen.FlockApprovals -> FlockApprovalsScreen(vm)
        Screen.RecordFlocks -> RecordFlocksScreen(vm)
        is Screen.FlockEnvironmentScreen -> FlockEnvironmentScreen(vm, s.id)
        is Screen.FlockFeedScreen -> FlockFeedScreen(vm, s.id)
        is Screen.FlockInsightsScreen -> FlockInsightsScreen(vm, s.id)
        is Screen.FlockHealthScreen -> FlockHealthScreen(vm, s.id)
        is Screen.FlockWeightScreen -> FlockWeightScreen(vm, s.id)
        is Screen.FlockProfitScreen -> FlockProfitScreen(vm, s.id)
        Screen.FlockPricesScreen -> FlockPricesScreen(vm)
        Screen.Products -> ProductsScreen(vm)
        Screen.Reports -> ReportsScreen(vm)
        Screen.CreditList -> CreditListScreen(vm)
        is Screen.CreditDetail -> CreditDetailScreen(vm, s.id)
        Screen.CreditSettingsScreen -> CreditSettingsScreen(vm)
        Screen.Expenses -> ExpensesScreen(vm)
        Screen.AddExpense -> AddExpenseScreen(vm)
    }
}
