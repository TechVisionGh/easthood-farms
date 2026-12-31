package gh.easthoodfarms.app.data

import gh.easthoodfarms.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, message: String) : Exception(message)

/** Thin wrapper over the Eastward Farms backend. Every path ends with a slash, as the server expects. */
class Api(
    private val tokens: TokenStore,
    private val onUnauthorized: () -> Unit,
    private val baseUrl: String = BuildConfig.API_BASE_URL,
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(40, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    val isConfigured: Boolean get() = !baseUrl.contains("CHANGE-ME") && baseUrl.startsWith("https://")

    private fun url(path: String) = baseUrl.trimEnd('/') + "/" + path.trim('/') + "/"

    private fun builder(path: String, authenticated: Boolean): Request.Builder {
        val b = Request.Builder().url(url(path))
        if (authenticated) tokens.token?.let { b.header("Authorization", "Bearer $it") }
        return b
    }

    private fun execute(request: Request, authenticated: Boolean): okhttp3.Response {
        try {
            return http.newCall(request).execute()
        } catch (e: IOException) {
            throw ApiException(0, "No connection. Check your internet and try again.")
        }
    }

    private fun parse(response: okhttp3.Response, authenticated: Boolean): JSONObject {
        val code = response.code
        val ok = response.isSuccessful
        val text = response.use { it.body?.string().orEmpty() }
        val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
        if (ok) return json
        val summary = json.optString("error", "").ifBlank { "Something went wrong (code $code)." }
        val fields = json.optJSONObject("fields")
        val details = fields?.keys()?.asSequence()?.mapNotNull { key ->
            val errors = fields?.optJSONArray(key) ?: return@mapNotNull null
            val messages = (0 until errors.length()).map { errors.optString(it) }.filter { it.isNotBlank() }
            if (messages.isEmpty()) null else key.replace('_', ' ').replaceFirstChar { it.uppercase() } + ": " + messages.joinToString(" ")
        }?.joinToString(" ").orEmpty()
        val message = listOf(summary, details).filter { it.isNotBlank() }.joinToString(" ")
        if (code == 401 && authenticated) {
            tokens.noteReason("The server refused the saved sign-in: $message")
            onUnauthorized()
        }
        throw ApiException(code, message)
    }

    /** Like call() for a GET whose path carries a query string (the server expects the slash before the question mark). */
    private suspend fun callQuery(pathWithQuery: String): JSONObject = withContext(Dispatchers.IO) {
        val route = pathWithQuery.substringBefore('?')
        val query = pathWithQuery.substringAfter('?', "")
        val u = baseUrl.trimEnd('/') + "/" + route.trim('/') + "/" + if (query.isNotEmpty()) "?$query" else ""
        val b = Request.Builder().url(u).get()
        tokens.token?.let { b.header("Authorization", "Bearer $it") }
        parse(execute(b.build(), true), true)
    }

    private suspend fun call(
        method: String, path: String, body: JSONObject? = null, authenticated: Boolean = true,
    ): JSONObject = withContext(Dispatchers.IO) {
        val b = builder(path, authenticated)
        when (method) {
            "GET" -> b.get()
            else -> b.method(method, (body ?: JSONObject()).toString().toRequestBody("application/json".toMediaType()))
        }
        parse(execute(b.build(), authenticated), authenticated)
    }

    // ---- auth and state
    suspend fun login(username: String, password: String, role: String, device: String): JSONObject =
        call("POST", "auth/login", JSONObject()
            .put("username", username).put("password", password).put("role", role).put("device_name", device),
            authenticated = false)

    suspend fun logout() = call("POST", "auth/logout")
    suspend fun me(): Me = call("GET", "me").toMe()

    // ---- cashier shift
    suspend fun setConsent(granted: Boolean): Me = call("POST", "location/consent", JSONObject().put("granted", granted)).toMe()

    suspend fun clockIn(lat: Double, lng: Double, accuracy: Float, recordedAt: Long): Me =
        call("POST", "shift/clock-in", JSONObject().put("latitude", lat).put("longitude", lng)
            .put("accuracy", accuracy.toDouble()).put("recorded_at_ms", recordedAt).put("mock", false)).toMe()

    suspend fun saveWorkplace(name: String, lat: String, lng: String, radius: String): Me =
        call("POST", "settings/workplace", JSONObject().put("name", name).put("latitude", lat)
            .put("longitude", lng).put("radius_m", radius)).toMe()

    suspend fun clockOut(lat: Double?, lng: Double?): Me {
        val body = JSONObject()
        if (lat != null && lng != null) body.put("latitude", lat).put("longitude", lng)
        return call("POST", "shift/clock-out", body).toMe()
    }

    /** Returns (accepted, rejected). */
    suspend fun uploadPoints(points: List<JSONObject>): Pair<Int, Int> {
        val arr = JSONArray()
        points.forEach { arr.put(it) }
        val r = call("POST", "location/points", JSONObject().put("points", arr))
        return r.optInt("accepted") to r.optInt("rejected")
    }

    suspend fun submitKyc(fields: Map<String, String>, idPhoto: File, selfie: File): Me = withContext(Dispatchers.IO) {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
        fields.forEach { (k, v) -> form.addFormDataPart(k, v) }
        val jpeg = "image/jpeg".toMediaType()
        form.addFormDataPart("id_front", "id.jpg", idPhoto.asRequestBody(jpeg))
        form.addFormDataPart("selfie", "selfie.jpg", selfie.asRequestBody(jpeg))
        val request = builder("kyc", true).post(form.build()).build()
        parse(execute(request, true), true).toMe()
    }

    // ---- sales
    suspend fun sales(): List<Sale> {
        val arr = call("GET", "sales").getJSONArray("sales")
        return (0 until arr.length()).map { arr.getJSONObject(it).toSale() }
    }

    /** Items are (product id, quantity). Prices and names come from the CEO's list on the server. */
    suspend fun createSale(items: List<Pair<Long, String>>, customerName: String, customerPhone: String, credit: Boolean = false): Sale {
        val arr = JSONArray()
        items.forEach { (id, q) -> arr.put(JSONObject().put("product_id", id).put("quantity", q)) }
        return call("POST", "sales", JSONObject()
            .put("items", arr).put("customer_name", customerName).put("customer_phone", customerPhone)
            .put("credit", credit)).toSale()
    }

    suspend fun sale(id: Long): Sale = call("GET", "sales/$id").toSale()
    suspend fun payCash(id: Long, tendered: String): Sale =
        call("POST", "sales/$id/pay/cash", JSONObject().put("tendered", tendered)).toSale()
    suspend fun momoCode(id: Long): Sale = call("POST", "sales/$id/pay/momo-code").toSale()
    suspend fun momoClaim(id: Long, transactionId: String): Sale =
        call("POST", "sales/$id/pay/momo-claim", JSONObject().put("transaction_id", transactionId)).toSale()
    suspend fun momoCancel(id: Long): Sale = call("POST", "sales/$id/momo/cancel").toSale()
    suspend fun momoRecheck(id: Long): Sale = call("POST", "sales/$id/momo/recheck").toSale()
    suspend fun cancelSale(id: Long): Sale = call("POST", "sales/$id/cancel").toSale()

    // ---- manager
    suspend fun staff(): List<StaffRow> {
        val arr = call("GET", "staff").getJSONArray("staff")
        return (0 until arr.length()).map { arr.getJSONObject(it).toStaffRow() }
    }

    suspend fun staffDetail(id: Long): StaffDetail = call("GET", "staff/$id").toStaffDetail()

    suspend fun kycDecision(id: Long, approve: Boolean, note: String) {
        call("POST", "staff/$id/kyc/decision", JSONObject()
            .put("decision", if (approve) "approve" else "reject").put("note", note))
    }

    suspend fun revealId(id: Long): String = call("POST", "staff/$id/kyc/reveal-id").getString("id_number")

    suspend fun kycImage(id: Long, which: String): ByteArray = withContext(Dispatchers.IO) {
        val request = builder("staff/$id/kyc/$which", true).get().build()
        val response = execute(request, true)
        val code = response.code
        val ok = response.isSuccessful
        val bytes = response.use { it.body?.bytes() ?: ByteArray(0) }
        if (!ok) {
            if (code == 401) { tokens.noteReason("The server refused the saved sign-in while loading a photo."); onUnauthorized() }
            throw ApiException(code, "Could not load the photo.")
        }
        bytes
    }

    // ---- CEO and manager: team accounts
    suspend fun team(): List<TeamMember> {
        val arr = call("GET", "team").getJSONArray("team")
        return (0 until arr.length()).map { arr.getJSONObject(it).toTeamMember() }
    }

    suspend fun createStaff(
        username: String, password: String, role: String, fullName: String,
        phone: String, branch: String, reportsTo: Long?,
    ) {
        val body = JSONObject().put("username", username).put("password", password).put("role", role)
            .put("full_name", fullName).put("phone", phone).put("branch", branch)
        if (reportsTo != null) body.put("reports_to", reportsTo)
        call("POST", "staff", body)
    }

    suspend fun resetPassword(id: Long, password: String) {
        call("POST", "staff/$id/reset-password", JSONObject().put("password", password))
    }

    suspend fun setActive(id: Long, active: Boolean) {
        call("POST", "staff/$id/active", JSONObject().put("active", active))
    }

    // ---- CEO: Pay and Claim settings
    suspend fun payclaimSettings(): PayclaimSettings = call("GET", "settings/payclaim").toPayclaimSettings()

    suspend fun savePayclaim(apiKey: String, webhookSecret: String, receivingNumber: String): PayclaimSettings =
        call("POST", "settings/payclaim", JSONObject()
            .put("api_key", apiKey).put("webhook_secret", webhookSecret).put("receiving_number", receivingNumber))
            .toPayclaimSettings()

    suspend fun testPayclaim(): Pair<Boolean, String> {
        val r = call("POST", "settings/payclaim/test")
        return r.optBoolean("ok", false) to r.optString("message", "")
    }

    // ---- reconciliation
    suspend fun unmatched(): List<UnmatchedPayment> {
        val arr = call("GET", "payments/unmatched").getJSONArray("payments")
        return (0 until arr.length()).map { arr.getJSONObject(it).toUnmatched() }
    }

    suspend fun resolveUnmatched(id: Long, note: String) {
        call("POST", "payments/unmatched/$id/resolve", JSONObject().put("note", note))
    }

    // ---- forgotten passwords (no sign-in needed for the first two)
    suspend fun forgotPassword(username: String, role: String): String =
        call("POST", "auth/forgot", JSONObject().put("username", username).put("role", role), authenticated = false)
            .optString("message", "Request sent.")

    suspend fun resetWithCode(username: String, code: String, password: String): String =
        call("POST", "auth/reset", JSONObject().put("username", username).put("code", code).put("password", password),
            authenticated = false).optString("message", "Password changed.")

    // ---- CEO: reset requests and email setup
    suspend fun resetRequests(): List<ResetRequest> {
        val arr = call("GET", "resets").getJSONArray("requests")
        return (0 until arr.length()).map { arr.getJSONObject(it).toResetRequest() }
    }

    suspend fun approveReset(id: Long): String = call("POST", "resets/$id/approve").optString("message", "Approved.")
    suspend fun denyReset(id: Long) { call("POST", "resets/$id/deny") }

    suspend fun setPasswordForRequest(id: Long, password: String): String =
        call("POST", "resets/$id/set-password", JSONObject().put("password", password))
            .optString("message", "Password set.")

    suspend fun emailSettings(): EmailStatus = call("GET", "settings/email").toEmailStatus()

    suspend fun saveEmail(
        apiKey: String, sender: String, ceoEmail: String, gmailUser: String, gmailAppPassword: String,
    ): EmailStatus =
        call(
            "POST", "settings/email",
            JSONObject().put("api_key", apiKey).put("sender", sender).put("ceo_email", ceoEmail)
                .put("gmail_user", gmailUser).put("gmail_app_password", gmailAppPassword),
        ).toEmailStatus()

    suspend fun testEmail(): Pair<Boolean, String> {
        val r = call("POST", "settings/email/test")
        return r.optBoolean("ok", false) to r.optString("message", "")
    }

    // ---- products and stock
    suspend fun products(): List<Product> {
        val arr = call("GET", "products").getJSONArray("products")
        return (0 until arr.length()).map { arr.getJSONObject(it).toProduct() }
    }

    suspend fun createProduct(name: String, unit: String, price: String, lowLevel: String) {
        call("POST", "products", JSONObject().put("name", name).put("unit", unit).put("price", price).put("low_level", lowLevel))
    }

    suspend fun updateProduct(id: Long, price: String?, lowLevel: String?, active: Boolean?) {
        val b = JSONObject()
        if (!price.isNullOrBlank()) b.put("price", price)
        if (!lowLevel.isNullOrBlank()) b.put("low_level", lowLevel)
        if (active != null) b.put("active", active)
        call("POST", "products/$id", b)
    }

    suspend fun stockAlerts(): List<StockAlert> {
        val arr = call("GET", "stock/alerts").getJSONArray("alerts")
        return (0 until arr.length()).map { item ->
            val row = arr.getJSONObject(item)
            StockAlert(
                name = row.optString("name"),
                unit = row.optString("unit"),
                available = row.optString("available"),
                lowLevel = row.optString("low_level"),
                status = row.optString("status"),
            )
        }
    }

    suspend fun stockRequests(): List<StockRequest> {
        val arr = call("GET", "stock/requests").getJSONArray("requests")
        return (0 until arr.length()).map { arr.getJSONObject(it).toStockRequest() }
    }

    suspend fun submitStock(productId: Long, kind: String, quantity: String, note: String): String =
        call("POST", "stock/requests", JSONObject().put("product_id", productId).put("kind", kind)
            .put("quantity", quantity).put("note", note)).optString("message", "Saved.")

    suspend fun approveStock(id: Long, counted: String?) {
        val b = JSONObject()
        if (!counted.isNullOrBlank()) b.put("quantity", counted)
        call("POST", "stock/requests/$id/approve", b)
    }

    suspend fun withdrawStock(id: Long, note: String) { call("POST", "stock/requests/$id/withdraw", JSONObject().put("note", note)) }
    suspend fun rejectStock(id: Long, note: String) {
        call("POST", "stock/requests/$id/reject", JSONObject().put("note", note))
    }

    // ---- credit
    suspend fun creditList(search: String): List<Sale> {
        val path = if (search.isBlank()) "credit" else "credit?q=" + java.net.URLEncoder.encode(search.trim(), "UTF-8")
        val arr = callQuery(path).getJSONArray("sales")
        return (0 until arr.length()).map { arr.getJSONObject(it).toSale() }
    }

    suspend fun creditSale(id: Long): Sale = call("GET", "credit/$id").toSale()
    suspend fun creditPayCash(id: Long, amount: String): Sale =
        call("POST", "credit/$id/pay/cash", JSONObject().put("amount", amount)).toSale()
    suspend fun creditMomo(id: Long, txn: String, amount: String): Sale =
        call("POST", "credit/$id/pay/momo-claim", JSONObject().put("transaction_id", txn).put("amount", amount)).toSale()
    suspend fun creditSummary(): CreditSummary = call("GET", "credit/summary").toCreditSummary()
    suspend fun creditSettings(): CreditSettings = call("GET", "settings/credit").toCreditSettings()
    suspend fun saveCreditSettings(limit: String, overdueDays: String): CreditSettings =
        call("POST", "settings/credit", JSONObject().put("credit_limit", limit).put("credit_overdue_days", overdueDays)).toCreditSettings()

    // ---- expenses and the daily record
    suspend fun expenseOptions(): ExpenseOptions {
        val j = call("GET", "expenses/options")
        fun names(key: String) = j.getJSONArray(key).let { arr -> (0 until arr.length()).map { arr.getString(it) } }
        return ExpenseOptions(names("categories"), names("feed_items"))
    }

    suspend fun expenses(from: String, to: String): List<Expense> {
        val arr = callQuery("expenses?from=$from&to=$to").getJSONArray("expenses")
        return (0 until arr.length()).map { arr.getJSONObject(it).toExpense() }
    }

    suspend fun recordExpense(b: JSONObject): String = call("POST", "expenses", b).optString("message", "Saved.")
    suspend fun voidExpense(id: Long, reason: String) { call("POST", "expenses/$id/void", JSONObject().put("reason", reason)) }

    suspend fun daily(date: String): List<DailyProduct> {
        val arr = callQuery("stock/daily?date=$date").getJSONArray("products")
        return (0 until arr.length()).map { arr.getJSONObject(it).toDaily() }
    }

    suspend fun submitProduction(date: String, note: String, lines: List<Triple<Long, String, String>>): String {
        val arr = JSONArray()
        lines.forEach { (id, got, lost) -> arr.put(JSONObject().put("product_id", id).put("received", got).put("written_off", lost)) }
        return call("POST", "stock/production", JSONObject().put("date", date).put("note", note).put("lines", arr))
            .optString("message", "Saved.")
    }

    // ---- flocks (birds)
    suspend fun flocks(): List<Flock> {
        val arr = call("GET", "flocks").getJSONArray("flocks")
        return (0 until arr.length()).map { arr.getJSONObject(it).toFlock() }
    }

    suspend fun createFlock(name: String, breed: String, birds: String, placed: String) {
        call("POST", "flocks", JSONObject().put("name", name).put("breed", breed).put("birds", birds).put("placed_date", placed))
    }

    suspend fun removeFlock(id: Long, reason: String) { call("POST", "flocks/$id", JSONObject().put("remove", true).put("reason", reason)) }
    suspend fun setFlockActive(id: Long, active: Boolean) { call("POST", "flocks/$id", JSONObject().put("active", active)) }

    suspend fun flockDay(date: String): List<FlockDay> {
        val arr = callQuery("flocks/daily?date=$date").getJSONArray("flocks")
        return (0 until arr.length()).map { arr.getJSONObject(it).toFlockDay() }
    }

    suspend fun flockRequests(): List<FlockRequest> {
        val arr = call("GET", "flocks/requests").getJSONArray("requests")
        return (0 until arr.length()).map { arr.getJSONObject(it).toFlockRequest() }
    }

    suspend fun submitFlockRecord(date: String, note: String, lines: List<JSONObject>): String {
        val arr = JSONArray()
        lines.forEach { arr.put(it) }
        return call("POST", "flocks/record", JSONObject().put("date", date).put("note", note).put("lines", arr)).optString("message", "Saved.")
    }

    /** Approves a daily record. The backend also puts the approved eggs into stock and says what it added. */
    suspend fun approveFlockRequest(id: Long, changes: JSONObject): String = call("POST", "flocks/requests/$id/approve", changes).optString("message", "")
    suspend fun withdrawFlock(id: Long, note: String) { call("POST", "flocks/requests/$id/withdraw", JSONObject().put("note", note)) }
    suspend fun rejectFlockRequest(id: Long, note: String) { call("POST", "flocks/requests/$id/reject", JSONObject().put("note", note)) }

    suspend fun flockFeed(id: Long): FlockFeed = call("GET", "flocks/$id/feed").toFlockFeed()
    suspend fun recordFeed(id: Long, kg: String, cost: String, date: String, note: String) {
        call("POST", "flocks/$id/feed", JSONObject().put("kg", kg).put("cost", cost).put("record_date", date).put("note", note))
    }
    suspend fun flockEnvironment(id: Long): FlockEnvironment = call("GET", "flocks/$id/environment").toFlockEnvironment()
    suspend fun recordEnvironment(id: Long, body: JSONObject) { call("POST", "flocks/$id/environment", body) }
    // One request for the whole home overview, so the app makes a single round-trip after signing in.
    // Each section is null when its own query failed server-side, so the overview degrades gracefully.
    suspend fun home(date: String): HomeFeed {
        val j = callQuery("home?date=$date")
        fun <T> arrOf(key: String, f: (JSONObject) -> T): List<T>? {
            val a = j.optJSONArray(key) ?: return null
            return (0 until a.length()).map { f(a.getJSONObject(it)) }
        }
        return HomeFeed(
            staff = arrOf("staff") { it.toStaffRow() },
            flocks = arrOf("flocks") { it.toFlock() },
            daily = arrOf("daily") { it.toFlockDay() },
            requests = arrOf("requests") { it.toFlockRequest() },
            stockAlertCount = j.optJSONArray("alerts")?.length(),
            farmAlerts = j.toFarmAlerts(),
        )
    }
    suspend fun flockInsights(id: Long): FlockInsights = call("GET", "flocks/$id/insights").toFlockInsights()
    suspend fun recordOperation(id: Long, body: JSONObject) { call("POST", "flocks/$id/operations", body) }
    suspend fun resolveOperation(id: Long, entry: Long, resolution: String) { call("POST", "flocks/$id/operations/$entry/resolve", JSONObject().put("resolution",resolution)) }
    suspend fun saveTargets(id: Long, lay: String, feed: String) { call("POST", "flocks/$id/targets", JSONObject().put("laying_rate",lay).put("feed_kg_per_crate",feed)) }
    suspend fun flockHealth(id: Long): FlockHealth = call("GET", "flocks/$id/health").toFlockHealth()
    suspend fun recordHealth(id: Long, kind: String, name: String, cost: String, date: String, nextDue: String, note: String) {
        call("POST", "flocks/$id/health", JSONObject().put("kind", kind).put("name", name).put("cost", cost)
            .put("record_date", date).put("next_due", nextDue).put("note", note))
    }
    suspend fun flockWeight(id: Long): FlockWeight = call("GET", "flocks/$id/weight").toFlockWeight()
    suspend fun recordWeight(id: Long, grams: String, sample: String, date: String, note: String) {
        call("POST", "flocks/$id/weight", JSONObject().put("grams", grams).put("sample", sample).put("record_date", date).put("note", note))
    }
    suspend fun flockProfit(id: Long): FlockProfit = call("GET", "flocks/$id/profit").toFlockProfit()
    suspend fun flockPrices(): FlockPrices = call("GET", "settings/flock-prices").toFlockPrices()
    suspend fun saveFlockPrices(egg: String, bird: String): FlockPrices =
        call("POST", "settings/flock-prices", JSONObject().put("egg_crate_price", egg).put("bird_price", bird)).toFlockPrices()
    suspend fun changeRole(id: Long, role: String, reportsTo: Long?) {
        val b = JSONObject().put("role", role)
        if (role == "CASHIER" && reportsTo != null) b.put("reports_to", reportsTo)
        call("POST", "staff/$id/role", b)
    }

    /** Returns the suggested file name and the CSV bytes. */
    suspend fun downloadReport(which: String, from: String, to: String): Pair<String, ByteArray> = withContext(Dispatchers.IO) {
        val u = okhttp3.HttpUrl.Builder().scheme("https")
            .host(baseUrl.removePrefix("https://").substringBefore('/'))
            .encodedPath("/" + baseUrl.removePrefix("https://").substringAfter('/', "").trim('/') + "/reports/$which/")
            .addQueryParameter("from", from).addQueryParameter("to", to).build()
        val b = Request.Builder().url(u).get()
        tokens.token?.let { b.header("Authorization", "Bearer $it") }
        execute(b.build(), true).use { r ->
            val bytes = r.body?.bytes() ?: ByteArray(0)
            if (!r.isSuccessful) {
                if (r.code == 401) { tokens.noteReason("The server refused the saved sign-in while making a report."); onUnauthorized() }
                val msg = try { JSONObject(String(bytes)).optString("error", "") } catch (e: Exception) { "" }
                throw ApiException(r.code, msg.ifBlank { "Could not make the report (code ${r.code})." })
            }
            (r.header("X-Filename") ?: "easthood-farms-$which.csv") to bytes
        }
    }
}
