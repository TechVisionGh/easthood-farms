package gh.easthoodfarms.app.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import gh.easthoodfarms.app.EasthoodFarmsApp
import gh.easthoodfarms.app.data.ApiException
import gh.easthoodfarms.app.data.Me
import gh.easthoodfarms.app.data.EmailStatus
import gh.easthoodfarms.app.data.DailyProduct
import gh.easthoodfarms.app.data.Expense
import gh.easthoodfarms.app.data.ExpenseOptions
import gh.easthoodfarms.app.data.PayclaimSettings
import gh.easthoodfarms.app.data.Product
import gh.easthoodfarms.app.data.StockRequest
import gh.easthoodfarms.app.data.ResetRequest
import gh.easthoodfarms.app.data.TeamMember
import gh.easthoodfarms.app.data.UnmatchedPayment
import gh.easthoodfarms.app.data.Sale
import gh.easthoodfarms.app.data.CreditSummary
import gh.easthoodfarms.app.data.CreditSettings
import gh.easthoodfarms.app.data.StaffDetail
import gh.easthoodfarms.app.data.StaffRow
import gh.easthoodfarms.app.location.TrackingService
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

// Eastward Farms is in Ghana. Use the farm day, not a phone's configured time zone.
internal fun farmToday() = java.time.LocalDate.now(java.time.ZoneId.of("Africa/Accra"))

sealed interface Screen {
    data object Login : Screen
    data object CashierHome : Screen
    data object Kyc : Screen
    data object Pos : Screen
    data object NewSale : Screen
    data class SaleDetail(val id: Long) : Screen
    data class Receipt(val id: Long) : Screen
    data object StaffList : Screen
    data class StaffDetailScreen(val id: Long) : Screen
    data object Team : Screen
    data class TeamMemberScreen(val id: Long) : Screen
    data class AddPerson(val role: String) : Screen
    data object PaymentsSetup : Screen
    data object Unmatched : Screen
    data object ForgotPassword : Screen
    data object ResetWithCode : Screen
    data object ResetRequests : Screen
    data object EmailSetup : Screen
    data object Stock : Screen
    data object RecordStock : Screen
    data object Products : Screen
    data object Reports : Screen
    data object CreditList : Screen
    data class CreditDetail(val id: Long) : Screen
    data object CreditSettingsScreen : Screen
    data object Expenses : Screen
    data object AddExpense : Screen
    data object Flocks : Screen
    data object FlockApprovals : Screen
    data object RecordFlocks : Screen
    data class FlockFeedScreen(val id: Long) : Screen
    data class FlockEnvironmentScreen(val id: Long) : Screen
    data class FlockInsightsScreen(val id: Long) : Screen
    data class FlockHealthScreen(val id: Long) : Screen
    data class FlockWeightScreen(val id: Long) : Screen
    data class FlockProfitScreen(val id: Long) : Screen
    data object FlockPricesScreen : Screen
}

data class HomeOverview(
    val date: String, val birds: Long?, val activeFlocks: Int?, val eggs: String?,
    val recorded: Int?, val dailyFlocks: Int?, val pending: Int?, val alerts: Int?,
    val onShift: Int?, val staffCount: Int?, val farmAlerts: gh.easthoodfarms.app.data.FarmAlerts?,
)

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val app get() = getApplication<EasthoodFarmsApp>()
    private val api get() = app.api

    val stack = mutableStateListOf<Screen>(Screen.Login)
    val screen: Screen get() = stack.last()

    var me by mutableStateOf<Me?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    /** Shown on screen and spoken by TalkBack. The counter makes a repeated identical message speak again. */
    private var messageText by mutableStateOf<String?>(null)
    var messageSeq by mutableStateOf(0)
        private set
    var message: String?
        get() = messageText
        private set(value) {
            messageText = value
            if (value != null) messageSeq++
        }
    var sales by mutableStateOf<List<Sale>>(emptyList())
        private set
    var sale by mutableStateOf<Sale?>(null)
        private set
    var staff by mutableStateOf<List<StaffRow>>(emptyList())
        private set
    var homeOverview by mutableStateOf<HomeOverview?>(null)
        private set
    var staffDetail by mutableStateOf<StaffDetail?>(null)
        private set
    var revealedId by mutableStateOf<String?>(null)
        private set
    var pendingTracking by mutableStateOf(0)
        private set
    var team by mutableStateOf<List<TeamMember>>(emptyList())
        private set
    var payclaim by mutableStateOf<PayclaimSettings?>(null)
        private set
    var unmatched by mutableStateOf<List<UnmatchedPayment>>(emptyList())
        private set
    var resetRequests by mutableStateOf<List<ResetRequest>>(emptyList())
        private set
    var products by mutableStateOf<List<Product>>(emptyList())
        private set
    var stockAlerts by mutableStateOf<List<gh.easthoodfarms.app.data.StockAlert>>(emptyList())
        private set
    var stockAlertsError by mutableStateOf<String?>(null)
        private set
    var stockRequests by mutableStateOf<List<StockRequest>>(emptyList())
        private set
    var creditSales by mutableStateOf<List<Sale>>(emptyList())
        private set
    var creditSummary by mutableStateOf<CreditSummary?>(null)
        private set
    var creditSettings by mutableStateOf<CreditSettings?>(null)
        private set
    var expenses by mutableStateOf<List<Expense>>(emptyList())
        private set
    var expenseOptions by mutableStateOf<ExpenseOptions?>(null)
        private set
    var daily by mutableStateOf<List<DailyProduct>>(emptyList())
        private set
    var flocks by mutableStateOf<List<gh.easthoodfarms.app.data.Flock>>(emptyList())
        private set
    var flockDay by mutableStateOf<List<gh.easthoodfarms.app.data.FlockDay>>(emptyList())
        private set
    var flockFeed by mutableStateOf<gh.easthoodfarms.app.data.FlockFeed?>(null)
        private set
    var flockEnvironment by mutableStateOf<gh.easthoodfarms.app.data.FlockEnvironment?>(null)
        private set
    var flockInsights by mutableStateOf<gh.easthoodfarms.app.data.FlockInsights?>(null)
        private set
    var flockHealth by mutableStateOf<gh.easthoodfarms.app.data.FlockHealth?>(null)
        private set
    var flockWeight by mutableStateOf<gh.easthoodfarms.app.data.FlockWeight?>(null)
        private set
    var flockProfit by mutableStateOf<gh.easthoodfarms.app.data.FlockProfit?>(null)
        private set
    var flockPrices by mutableStateOf<gh.easthoodfarms.app.data.FlockPrices?>(null)
        private set
    var flockRequests by mutableStateOf<List<gh.easthoodfarms.app.data.FlockRequest>>(emptyList())
        private set
    var emailStatus by mutableStateOf<EmailStatus?>(null)
        private set

    val isConfigured get() = api.isConfigured

    // ---------------------------------------------------------------- app lock and alerts

    var lockEnabled by mutableStateOf(app.getSharedPreferences("ef_ui", android.content.Context.MODE_PRIVATE).getBoolean("app_lock", true))
        private set
    var locked by mutableStateOf(false)
        private set
    var hasPin by mutableStateOf(AppPin.has(app))
        private set
    /** True while a saved sign-in is being checked at start-up, so the sign-in screen is not shown by mistake. */
    var starting by mutableStateOf(false)
        private set
    private var leftAt = 0L
    private var lastPending = 0

    /** Something to unlock with: the phone's fingerprint/screen lock, or an in-app PIN. */
    private fun canLock() = try { AppLock.available(app) || hasPin } catch (_: Throwable) { hasPin }

    fun turnLock(on: Boolean) {
        lockEnabled = on
        app.getSharedPreferences("ef_ui", android.content.Context.MODE_PRIVATE).edit().putBoolean("app_lock", on).apply()
        if (!on) locked = false
        message = if (on) "App lock is on." else "App lock is off."
    }

    fun setPin(pin: String) {
        val digits = pin.trim()
        if (!Regex("^\\d{4,8}$").matches(digits)) { message = "The PIN must be 4 to 8 digits."; return }
        AppPin.set(app, digits)
        hasPin = true
        turnLock(true)
        message = "App PIN set. The app will ask for it when it locks."
    }

    fun clearPin() {
        AppPin.clear(app)
        hasPin = false
        message = "App PIN removed."
    }

    fun unlock() { locked = false }
    fun noteLeft() { leftAt = android.os.SystemClock.elapsedRealtime() }

    /** Locks again when the app was away for a short while (long enough to be put in a pocket). */
    fun lockIfAway() {
        if (!lockEnabled || app.tokens.token == null || leftAt == 0L) return
        if (android.os.SystemClock.elapsedRealtime() - leftAt > 45_000 && canLock()) locked = true
    }

    /** Checked every minute while the app is open. Raises a message (and a buzz) when new work is waiting. */
    suspend fun pollAlerts() {
        val m = me ?: return
        if (locked || busy) return
        try {
            when (m.role) {
                "CEO", "DEVELOPER" -> {
                    val n = api.stockRequests().count { it.status == "PENDING" } + api.flockRequests().count { it.status == "PENDING" }
                    if (n > lastPending) message = if (n == 1) "1 record is waiting for your approval." else "$n records are waiting for your approval."
                    lastPending = n
                }
                "MANAGER" -> {
                    val n = api.staff().count { it.kycStatus == "PENDING" }
                    if (n > lastPending) message = if (n == 1) "1 cashier KYC is waiting for your review." else "$n cashier KYC submissions are waiting for your review."
                    lastPending = n
                }
            }
        } catch (_: Exception) {
        }
    }

    // ---------------------------------------------------------------- in-app updates

    var update by mutableStateOf<gh.easthoodfarms.app.data.UpdateInfo?>(null)
        private set
    var updateStatus by mutableStateOf<String?>(null)
        private set
    var updating by mutableStateOf(false)
        private set

    private var waitingForUpdatePermission = false
    fun resumeUpdate(ctx: android.content.Context) {
        if (waitingForUpdatePermission) {
            waitingForUpdatePermission = false
            if (gh.easthoodfarms.app.data.Updater.canInstall(ctx)) startUpdate(ctx)
            else updateStatus = "Update permission was not granted. You can try again."
        } else checkForUpdate()
    }

    /** Looks for a newer published build. Quiet when offline or when nothing newer exists. */
    fun checkForUpdate() {
        if (updating) return
        viewModelScope.launch {
            val found = gh.easthoodfarms.app.data.Updater.latest()
            update = found?.takeIf { it.code > gh.easthoodfarms.app.data.Updater.installedCode(app) }
        }
    }

    fun startUpdate(ctx: android.content.Context) {
        val info = update ?: return
        if (updating) return
        if (!gh.easthoodfarms.app.data.Updater.canInstall(ctx)) {
            waitingForUpdatePermission = true
            updateStatus = "Allow Eastward Farms to install updates once, then return. Your update will continue automatically."
            gh.easthoodfarms.app.data.Updater.openInstallPermission(ctx)
            return
        }
        viewModelScope.launch {
            gh.easthoodfarms.app.data.Updater.installStatus.value = null
            updating = true
            var submitted = false
            updateStatus = "Downloading the update. Please wait."
            try {
                val file = gh.easthoodfarms.app.data.Updater.download(ctx, info) { pct ->
                    updateStatus = "Downloading the update: $pct percent."
                }
                updateStatus = "Download verified. Installing the update."
                gh.easthoodfarms.app.data.Updater.install(ctx, file, info.code)
                submitted = true
            } catch (e: gh.easthoodfarms.app.data.ApiException) {
                updateStatus = e.message
            } catch (e: Exception) {
                updateStatus = "The update could not be installed. Try again."
            } finally {
                if (!submitted) updating = false
            }
        }
    }

    init {
        viewModelScope.launch {
            gh.easthoodfarms.app.data.Updater.installStatus.collect { status ->
                if (status != null) {
                    updateStatus = status
                    if (status.startsWith("Android did not") || status == "Update installed.") updating = false
                }
            }
        }
        app.onSessionEnded = {
            me = null
            staff = emptyList()
            homeOverview = null
            flockInsights = null
            resetTo(Screen.Login)
            message = "Your session ended. Please sign in again. ${app.tokens.takeReason().orEmpty()}".trim()
        }
        if (app.tokens.token != null) {
            starting = true
            viewModelScope.launch {
                var tries = 0
                while (true) {
                    try {
                        enter(api.me())
                        break
                    } catch (e: ApiException) {
                        // A 401 already sent the person to sign-in. Anything else (no signal yet) is retried, and the saved sign-in is kept.
                        if (e.status == 401) break
                        if (tries >= 3) { message = e.message; break }
                    } catch (e: Exception) {
                        if (tries >= 3) break
                    }
                    tries++
                    kotlinx.coroutines.delay(1500)
                }
                starting = false
            }
        }
        // Tell the person (aloud) if the app closed unexpectedly last time, so the cause can be found.
        val ui = app.getSharedPreferences("ef_ui", android.content.Context.MODE_PRIVATE)
        val crash = ui.getString("last_crash", null)
        if (crash != null) {
            ui.edit().remove("last_crash").apply()
            if (System.currentTimeMillis() - ui.getLong("last_crash_at", 0L) < 6 * 3600_000L) {
                message = "The app closed unexpectedly last time. Technical note: ${crash.lineSequence().firstOrNull().orEmpty().take(160)}"
            }
        }
        locked = try { lockEnabled && app.tokens.token != null && canLock() } catch (_: Throwable) { false }
        checkForUpdate()
    }

    // ---------------------------------------------------------------- navigation

    fun go(s: Screen) { stack.add(s) }
    fun back() { if (stack.size > 1) stack.removeAt(stack.lastIndex) }
    /** Shows the till with the home screen underneath, so Back from the till returns to My work. */
    fun showPos() {
        stack.clear(); stack.add(Screen.CashierHome); stack.add(Screen.Pos)
        loadSales()
    }

    private fun resetTo(s: Screen) { stack.clear(); stack.add(s) }
    fun clearMessage() { message = null }
    fun say(text: String) { message = text }

    // ---------------------------------------------------------------- helpers

    private fun guarded(block: suspend () -> Unit) {
        viewModelScope.launch {
            busy = true
            try {
                block()
            } catch (e: ApiException) {
                message = e.message
            } catch (e: Exception) {
                message = "Something went wrong. Please try again."
            } finally {
                busy = false
            }
        }
    }

    private fun enter(m: Me) {
        me = m
        try { gh.easthoodfarms.app.Alerts.schedule(app) } catch (_: Throwable) {}
        syncTracking(m)
        if (screen == Screen.Login) {
            resetTo(if (m.isCashier) Screen.CashierHome else Screen.StaffList)
        }
    }

    private fun update(m: Me) {
        me = m
        syncTracking(m)
    }

    private fun syncTracking(m: Me) {
        TrackingService.stop(app)
        app.points.clear()
    }

    fun refreshMe() = guarded { update(api.me()) }

    // ---------------------------------------------------------------- auth

    fun login(username: String, password: String, role: String) = guarded {
        val device = "${Build.MANUFACTURER} ${Build.MODEL}"
        val result = api.login(username.trim(), password, role, device)
        app.tokens.token = result.getString("token")
        app.getSharedPreferences("ef_ui", android.content.Context.MODE_PRIVATE).edit()
            .putString("last_username", username.trim()).putString("last_role", role).apply()
        resetTo(Screen.Login)
        enter(api.me())
    }

    fun logout() {
        viewModelScope.launch {
            busy = true
            try { if (me?.clockedIn != true) api.logout() } catch (_: Exception) {}
            if (me?.clockedIn == true) {
                message = "Clock out before signing out."
                busy = false
                return@launch
            }
            app.tokens.clear()
            app.points.clear()
            TrackingService.stop(app)
            gh.easthoodfarms.app.Alerts.cancel(app)
            lastPending = 0
            me = null
            staff = emptyList()
            homeOverview = null
            flockInsights = null
            resetTo(Screen.Login)
            busy = false
        }
    }

    // ---------------------------------------------------------------- cashier: setup and shift

    fun submitKyc(fields: Map<String, String>, idPhoto: Uri, selfie: Uri) = guarded {
        val ctx = app
        val idFile = prepareJpeg(ctx, idPhoto, "id") ?: throw ApiException(0, "Could not read the ID photo.")
        try {
            val selfieFile = prepareJpeg(ctx, selfie, "selfie") ?: throw ApiException(0, "Could not read the selfie. Choose another photo.")
            try {
                update(api.submitKyc(fields, idFile, selfieFile))
            } finally {
                selfieFile.delete()
            }
        } finally {
            idFile.delete()
        }
        back()
        message = "KYC submitted. Your manager will review it."
    }

    fun clockIn() = guarded {
        update(api.clockIn())
        message = "You are clocked in."
        if (me?.isCashier == true) {
            loadSales()
            go(Screen.Pos)
        }
    }

    fun clockOut() = guarded {
        update(api.clockOut())
        app.points.clear()
        sales = emptyList()
        resetTo(if (me?.isCashier == true) Screen.CashierHome else Screen.StaffList)
        message = "You are clocked out."
    }

    // ---------------------------------------------------------------- cashier: sales

    fun loadSales() = guarded { sales = api.sales() }

    fun createSale(items: List<Pair<Long, String>>, customer: String, phone: String, credit: Boolean = false) = guarded {
        val created = api.createSale(items, customer, phone, credit)
        sale = created
        stack.removeAll { it is Screen.NewSale }
        if (credit) {
            go(Screen.CreditDetail(created.id))
            message = "Credit sale recorded. The customer owes GHS ${created.outstanding}."
        } else go(Screen.SaleDetail(created.id))
    }

    fun loadSale(id: Long, quiet: Boolean = false) {
        if (quiet) {
            viewModelScope.launch { try { sale = api.sale(id) } catch (_: Exception) {} }
        } else guarded { sale = api.sale(id) }
    }

    private fun act(block: suspend () -> Sale, success: String? = null) = guarded {
        val updated = block()
        sale = updated
        if (success != null && updated.isPaid) message = success
    }

    fun payCash(id: Long, tendered: String) = act({ api.payCash(id, tendered) }, "Cash recorded. Sale paid.")
    fun startMomoCode(id: Long) = act({ api.momoCode(id) })
    fun claimMomo(id: Long, txn: String) = act({ api.momoClaim(id, txn) }, "Mobile Money verified. Sale paid.")
    fun cancelMomo(id: Long) = act({ api.momoCancel(id) })
    fun recheckMomo(id: Long) = act({ api.momoRecheck(id) }, "Payment confirmed. Sale paid.")
    fun cancelSale(id: Long) = guarded {
        api.cancelSale(id)
        sales = api.sales()
        sale = null
        resetTo(Screen.Pos)
        message = "Sale cancelled."
    }

    /** While a code is waiting, ask our own server every few seconds. The server is told by the webhook. */
    suspend fun pollWhilePending(id: Long) {
        while (true) {
            delay(3000)
            try {
                val s = api.sale(id)
                sale = s
                if (s.pendingPayment == null) {
                    if (s.isPaid) message = "Mobile Money payment received. Sale paid."
                    return
                }
            } catch (_: Exception) { /* try again */ }
        }
    }

    // ---------------------------------------------------------------- manager

    private suspend fun <T> optionalHomeFeed(block: suspend () -> T): T? =
        try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }

    suspend fun dailySales(date: String): gh.easthoodfarms.app.data.DailySalesSummary? {
        val token = app.tokens.token
        if (me?.isCeoLike != true) return null
        val result = optionalHomeFeed { api.dailySales(date) }
        return result?.takeIf { app.tokens.token == token && me?.isCeoLike == true }
    }

    fun loadHome() = guarded {
        val session = me ?: return@guarded
        val token = app.tokens.token
        val date = farmToday().toString()
        homeOverview = null
        staff = emptyList()
        val feed = optionalHomeFeed { api.home(date) }
        if (app.tokens.token != token || me?.userId != session.userId || me?.role != session.role) return@guarded
        val active = feed?.flocks?.filter { it.active }
        val rows = feed?.daily
        val approved = rows?.filter { it.recorded }
        val eggs = when {
            approved.isNullOrEmpty() -> if (rows?.isEmpty() == true) "0" else null
            else -> approved.fold(java.math.BigDecimal.ZERO) { total, row ->
                total + (row.eggs.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO)
            }.stripTrailingZeros().toPlainString()
        }
        val pending = feed?.requests?.count { it.status == "PENDING" }
        val people = feed?.staff
        staff = people.orEmpty()
        homeOverview = HomeOverview(date, active?.sumOf { it.birds.toLong() }, active?.size, eggs,
            approved?.size, rows?.size, pending, feed?.stockAlertCount, people?.count { it.onShift }, people?.size, feed?.farmAlerts)
    }

    fun loadStaffDetail(id: Long) = guarded {
        revealedId = null
        staffDetail = api.staffDetail(id)
    }

    fun decideKyc(id: Long, approve: Boolean, note: String) = guarded {
        api.kycDecision(id, approve, note)
        staffDetail = api.staffDetail(id)
        message = if (approve) "KYC approved." else "KYC rejected."
    }

    fun revealId(id: Long) = guarded { revealedId = api.revealId(id) }

    suspend fun loadKycImage(id: Long, which: String): ByteArray? = try {
        api.kycImage(id, which)
    } catch (e: ApiException) {
        message = e.message
        null
    }

    // ---------------------------------------------------------------- team accounts

    fun loadTeam() = guarded { team = api.team() }

    fun createStaff(
        username: String, password: String, role: String, fullName: String,
        phone: String, branch: String, reportsTo: Long?,
    ) = guarded {
        api.createStaff(username.trim(), password, role, fullName.trim(), phone.trim(), branch.trim(), reportsTo)
        team = api.team()
        back()
        message = "${when (role) { "CEO" -> "General Manager"; "MANAGER" -> "Production Manager"; else -> "Cashier" }} account created. They can sign in now."
    }

    fun resetPassword(id: Long, password: String) = guarded {
        api.resetPassword(id, password)
        message = "Password changed. They are signed out and must use the new password."
    }

    fun setActive(id: Long, active: Boolean) = guarded {
        api.setActive(id, active)
        team = api.team()
        message = if (active) "Account is active again." else "Account suspended and signed out."
    }

    // ---------------------------------------------------------------- Pay and Claim setup (CEO)

    fun loadPayclaim() = guarded { payclaim = api.payclaimSettings() }

    fun savePayclaim(apiKey: String, webhookSecret: String, number: String) = guarded {
        payclaim = api.savePayclaim(apiKey.trim(), webhookSecret.trim(), number.trim())
        message = "Saved. Now press Test connection."
    }

    fun testPayclaim() = guarded {
        val (ok, text) = api.testPayclaim()
        message = if (ok) text else "Not working yet. $text"
    }

    // ---------------------------------------------------------------- unmatched payments

    fun loadUnmatched() = guarded { unmatched = api.unmatched() }

    fun resolveUnmatched(id: Long, note: String) = guarded {
        api.resolveUnmatched(id, note)
        unmatched = api.unmatched()
        message = "Marked as settled."
    }

    // ---------------------------------------------------------------- forgotten passwords

    fun forgotPassword(username: String, role: String) = guarded {
        message = api.forgotPassword(username.trim(), role)
    }

    fun resetWithCode(username: String, code: String, password: String) = guarded {
        val text = api.resetWithCode(username.trim(), code.trim(), password)
        resetTo(Screen.Login)
        message = text
    }

    fun loadResetRequests() = guarded { resetRequests = api.resetRequests() }

    fun approveReset(id: Long) = guarded {
        message = api.approveReset(id)
        resetRequests = api.resetRequests()
    }

    fun setPasswordForRequest(id: Long, password: String) = guarded {
        message = api.setPasswordForRequest(id, password)
        resetRequests = api.resetRequests()
    }

    fun denyReset(id: Long) = guarded {
        api.denyReset(id)
        resetRequests = api.resetRequests()
        message = "Request declined."
    }

    // ---------------------------------------------------------------- email setup (CEO)

    fun loadEmail() = guarded { emailStatus = api.emailSettings() }

    fun saveEmail(
        apiKey: String, sender: String, ceoEmail: String, gmailUser: String = "", gmailAppPassword: String = "",
    ) = guarded {
        emailStatus = api.saveEmail(apiKey.trim(), sender.trim(), ceoEmail.trim(), gmailUser.trim(), gmailAppPassword.trim())
        message = "Saved. Now press Send a test email."
    }

    fun testEmail() = guarded {
        val (ok, text) = api.testEmail()
        message = if (ok) text else "Not working yet. $text"
    }

    // ---------------------------------------------------------------- products and stock

    fun loadProducts() = guarded { products = api.products() }

    fun loadStock() = guarded {
        products = api.products()
        stockRequests = api.stockRequests()
        refreshStockAlerts()
    }

    private suspend fun refreshStockAlerts() {
        try {
            stockAlerts = api.stockAlerts()
            stockAlertsError = null
        } catch (e: Exception) {
            stockAlertsError = e.message ?: "Could not load stock alerts."
        }
    }

    fun loadStockAlerts() = guarded { refreshStockAlerts() }

    fun submitStock(productId: Long, kind: String, quantity: String, note: String) = guarded {
        val text = api.submitStock(productId, kind, quantity.trim(), note.trim())
        products = api.products()
        stockRequests = api.stockRequests()
        back()
        message = text
    }

    fun approveStock(id: Long, counted: String?) = guarded {
        api.approveStock(id, counted?.trim())
        products = api.products()
        stockRequests = api.stockRequests()
        message = "Approved. The stock can now be sold."
    }

    fun withdrawStock(id: Long, note: String) = guarded {
        api.withdrawStock(id, note.trim())
        stockRequests = api.stockRequests()
        message = "Pending record withdrawn. Submit a corrected record."
    }
    fun rejectStock(id: Long, note: String) = guarded {
        api.rejectStock(id, note.trim())
        stockRequests = api.stockRequests()
        message = "Rejected. The manager can see your reason."
    }

    fun createProduct(name: String, unit: String, price: String, low: String) = guarded {
        api.createProduct(name.trim(), unit.trim(), price.trim(), low.trim())
        products = api.products()
        message = "Product added."
    }

    fun updateProduct(id: Long, price: String?, low: String?, active: Boolean?) = guarded {
        api.updateProduct(id, price?.trim(), low?.trim(), active)
        products = api.products()
        message = "Saved."
    }

    /** Save a real CSV in Downloads on modern Android; the share sheet is optional. */
    fun downloadReport(ctx: android.content.Context, which: String, from: String, to: String) = guarded {
        val (suggestedName, bytes) = api.downloadReport(which, from.trim(), to.trim())
        val name = java.io.File(suggestedName).name
        val modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
        val uri = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
            if (modern) {
                val resolver = ctx.contentResolver
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name)
                    put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "text/csv")
                    put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Eastward Farms")
                    put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val target = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: error("Could not create the report in Downloads.")
                try {
                    val stream = resolver.openOutputStream(target) ?: error("Could not open the report file.")
                    stream.use { it.write(bytes) }
                    val visible = android.content.ContentValues().apply {
                        put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0)
                    }
                    check(resolver.update(target, visible, null, null) == 1) { "Could not finish saving the report." }
                    target
                } catch (e: Exception) {
                    resolver.delete(target, null, null)
                    throw e
                }
            } else {
                val dir = java.io.File(ctx.cacheDir, "reports/" + java.util.UUID.randomUUID()).apply { mkdirs() }
                val file = java.io.File(dir, name).apply { writeBytes(bytes) }
                androidx.core.content.FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
            }
        }
        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
            type = "text/csv"
            putExtra(android.content.Intent.EXTRA_STREAM, uri)
            putExtra(android.content.Intent.EXTRA_SUBJECT, name)
            addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        message = if (modern) "Report saved in Downloads / Eastward Farms. You can also share it." else "Report ready: $name. Choose where to save or send it."
        try {
            ctx.startActivity(android.content.Intent.createChooser(send, if (modern) "Share saved report (optional)" else "Save or send report").addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: android.content.ActivityNotFoundException) {
            if (!modern) throw e
        }
    }

    // ---------------------------------------------------------------- credit

    fun loadCredit(search: String = "") = guarded {
        creditSales = api.creditList(search)
        if (!me!!.isCashier) creditSummary = api.creditSummary()
    }

    fun loadCreditSale(id: Long) = guarded { sale = api.creditSale(id) }

    fun loadCreditSettings() = guarded { creditSettings = api.creditSettings() }

    fun saveCreditSettings(limit: String, overdueDays: String) = guarded {
        creditSettings = api.saveCreditSettings(limit.trim(), overdueDays.trim())
        message = "Saved. New credit sales now follow these limits."
    }

    fun creditCash(id: Long, amount: String) = guarded {
        val s = api.creditPayCash(id, amount.trim())
        sale = s
        message = if (s.isPaid) "Payment recorded. The balance is cleared." else "Payment recorded. GHS ${s.outstanding} still owed."
    }

    fun creditMomo(id: Long, txn: String, amount: String) = guarded {
        val s = api.creditMomo(id, txn.trim(), amount.trim())
        sale = s
        message = if (s.isPaid) "Mobile Money verified. The balance is cleared." else "Mobile Money verified. GHS ${s.outstanding} still owed."
    }

    // ---------------------------------------------------------------- expenses

    fun loadExpenses(from: String, to: String) = guarded {
        if (expenseOptions == null) expenseOptions = api.expenseOptions()
        expenses = api.expenses(from.trim(), to.trim())
    }

    fun loadExpenseOptions() = guarded { if (expenseOptions == null) expenseOptions = api.expenseOptions() }

    fun recordExpense(
        date: String, category: String, item: String, amount: String, quantity: String, payee: String, description: String,
    ) = guarded {
        val b = org.json.JSONObject().put("date", date.trim()).put("category", category).put("item", item.trim())
            .put("amount", amount.trim()).put("payee", payee.trim()).put("description", description.trim())
        if (quantity.isNotBlank()) b.put("quantity", quantity.trim())
        val text = api.recordExpense(b)
        back()
        message = text
    }

    fun voidExpense(id: Long, reason: String, from: String, to: String) = guarded {
        api.voidExpense(id, reason.trim())
        expenses = api.expenses(from.trim(), to.trim())
        message = "Entry voided. It stays in the records, marked as voided."
    }

    // ---------------------------------------------------------------- daily record

    fun loadDaily(date: String) = guarded { daily = api.daily(date.trim()) }

    fun submitProduction(date: String, note: String, lines: List<Triple<Long, String, String>>) = guarded {
        val text = api.submitProduction(date.trim(), note.trim(), lines)
        products = api.products()
        stockRequests = api.stockRequests()
        daily = api.daily(date.trim())
        back()
        message = text
    }

    // ---------------------------------------------------------------- flocks (birds)

    fun loadFlocks() = guarded {
        flocks = api.flocks()
        flockRequests = api.flockRequests()
    }

    fun loadFlockApprovals() = guarded {
        flocks = api.flocks()
        flockRequests = api.flockRequests()
        products = api.products()
    }

    private var flockDayLoad = 0L
    var flockDayDate by mutableStateOf<String?>(null)
        private set

    fun loadFlockDay(date: String) {
        val sequence = ++flockDayLoad
        val sessionId = me?.userId
        flockDay = emptyList()
        flockDayDate = null
        guarded {
            val rows = api.flockDay(date.trim())
            if (sequence == flockDayLoad && sessionId == me?.userId) {
                flockDay = rows
                flockDayDate = date.trim()
            }
        }
    }

    fun createFlock(name: String, breed: String, birds: String, placed: String) = guarded {
        api.createFlock(name.trim(), breed.trim(), birds.trim(), placed.trim())
        flocks = api.flocks()
        message = "Flock added."
    }

    fun setFlockActive(id: Long, active: Boolean) = guarded {
        api.setFlockActive(id, active)
        flocks = api.flocks()
        message = if (active) "Flock is active again." else "Flock closed. Its history stays in the records."
    }

    fun removeFlock(id: Long, reason: String) = guarded {
        api.removeFlock(id, reason.trim())
        flockDay = emptyList()
        flockDayDate = null
        flocks = api.flocks()
        flockRequests = api.flockRequests()
        message = "Flock removed from farm records."
    }

    fun submitFlockRecord(date: String, note: String, lines: List<org.json.JSONObject>) = guarded {
        val text = api.submitFlockRecord(date.trim(), note.trim(), lines)
        // The server has saved the record. A refresh failure must not look like a failed save.
        flockDay = emptyList()
        flockDayDate = null
        back()
        message = text
        try {
            flocks = api.flocks()
            flockRequests = api.flockRequests()
        } catch (e: kotlinx.coroutines.CancellationException) { throw e }
        catch (_: Exception) { message = "$text Saved successfully; refresh the flock list when connected." }
    }

    fun approveFlock(id: Long, changes: org.json.JSONObject) = guarded {
        val text = api.approveFlockRequest(id, changes)
        val approvedMessage = "The bird count is updated. " + text.ifBlank { "Approved." }
        flockDayDate = null
        flockDay = emptyList()
        message = approvedMessage
        try {
            flocks = api.flocks()
            flockRequests = api.flockRequests()
            products = api.products()
            stockRequests = api.stockRequests()
            refreshStockAlerts()
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { message = approvedMessage + " Refresh to see the latest balances." }
    }

    fun withdrawFlock(id: Long, note: String) = guarded {
        api.withdrawFlock(id, note.trim())
        flockRequests = api.flockRequests()
        message = "Pending record withdrawn. Submit a corrected record."
    }
    fun rejectFlock(id: Long, note: String) = guarded {
        api.rejectFlockRequest(id, note.trim())
        flockRequests = api.flockRequests()
        message = "Rejected. The manager can see your reason."
    }

    fun loadFlockFeed(id: Long) = guarded { flockFeed = api.flockFeed(id) }

    fun recordFeed(id: Long, kg: String, cost: String, date: String, note: String) = guarded {
        api.recordFeed(id, kg.trim(), cost.trim(), date.trim(), note.trim())
        flockFeed = api.flockFeed(id)
        message = "Feed recorded."
    }

    fun loadFlockEnvironment(id: Long) = guarded { flockEnvironment = api.flockEnvironment(id) }
    fun recordEnvironment(id: Long, body: JSONObject, onSaved: () -> Unit) = guarded {
        api.recordEnvironment(id, body)
        onSaved()
        message = "Water and conditions recorded."
        flockEnvironment = api.flockEnvironment(id)
    }
    fun loadFlockInsights(id: Long) = guarded {
        val token = app.tokens.token
        flockInsights = null
        val data = api.flockInsights(id)
        if (token != null && app.tokens.token == token) flockInsights = data
    }
    private fun changeInsight(id: Long, done: String, onSaved: () -> Unit = {}, action: suspend () -> Unit) = guarded {
        val token = app.tokens.token
        action()
        if (token != null && token == app.tokens.token) {
            onSaved()
            message = done
            val data = api.flockInsights(id)
            if (token == app.tokens.token) flockInsights = data
        }
    }
    fun recordOperation(id: Long, body: JSONObject, onSaved: () -> Unit) =
        changeInsight(id, "Farm activity recorded.", onSaved) { api.recordOperation(id, body) }
    fun resolveOperation(id: Long, entry: Long, note: String, onSaved: () -> Unit) =
        changeInsight(id, "Follow-up resolved.", onSaved) { api.resolveOperation(id, entry, note) }
    fun saveTargets(id: Long, lay: String, feed: String) =
        changeInsight(id, "Performance targets saved.") { api.saveTargets(id, lay, feed) }
    fun loadFlockHealth(id: Long) = guarded { flockHealth = api.flockHealth(id) }
    fun recordHealth(id: Long, kind: String, name: String, cost: String, date: String, nextDue: String, note: String) = guarded {
        api.recordHealth(id, kind, name.trim(), cost.trim(), date.trim(), nextDue.trim(), note.trim())
        flockHealth = api.flockHealth(id)
        message = "Health record saved."
    }

    fun loadFlockWeight(id: Long) = guarded { flockWeight = api.flockWeight(id) }
    fun recordWeight(id: Long, grams: String, sample: String, date: String, note: String) = guarded {
        api.recordWeight(id, grams.trim(), sample.trim(), date.trim(), note.trim())
        flockWeight = api.flockWeight(id)
        message = "Weight recorded."
    }

    fun loadFlockProfit(id: Long) = guarded { flockProfit = api.flockProfit(id) }

    fun loadFlockPrices() = guarded { flockPrices = api.flockPrices() }
    fun saveFlockPrices(egg: String, bird: String) = guarded {
        flockPrices = api.saveFlockPrices(egg.trim(), bird.trim())
        message = "Saved. Per-flock profit now uses these prices."
    }

    fun changeRole(id: Long, role: String, reportsTo: Long?) = guarded {
        api.changeRole(id, role, reportsTo)
        team = api.team()
        message = "Role changed."
    }
}
