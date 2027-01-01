package gh.easthoodfarms.app.data

import org.json.JSONArray
import org.json.JSONObject

private fun JSONObject.str(key: String): String? = if (isNull(key) || !has(key)) null else optString(key)
private fun JSONObject.list(key: String): List<JSONObject> {
    val arr: JSONArray = optJSONArray(key) ?: return emptyList()
    return (0 until arr.length()).map { arr.getJSONObject(it) }
}

data class Policy(
    val pingIntervalSeconds: Int,
    val maxBatch: Int,
    val receivingNumber: String,
    val requireKyc: Boolean,
    val requireLocation: Boolean,
    val workplaceConfigured: Boolean = false,
    val workplace: Workplace? = null,
)

data class Workplace(val name: String, val latitude: String, val longitude: String, val radius: Int)

data class Me(
    val userId: Long,
    val username: String,
    val name: String,
    val role: String,
    val kycStatus: String,
    val kycNote: String,
    val consent: Boolean,
    val clockedIn: Boolean,
    val clockInAt: String?,
    val policy: Policy,
) {
    val isCashier get() = role == "CASHIER"
    // The owner (DEVELOPER) signs in through the CEO option and has every CEO power in the app.
    val isCeoLike get() = role == "CEO" || role == "DEVELOPER"
}

fun JSONObject.toMe(): Me {
    val user = getJSONObject("user")
    val kyc = getJSONObject("kyc")
    val policy = getJSONObject("policy")
    return Me(
        userId = user.getLong("id"),
        username = user.getString("username"),
        name = user.getString("name"),
        role = user.getString("role"),
        kycStatus = kyc.getString("status"),
        kycNote = kyc.optString("note", ""),
        consent = getBoolean("location_consent"),
        clockedIn = getBoolean("clocked_in"),
        clockInAt = str("clock_in_at"),
        policy = Policy(
            pingIntervalSeconds = policy.optInt("ping_interval_seconds", 120),
            maxBatch = policy.optInt("max_batch", 100),
            receivingNumber = policy.optString("receiving_number", ""),
            requireKyc = policy.optBoolean("require_kyc", false),
            requireLocation = policy.optBoolean("require_location", false),
            workplaceConfigured = policy.optBoolean("workplace_configured"),
            workplace = policy.optJSONObject("workplace")?.let { Workplace(it.getString("name"), it.getString("latitude"), it.getString("longitude"), it.getInt("radius_m")) },
        ),
    )
}

data class SaleItem(val description: String, val quantity: String, val unitPrice: String, val lineTotal: String)

data class Payment(
    val id: Long,
    val reference: String,
    val method: String,
    val status: String,
    val amount: String,
    val amountTendered: String?,
    val changeGiven: String,
    val code: String?,
    val expiresAt: String?,
    val failureReason: String,
) {
    val methodLabel: String
        get() = when (method) {
            "CASH" -> "Cash"
            "MOMO_REFERENCE" -> "Mobile Money (code)"
            "MOMO_CLAIM" -> "Mobile Money (manual)"
            else -> method
        }
}

data class Sale(
    val id: Long,
    val reference: String,
    val status: String,
    val total: String,
    val paid: String,
    val outstanding: String,
    val customerName: String,
    val customerPhone: String,
    val isCredit: Boolean,
    val createdAt: String,
    val completedAt: String?,
    val items: List<SaleItem>,
    val payments: List<Payment>,
    val overdue: Boolean = false,
    val ageDays: Int = 0,
) {
    val pendingPayment: Payment? get() = payments.firstOrNull { it.status == "PENDING" }
    val isOpen get() = status == "OPEN"
    val onCredit get() = status == "CREDIT"
    val isPaid get() = status == "PAID"
}

data class CreditCustomer(val name: String, val phone: String, val outstanding: String, val sales: Int, val oldestDays: Int, val overdue: Boolean)
data class CreditSummary(val totalOutstanding: String, val overdueDays: Int, val overdueCount: Int, val customers: List<CreditCustomer>)
data class CreditSettings(val limit: Int, val overdueDays: Int)

fun JSONObject.toSale(): Sale = Sale(
    id = getLong("id"),
    reference = getString("reference"),
    status = getString("status"),
    total = getString("total"),
    paid = getString("paid"),
    outstanding = getString("outstanding"),
    customerName = optString("customer_name", ""),
    customerPhone = optString("customer_phone", ""),
    isCredit = optBoolean("is_credit", false),
    createdAt = optString("created_at", ""),
    completedAt = str("completed_at"),
    items = list("items").map {
        SaleItem(it.getString("description"), it.getString("quantity"), it.getString("unit_price"), it.getString("line_total"))
    },
    payments = list("payments").map {
        Payment(
            id = it.getLong("id"), reference = it.getString("reference"), method = it.getString("method"),
            status = it.getString("status"), amount = it.getString("amount"),
            amountTendered = it.str("amount_tendered"), changeGiven = it.optString("change_given", "0.00"),
            code = it.str("code"), expiresAt = it.str("expires_at"), failureReason = it.optString("failure_reason", ""),
        )
    },
    overdue = optBoolean("overdue", false),
    ageDays = optInt("age_days", 0),
)

fun JSONObject.toCreditSummary(): CreditSummary = CreditSummary(
    totalOutstanding = optString("total_outstanding", "0.00"),
    overdueDays = optInt("overdue_days", 30),
    overdueCount = optInt("overdue_count", 0),
    customers = list("customers").map {
        CreditCustomer(
            name = it.optString("name", ""), phone = it.optString("phone", ""),
            outstanding = it.optString("outstanding", "0.00"), sales = it.optInt("sales", 0),
            oldestDays = it.optInt("oldest_days", 0), overdue = it.optBoolean("overdue", false),
        )
    },
)

fun JSONObject.toCreditSettings(): CreditSettings = CreditSettings(limit = optInt("credit_limit", 0), overdueDays = optInt("credit_overdue_days", 30))

data class Position(val latitude: String, val longitude: String, val accuracyM: Double?, val at: String)

data class StaffRow(
    val id: Long,
    val username: String,
    val name: String,
    val role: String,
    val kycStatus: String,
    val consent: Boolean,
    val state: String,
    val onShift: Boolean,
    val clockInAt: String?,
    val lastEventAt: String?,
    val lastPosition: Position?,
)

fun JSONObject.toStaffRow(): StaffRow = StaffRow(
    id = getLong("id"), username = getString("username"), name = getString("name"),
    role = optString("role", "CASHIER"),
    kycStatus = getString("kyc_status"), consent = getBoolean("location_consent"),
    state = getString("state"), onShift = getBoolean("on_shift"), clockInAt = str("clock_in_at"),
    lastEventAt = str("last_event_at"),
    lastPosition = optJSONObject("last_position")?.let {
        Position(it.getString("latitude"), it.getString("longitude"),
            if (it.isNull("accuracy_m")) null else it.getDouble("accuracy_m"), it.getString("at"))
    },
)

data class Shift(val clockInAt: String, val clockOutAt: String?, val minutes: Int, val latitude: String? = null, val longitude: String? = null, val accuracy: Double? = null)
data class LocationEvent(val kind: String, val at: String, val latitude: String?, val longitude: String?, val accuracyM: Double?)
data class KycInfo(
    val status: String, val legalName: String, val dateOfBirth: String?, val address: String,
    val emergencyContact: String, val idType: String, val idLast4: String, val submittedAt: String?, val note: String,
)

data class StaffDetail(val row: StaffRow, val shifts: List<Shift>, val events: List<LocationEvent>, val kyc: KycInfo?)

fun JSONObject.toStaffDetail(): StaffDetail = StaffDetail(
    row = toStaffRow(),
    shifts = list("shifts").map { Shift(it.getString("clock_in_at"), it.str("clock_out_at"), it.optInt("minutes", 0), it.str("clock_in_latitude"), it.str("clock_in_longitude"), it.optDouble("clock_in_accuracy_m").takeIf { n -> n.isFinite() }) },
    events = list("events").map {
        LocationEvent(it.getString("kind"), it.getString("at"), it.str("latitude"), it.str("longitude"),
            if (it.isNull("accuracy_m")) null else it.getDouble("accuracy_m"))
    },
    kyc = optJSONObject("kyc")?.let {
        KycInfo(it.getString("status"), it.optString("legal_name", ""), it.str("date_of_birth"),
            it.optString("address", ""), it.optString("emergency_contact", ""), it.optString("id_type", ""),
            it.optString("id_last4", ""), it.str("submitted_at"), it.optString("note", ""))
    },
)

// ---------------------------------------------------------------- CEO: team, settings, reconciliation

data class TeamMember(
    val id: Long, val username: String, val name: String, val role: String,
    val branch: String, val active: Boolean, val reportsTo: Long?,
) {
    val roleLabel get() = when (role) { "MANAGER" -> "Production Manager"; "CEO" -> "General Manager"; "DEVELOPER" -> "Owner"; else -> "Cashier" }
}

fun JSONObject.toTeamMember(): TeamMember = TeamMember(
    id = getLong("id"), username = getString("username"), name = getString("name"), role = getString("role"),
    branch = optString("branch", ""), active = optBoolean("active", true),
    reportsTo = if (isNull("reports_to")) null else getLong("reports_to"),
)

data class SecretStatus(val isSet: Boolean, val source: String, val hint: String) {
    val label: String
        get() = when {
            !isSet && source == "unreadable" -> "saved but unreadable, please enter it again"
            !isSet -> "not set"
            source == "app" -> "saved in the app" + if (hint.isNotBlank()) " ($hint)" else ""
            source == "server" -> "set on the server" + if (hint.isNotBlank()) " ($hint)" else ""
            else -> "set"
        }
}

data class PayclaimSettings(
    val apiKey: SecretStatus, val webhookSecret: SecretStatus, val receivingNumber: String, val webhookUrl: String,
)

private fun JSONObject.secret(key: String): SecretStatus {
    val o = getJSONObject(key)
    return SecretStatus(o.getBoolean("set"), o.optString("source", "none"), o.optString("hint", ""))
}

fun JSONObject.toPayclaimSettings(): PayclaimSettings = PayclaimSettings(
    apiKey = secret("api_key"), webhookSecret = secret("webhook_secret"),
    receivingNumber = optString("receiving_number", ""), webhookUrl = optString("webhook_url", ""),
)

data class UnmatchedPayment(
    val id: Long, val reason: String, val transactionId: String, val network: String, val amount: String?,
    val payerName: String, val referenceCode: String, val createdAt: String, val resolved: Boolean, val note: String,
) {
    val reasonLabel: String
        get() = when (reason) {
            "RECEIVED_NO_CODE" -> "Paid without a code"
            "REFERENCE_MISMATCH" -> "Code did not match a sale"
            "HELD" -> "Held by Pay and Claim"
            "AMOUNT_MISMATCH" -> "Wrong amount"
            "LATE_CREDIT" -> "Arrived after the sale closed"
            else -> reason
        }
}

fun JSONObject.toUnmatched(): UnmatchedPayment = UnmatchedPayment(
    id = getLong("id"), reason = getString("reason"), transactionId = optString("transaction_id", ""),
    network = optString("network", ""), amount = str("amount"), payerName = optString("payer_name", ""),
    referenceCode = optString("reference_code", ""), createdAt = optString("created_at", ""),
    resolved = optBoolean("resolved", false), note = optString("resolution_note", ""),
)

// ---------------------------------------------------------------- password resets and email setup

data class ResetRequest(val id: Long, val username: String, val name: String, val role: String, val requestedAt: String) {
    val roleLabel get() = when (role) { "MANAGER" -> "Production Manager"; "CEO" -> "General Manager"; "DEVELOPER" -> "Owner"; else -> "Cashier" }
}

fun JSONObject.toResetRequest(): ResetRequest = ResetRequest(
    id = getLong("id"), username = getString("username"), name = getString("name"),
    role = getString("role"), requestedAt = optString("requested_at", ""),
)

data class EmailStatus(
    val keySet: Boolean, val keyUnreadable: Boolean, val keyHint: String, val sender: String, val ceoEmail: String,
    val gmailUser: String = "", val gmailReady: Boolean = false,
) {
    val keyLabel: String
        get() = when {
            keyUnreadable -> "saved but unreadable, please enter it again"
            keySet -> "saved" + if (keyHint.isNotBlank()) " ($keyHint)" else ""
            else -> "not set"
        }
}

fun JSONObject.toEmailStatus(): EmailStatus {
    val k = getJSONObject("api_key")
    return EmailStatus(
        keySet = k.getBoolean("set"), keyUnreadable = k.optBoolean("unreadable", false), keyHint = k.optString("hint", ""),
        sender = optString("sender", ""), ceoEmail = optString("ceo_email", ""),
        gmailUser = optString("gmail_user", ""), gmailReady = optBoolean("gmail_ready", false),
    )
}

data class Product(
    val id: Long, val name: String, val unit: String, val price: String, val lowLevel: String,
    val active: Boolean, val available: String, val low: Boolean, val availableEggs: Long? = null,
)

fun JSONObject.toProduct(): Product = Product(
    id = getLong("id"), name = getString("name"), unit = getString("unit"), price = getString("price"),
    lowLevel = getString("low_level"), active = getBoolean("active"), available = getString("available"),
    low = getBoolean("low"), availableEggs = str("available_eggs")?.toLongOrNull(),
)

data class StockRequest(
    val id: Long, val productId: Long, val product: String, val unit: String, val kind: String,
    val quantity: String, val approvedQuantity: String?, val note: String, val status: String,
    val submittedBy: String, val submittedAt: String, val decidedBy: String?, val decisionNote: String,
) {
    val kindLabel get() = if (kind == "RECEIVE") "Stock received" else "Write off"
    val statusLabel get() = when (status) {
        "PENDING" -> "Waiting for the CEO"
        "APPROVED" -> "Approved"
        else -> "Rejected"
    }
}

fun JSONObject.toStockRequest(): StockRequest = StockRequest(
    id = getLong("id"), productId = getLong("product_id"), product = getString("product"), unit = getString("unit"),
    kind = getString("kind"), quantity = getString("quantity"), approvedQuantity = str("approved_quantity"),
    note = optString("note", ""), status = getString("status"), submittedBy = getString("submitted_by"),
    submittedAt = optString("submitted_at", ""), decidedBy = str("decided_by"), decisionNote = optString("decision_note", ""),
)

data class Expense(
    val id: Long, val date: String, val category: String, val item: String, val description: String,
    val quantity: String?, val amount: String, val payee: String, val recordedBy: String,
    val voided: Boolean, val voidReason: String,
)

fun JSONObject.toExpense(): Expense = Expense(
    id = getLong("id"), date = getString("date"), category = getString("category"), item = optString("item", ""),
    description = optString("description", ""), quantity = str("quantity"), amount = getString("amount"),
    payee = optString("payee", ""), recordedBy = optString("recorded_by", ""), voided = optBoolean("voided", false),
    voidReason = optString("void_reason", ""),
)

data class ExpenseOptions(val categories: List<String>, val feedItems: List<String>)

data class DailyProduct(
    val id: Long, val name: String, val unit: String, val opening: String, val received: String, val writtenOff: String,
    val sold: String, val closing: String, val waitingReceived: String, val waitingWrittenOff: String,
    val openingEggs: Long? = null, val receivedEggs: Long? = null, val writtenOffEggs: Long? = null, val soldEggs: Long? = null, val closingEggs: Long? = null,
)

fun JSONObject.toDaily(): DailyProduct = DailyProduct(
    id = getLong("id"), name = getString("name"), unit = getString("unit"), opening = getString("opening"),
    received = getString("received"), writtenOff = getString("written_off"), sold = getString("sold"),
    closing = getString("closing"), waitingReceived = getString("waiting_received"),
    waitingWrittenOff = getString("waiting_written_off"),
    openingEggs = str("opening_eggs")?.toLongOrNull(), receivedEggs = str("received_eggs")?.toLongOrNull(),
    writtenOffEggs = str("written_off_eggs")?.toLongOrNull(), soldEggs = str("sold_eggs")?.toLongOrNull(), closingEggs = str("closing_eggs")?.toLongOrNull(),
)

data class Flock(val id: Long, val name: String, val breed: String, val placedDate: String, val active: Boolean, val birds: Int)

fun JSONObject.toFlock(): Flock = Flock(
    id = getLong("id"), name = getString("name"), breed = optString("breed", ""), placedDate = optString("placed_date", ""),
    active = optBoolean("active", true), birds = optInt("birds", 0),
)

data class FeedEntry(val id: Long, val recordDate: String, val kg: String, val cost: String, val note: String)
data class FlockFeed(
    val flockName: String, val birds: Int, val totalKg: String, val totalCost: String, val eggsCrates: String,
    val kgPerBird: String, val kgPerCrate: String, val kgPerKgGain: String, val entries: List<FeedEntry>,
    val eggsCount: String = "",
)

fun JSONObject.toFlockFeed(): FlockFeed {
    val f = getJSONObject("flock")
    return FlockFeed(
        flockName = f.optString("name", ""), birds = optInt("birds", 0),
        totalKg = optString("total_kg", "0.00"), totalCost = optString("total_cost", "0.00"),
        eggsCrates = optString("eggs_crates", "0.00"),
        eggsCount = optString("eggs_count", ""),
        kgPerBird = optString("kg_per_bird", ""), kgPerCrate = optString("kg_per_crate", ""),
        kgPerKgGain = optString("kg_per_kg_gain", ""),
        entries = list("entries").map {
            FeedEntry(it.getLong("id"), it.optString("record_date", ""), it.optString("kg", "0.00"), it.optString("cost", "0.00"), it.optString("note", ""))
        },
    )
}

data class EnvironmentEntry(val id: Long, val date: String, val water: String, val temperature: String, val humidity: String, val mlPerBird: String, val note: String)
data class FlockEnvironment(val flockId: Long, val flockName: String, val entries: List<EnvironmentEntry>)
fun JSONObject.toFlockEnvironment(): FlockEnvironment {
    val f = getJSONObject("flock")
    return FlockEnvironment(f.getLong("id"), f.getString("name"), list("entries").map {
        EnvironmentEntry(it.getLong("id"), it.optString("record_date"), it.optString("water_l"),
            it.optString("temperature_c"), it.optString("humidity_pct"), it.optString("ml_per_bird"), it.optString("note"))
    })
}

data class HealthEvent(val id: Long, val recordDate: String, val kind: String, val name: String, val cost: String, val nextDue: String, val dueSoon: Boolean, val note: String)
data class FlockHealth(val flockName: String, val events: List<HealthEvent>)

fun JSONObject.toFlockHealth(): FlockHealth = FlockHealth(
    flockName = getJSONObject("flock").optString("name", ""),
    events = list("events").map {
        HealthEvent(it.getLong("id"), it.optString("record_date", ""), it.optString("kind", ""), it.optString("name", ""),
            it.optString("cost", "0.00"), it.optString("next_due", ""), it.optBoolean("due_soon", false), it.optString("note", ""))
    },
)

data class WeightEntry(val id: Long, val recordDate: String, val kg: String, val sample: Int, val note: String)
data class FlockWeight(
    val flockName: String, val latestKg: String, val firstKg: String, val gainKg: String, val dailyGainG: String,
    val entries: List<WeightEntry>,
)

fun JSONObject.toFlockWeight(): FlockWeight = FlockWeight(
    flockName = getJSONObject("flock").optString("name", ""),
    latestKg = optString("latest_kg", ""), firstKg = optString("first_kg", ""),
    gainKg = optString("gain_kg", ""), dailyGainG = optString("daily_gain_g", ""),
    entries = list("entries").map {
        WeightEntry(it.getLong("id"), it.optString("record_date", ""), it.optString("kg", "0.00"), it.optInt("sample", 1), it.optString("note", ""))
    },
)

data class FlockProfit(
    val flockName: String, val eggPrice: String, val birdPrice: String, val eggsCrates: String, val birdsSold: Int,
    val eggRevenue: String, val birdRevenue: String, val revenue: String,
    val feedCost: String, val healthCost: String, val costs: String, val profit: String,
    val eggsCount: String = "", val crackedEggs: String = "", val sellableEggs: String = "", val ungradedRecords: Int = 0,
)

fun JSONObject.toFlockProfit(): FlockProfit = FlockProfit(
    flockName = getJSONObject("flock").optString("name", ""),
    eggPrice = optString("egg_price", "0.00"), birdPrice = optString("bird_price", "0.00"),
    eggsCrates = optString("eggs_crates", "0.00"), birdsSold = optInt("birds_sold", 0),
    eggsCount = optString("eggs_count", ""), crackedEggs = optString("cracked_eggs", ""), sellableEggs = optString("sellable_eggs", ""), ungradedRecords = optInt("ungraded_records", 0),
    eggRevenue = optString("egg_revenue", "0.00"), birdRevenue = optString("bird_revenue", "0.00"), revenue = optString("revenue", "0.00"),
    feedCost = optString("feed_cost", "0.00"), healthCost = optString("health_cost", "0.00"),
    costs = optString("costs", "0.00"), profit = optString("profit", "0.00"),
)

data class FlockPrices(val eggCratePrice: String, val birdPrice: String)
fun JSONObject.toFlockPrices(): FlockPrices = FlockPrices(optString("egg_crate_price", "0.00"), optString("bird_price", "0.00"))

data class FlockDay(
    val id: Long, val name: String, val opening: Int, val deaths: Int, val culled: Int, val sold: Int, val added: Int,
    val closing: Int, val eggs: String, val eggsLarge: String, val eggsMedium: String, val eggsSmall: String, val eggsCracked: String,
    val layingRate: String, val productionRate: String, val mortality: String, val waiting: Boolean,
    val recorded: Boolean = false,
    val date: String = "",
)

fun JSONObject.toFlockDay(): FlockDay = FlockDay(
    id = getLong("id"), name = getString("name"), opening = getInt("opening"), deaths = getInt("deaths"),
    culled = getInt("culled"), sold = getInt("sold"), added = getInt("added"), closing = getInt("closing"),
    eggs = optString("eggs", "0.00"),
    eggsLarge = optString("eggs_large", "0.00"), eggsMedium = optString("eggs_medium", "0.00"),
    eggsSmall = optString("eggs_small", "0.00"), eggsCracked = optString("eggs_cracked", "0.00"),
    layingRate = optString("laying_rate", ""), productionRate = optString("production_rate", ""), mortality = optString("mortality", "0"),
    waiting = optBoolean("waiting", false),
    date = optString("date"),
    recorded = optBoolean("recorded", optString("production_rate", "").isNotBlank() || (optString("eggs").toDoubleOrNull() ?: 0.0) > 0.0),
)

data class FlockRequest(
    val id: Long, val flock: String, val recordDate: String, val deaths: Int, val culled: Int, val sold: Int, val added: Int,
    val eggs: String, val cause: String, val status: String, val submittedBy: String, val submittedAt: String, val decisionNote: String,
    val eggsLarge: String = "0.00", val eggsMedium: String = "0.00", val eggsSmall: String = "0.00", val eggsCracked: String = "0.00",
    val openingBirds: Long? = null, val availableBeforeRecord: Long? = null, val closingBirds: Long? = null,
    val mortalityRate: String? = null, val productionRate: String? = null,
    val decidedAt: String? = null,
) {
    val statusLabel get() = when (status) { "PENDING" -> "Waiting for the CEO"; "APPROVED" -> "Approved"; else -> "Rejected" }
}

fun JSONObject.toFlockRequest(): FlockRequest = FlockRequest(
    id = getLong("id"), flock = getString("flock"), recordDate = getString("record_date"), deaths = getInt("deaths"),
    culled = getInt("culled"), sold = getInt("sold"), added = getInt("added"), eggs = optString("eggs", "0.00"),
    eggsLarge = optString("eggs_large", "0.00"), eggsMedium = optString("eggs_medium", "0.00"), eggsSmall = optString("eggs_small", "0.00"), eggsCracked = optString("eggs_cracked", "0.00"),
    cause = optString("cause", ""), status = getString("status"), submittedBy = optString("submitted_by", ""),
    submittedAt = getString("submitted_at"), decisionNote = optString("decision_note", ""),
    openingBirds = if (has("opening_birds") && !isNull("opening_birds")) getLong("opening_birds") else null,
    availableBeforeRecord = if (has("available_before_record") && !isNull("available_before_record")) getLong("available_before_record") else null,
    closingBirds = if (has("closing_birds") && !isNull("closing_birds")) getLong("closing_birds") else null,
    mortalityRate = str("mortality_rate"), productionRate = str("production_rate"), decidedAt = str("decided_at"),
)

data class VaccineReminder(val flockId: Long, val flock: String, val name: String, val date: String, val status: String)
data class OperationAlert(val flockId: Long, val flock: String, val count: Int)
data class HomeFeed(
    val staff: List<StaffRow>?, val flocks: List<Flock>?, val daily: List<FlockDay>?,
    val requests: List<FlockRequest>?, val stockAlertCount: Int?, val farmAlerts: FarmAlerts,
)

data class FarmAlerts(val vaccines: List<VaccineReminder>, val operations: List<OperationAlert>)
private fun JSONObject.toVaccineReminder() = VaccineReminder(getLong("flock_id"), optString("flock"), optString("name"), getString("date"), getString("status"))
fun JSONObject.toFarmAlerts() = FarmAlerts(list("vaccines").map { it.toVaccineReminder() }, list("operations").map { OperationAlert(it.getLong("flock_id"), it.getString("flock"), it.getInt("open_count")) })

data class InsightWeek(val recordedDays: Int, val feedDays: Int, val matchedDays: Int, val eggs: String?, val crates: String?, val looseEggs: String?,
    val laying: String?, val feedPerCrate: String?, val deaths: Int, val margin: String, val forecast: String?)
private fun JSONObject.toInsightWeek() = InsightWeek(getInt("recorded_days"), getInt("feed_days"), getInt("matched_days"), str("eggs"),
    str("crates"), str("loose_eggs"), str("laying_rate"), str("feed_kg_per_crate"), getInt("deaths"), getString("estimated_margin"), str("forecast_eggs"))
data class InsightDay(val date: String,val eggs: String?,val feed: String?,val closing: Int,val deaths: Int)
data class FarmOperation(val id: Long,val date: String,val kind: String,val reference: String,val note: String,val recorder: String,val open: Boolean,val resolution: String,val resolver: String)
data class FlockInsights(val id: Long,val name: String,val active: Boolean,val end: String,val current: InsightWeek,val previous: InsightWeek,
    val layingTarget: String?,val feedTarget: String?,val days: List<InsightDay>,val health: List<VaccineReminder>,val operations: List<FarmOperation>)
fun JSONObject.toFlockInsights(): FlockInsights {
    val flock = getJSONObject("flock")
    val targets = getJSONObject("targets")
    return FlockInsights(flock.getLong("id"),flock.getString("name"),flock.getBoolean("active"),getString("end"),
        getJSONObject("current").toInsightWeek(), getJSONObject("previous").toInsightWeek(),targets.str("laying_rate"),targets.str("feed_kg_per_crate"),
        list("days").map { InsightDay(it.getString("date"),it.str("eggs"),it.str("feed_kg"),it.getInt("closing"),it.getInt("deaths")) },
        list("health_alerts").map { it.toVaccineReminder() },
        list("operations").map { FarmOperation(it.getLong("id"),it.getString("record_date"),it.getString("kind"),it.getString("reference"),it.getString("note"),it.getString("recorder"),it.getBoolean("open"),it.optString("resolution"),it.optString("resolver")) })
}

data class DailySalesProduct(val name: String, val unit: String, val quantity: String, val eggs: Long?)
data class DailySalesSummary(val date: String, val saleCount: Int, val salesTotal: String, val creditSales: String,
    val cashReceived: String, val momoReceived: String, val totalReceived: String, val totalEggs: Long, val large: Long, val medium: Long, val small: Long, val products: List<DailySalesProduct>)
fun JSONObject.toDailySalesSummary() = DailySalesSummary(getString("date"), getInt("sale_count"), getString("sales_total"),
    getString("credit_sales"), getString("cash_received"), getString("momo_received"), getString("total_received"), getLong("total_eggs"),
    getJSONObject("grades").getLong("large"), getJSONObject("grades").getLong("medium"), getJSONObject("grades").getLong("small"),
    list("products").map { DailySalesProduct(it.getString("name"), it.optString("unit"), it.getString("quantity"), if (it.isNull("eggs")) null else it.getLong("eggs")) })
