package gh.easthoodfarms.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import gh.easthoodfarms.app.data.Product
import gh.easthoodfarms.app.data.StockRequest

// ------------------------------------------------------------------ stock overview (manager and CEO)

@Composable
fun StockScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadStock() }
    val isCeo = vm.me?.isCeoLike == true
    val waiting = vm.stockRequests.filter { it.status == "PENDING" }
    val history = vm.stockRequests.filter { it.status != "PENDING" }

    ScreenScaffold("Stock", vm) {
        Text(
            if (isCeo) {
                "Approve the Production Manager’s daily bird records here. Approved saleable eggs update stock automatically. Use Load Stock only for other stock additions."
            } else {
                "Eggs come into stock from your daily record. Once the CEO approves it, the large, medium and small eggs are added here by themselves."
            },
        )
        if (isCeo) {
            BigButton("Daily Record") { vm.go(Screen.FlockApprovals) }
            BigButton("Load Stock", secondary = true) { vm.go(Screen.RecordStock) }
        } else BigButton("Daily record: eggs, deaths and birds") { vm.go(Screen.RecordFlocks) }

        Section("In stock now") {
            if (vm.products.isEmpty() && !vm.busy) {
                Text(if (isCeo) "No products yet. Open Products and prices to add them." else "No products yet. The CEO adds them.")
            }
            vm.products.forEach { p ->
                val flag = when {
                    !p.active -> " Not on sale."
                    p.low -> " Low stock."
                    else -> ""
                }
                Text("${p.name}: ${stockQuantity(p.name, p.unit, p.available, p.availableEggs)} at GHS ${p.price}.$flag", fontWeight = if (p.low && p.active) FontWeight.Bold else FontWeight.Normal)
            }
        }

        Section(if (isCeo) "Waiting for your approval (${waiting.size})" else "Sent and waiting (${waiting.size})") {
            if (waiting.isEmpty()) Text("Nothing waiting.")
            waiting.forEach { r -> RequestCard(vm, r, isCeo) }
        }

        Section("Recently decided") {
            if (history.isEmpty()) Text("Nothing yet.")
            history.forEach { r ->
                val got = r.approvedQuantity?.let { ", approved ${stockQuantity(r.product, r.unit, it)}" } ?: ""
                val why = if (r.decisionNote.isNotBlank()) " Reason: ${r.decisionNote}." else ""
                Text("${r.kindLabel}: ${stockQuantity(r.product, r.unit, r.quantity)} of ${r.product}$got. ${r.statusLabel}. ${prettyTime(r.submittedAt)}.$why")
            }
        }
        BigButton("Refresh", secondary = true) { vm.loadStock() }
    }
}

@Composable
private fun RequestCard(vm: AppViewModel, r: StockRequest, isCeo: Boolean) {
    var counted by rememberSaveable(r.id) { mutableStateOf("") }
    var reason by rememberSaveable(r.id) { mutableStateOf("") }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${r.kindLabel}: ${stockQuantity(r.product, r.unit, r.quantity)} of ${r.product}", fontWeight = FontWeight.Bold)
            Text("By ${r.submittedBy}, ${prettyTime(r.submittedAt)}." + if (r.note.isNotBlank()) " Note: ${r.note}" else "")
            if (isCeo) {
                Field("Quantity you counted (leave empty to accept ${r.quantity})", counted, { counted = it }, KeyboardType.Decimal)
                BigButton("Approve ${r.kindLabel.lowercase()} for ${r.product}", enabled = !vm.busy) {
                    vm.approveStock(r.id, counted.ifBlank { null })
                }
                Field("Reason, if you reject", reason, { reason = it })
                BigButton("Reject request for ${r.product}", secondary = true, enabled = !vm.busy && reason.isNotBlank()) {
                    vm.rejectStock(r.id, reason)
                }
            } else {
                Text("Status: ${r.statusLabel}.")
                Field("Reason for deleting pending record", reason, { reason = it })
                BigButton("Withdraw pending record", secondary = true, enabled = !vm.busy && reason.isNotBlank()) { vm.withdrawStock(r.id, reason) }
            }
        }
    }
}

// ------------------------------------------------------------------ record stock

@Composable
fun RecordStockScreen(vm: AppViewModel) {
    val isCeo = vm.me?.isCeoLike == true
    var date by rememberSaveable { mutableStateOf(farmToday().toString()) }
    var note by rememberSaveable { mutableStateOf("") }
    var got by remember { mutableStateOf(mapOf<Long, String>()) }
    var lost by remember { mutableStateOf(mapOf<Long, String>()) }
    // The opening balance comes from the records for the chosen day. Nobody types it.
    LaunchedEffect(date) { if (Regex("\\d{4}-\\d{2}-\\d{2}").matches(date)) vm.loadDaily(date) }

    fun n(t: String?) = t?.trim()?.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO
    fun two(v: java.math.BigDecimal) = v.setScale(2, java.math.RoundingMode.HALF_UP).toPlainString()
    val anything = vm.daily.any { n(got[it.id]).signum() > 0 || n(lost[it.id]).signum() > 0 }

    if (!isCeo) {
        // Managers no longer record stock by hand: the daily record is the one place eggs are entered.
        ScreenScaffold("Stock", vm) {
            Text("Eggs come into stock from your daily record. Once the CEO approves it, the large, medium and small eggs are added to stock by themselves.")
            BigButton("Daily record: eggs, deaths and birds") { vm.go(Screen.RecordFlocks) }
        }
        return
    }
    ScreenScaffold("Daily record", vm) {
        Text(
            if (isCeo) "Your entries take effect straight away."
            else "Enter what happened on the day. Opening balances fill in by themselves. Nothing can be sold until the CEO approves what you send.",
        )
        Field("Date (year-month-day)", date, { date = it }, KeyboardType.Ascii)
        if (vm.daily.isEmpty() && !vm.busy) Text("There are no products yet. The CEO adds them under Products and prices.")
        vm.daily.forEach { p ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(p.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text("Opening balance: ${stockQuantity(p.name, p.unit, p.opening, p.openingEggs)}")
                    if (n(p.received).signum() > 0 || n(p.writtenOff).signum() > 0 || n(p.sold).signum() > 0) {
                        Text("Already on this day: received ${stockQuantity(p.name, p.unit, p.received, p.receivedEggs)}, broken or lost ${stockQuantity(p.name, p.unit, p.writtenOff, p.writtenOffEggs)}, sold ${stockQuantity(p.name, p.unit, p.sold, p.soldEggs)}.")
                    }
                    if (n(p.waitingReceived).signum() > 0 || n(p.waitingWrittenOff).signum() > 0) {
                        Text("Waiting for CEO approval: ${p.waitingReceived} received, ${p.waitingWrittenOff} broken or lost.")
                    }
                    Field("${p.name} collected or received", got[p.id].orEmpty(), { got = got + (p.id to it) }, KeyboardType.Decimal)
                    Field("${p.name} broken or lost", lost[p.id].orEmpty(), { lost = lost + (p.id to it) }, KeyboardType.Decimal)
                    Text("Closing balance once approved: ${stockQuantity(p.name, p.unit, two(n(p.closing) + n(got[p.id]) - n(lost[p.id])), p.closingEggs?.let { it + (cratePieces(got[p.id].orEmpty()) ?: 0) - (cratePieces(lost[p.id].orEmpty()) ?: 0) })}")
                }
            }
        }
        Field("Note, for example house or flock (optional)", note, { note = it })
        BigButton(
            if (isCeo) "Save daily record" else "Send to the CEO for approval",
            enabled = !vm.busy && anything,
        ) {
            vm.submitProduction(date, note, vm.daily.map { Triple(it.id, got[it.id].orEmpty(), lost[it.id].orEmpty()) })
        }
    }
}

// ------------------------------------------------------------------ CEO: products and prices

@Composable
fun ProductsScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadProducts() }
    var kind by rememberSaveable { mutableStateOf("") }
    var detail by rememberSaveable { mutableStateOf("") }
    var unitChoice by rememberSaveable { mutableStateOf("Crate") }
    var name by rememberSaveable { mutableStateOf("") }
    var unit by rememberSaveable { mutableStateOf("") }
    var price by rememberSaveable { mutableStateOf("") }
    var low by rememberSaveable { mutableStateOf("") }
    val eggSizes = listOf("Small", "Medium", "Large", "Extra large")
    val birdKinds = listOf("Layer", "Broiler", "Cockerel", "Spent hen")

    // What gets saved, worked out from the choices so the CEO only picks and types a price.
    val finalName = when (kind) {
        "Eggs" -> if (detail.isBlank()) "" else "Eggs, $detail"
        "Birds" -> if (detail.isBlank()) "" else "Birds, $detail"
        else -> name.trim()
    }
    val finalUnit = when (kind) {
        "Eggs" -> unitChoice.lowercase()
        "Birds" -> "bird"
        else -> unit.trim()
    }
    val ready = !vm.busy && finalName.isNotBlank() && finalUnit.isNotBlank() && price.isNotBlank()

    ScreenScaffold("Products and prices", vm) {
        Text("Only you set prices. Cashiers pick a product and a quantity, and cannot type or change a price.")
        if (vm.me?.isCeoLike == true) BigButton("Flock profit valuation prices", secondary = true) { vm.go(Screen.FlockPricesScreen) }
        Section("Add a product") {
            Picker("Item", listOf("Eggs", "Birds", "Other"), kind) { kind = it; detail = "" }
            when (kind) {
                "Eggs" -> {
                    Picker("Egg size", eggSizes, detail) { detail = it }
                    Picker("Sold by", listOf("Crate", "Tray"), unitChoice) { unitChoice = it }
                }
                "Birds" -> Picker("Kind of bird", birdKinds, detail) { detail = it }
                "Other" -> {
                    Field("Name, for example Manure (bag)", name, { name = it })
                    Field("Unit, for example bag, kg, litre", unit, { unit = it })
                }
            }
            if (finalName.isNotBlank()) Text("This will be saved as: $finalName, sold per $finalUnit.")
            if (kind.isNotBlank()) {
                Field("Price in GHS per $finalUnit", price, { price = it }, KeyboardType.Decimal)
                Field("Warn me when stock falls to (optional)", low, { low = it }, KeyboardType.Decimal)
            }
            BigButton("Add product", enabled = ready) {
                vm.createProduct(finalName, finalUnit, price, low)
                detail = ""; name = ""; unit = ""; price = ""; low = ""
            }
        }
        vm.products.forEach { p -> ProductCard(vm, p) }
    }
}

@Composable
private fun ProductCard(vm: AppViewModel, p: Product) {
    var price by rememberSaveable(p.id) { mutableStateOf("") }
    var low by rememberSaveable(p.id) { mutableStateOf("") }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(p.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            Text("GHS ${p.price} per ${p.unit}. ${stockQuantity(p.name, p.unit, p.available, p.availableEggs)} in stock. Warn at ${stockQuantity(p.name, p.unit, p.lowLevel)}. " + if (p.active) "On sale." else "Not on sale.")
            Field("New price for ${p.name} (GHS)", price, { price = it }, KeyboardType.Decimal)
            Field("New low stock level for ${p.name}", low, { low = it }, KeyboardType.Decimal)
            BigButton("Save changes to ${p.name}", enabled = !vm.busy && (price.isNotBlank() || low.isNotBlank())) {
                vm.updateProduct(p.id, price.ifBlank { null }, low.ifBlank { null }, null)
                price = ""; low = ""
            }
            BigButton(if (p.active) "Stop selling ${p.name}" else "Sell ${p.name} again", secondary = true, enabled = !vm.busy) {
                vm.updateProduct(p.id, null, null, !p.active)
            }
        }
    }
}

// ------------------------------------------------------------------ reports

@Composable
fun ReportsScreen(vm: AppViewModel) {
    val ctx = LocalContext.current
    val today = farmToday().toString()
    var from by rememberSaveable { mutableStateOf(today) }
    var to by rememberSaveable { mutableStateOf(today) }
    val isCeo = vm.me?.isCeoLike == true

    ScreenScaffold("Reports", vm) {
        Text(
            "Reports open in Excel or Google Sheets. On Android 10 and newer, reports are saved in Downloads / Eastward Farms before sharing. Daily stock and flock reports cover up to 62 days per file. Stock on hand and credit owed show current balances. " +
                if (isCeo) "You see every cashier." else "You see your own cashiers' sales.",
        )
        Section("Dates (year-month-day)") {
            Field("From, like 2026-10-22", from, { from = it }, KeyboardType.Ascii)
            Field("To, like 2026-10-22", to, { to = it }, KeyboardType.Ascii)
            BigButton("Today only", secondary = true) { from = today; to = today }
        }
        Section("Choose a report") {
            BigButton("Sales, line by line", enabled = !vm.busy) { vm.downloadReport(ctx, "sales", from, to) }
            BigButton("Cashier summary: cash and Mobile Money", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "cashiers", from, to) }
            BigButton("Stock movements: received, sold, written off", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "movements", from, to) }
            BigButton("Stock on hand now", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "stock", from, to) }
            BigButton("Daily stock sheet: opening and closing by day", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "daily", from, to) }
            BigButton("Flock sheet: birds, deaths, eggs, laying rate", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "flocks", from, to) }
            BigButton("Credit owed by customers", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "credit", from, to) }
            BigButton("Expenditure", secondary = true, enabled = !vm.busy) { vm.downloadReport(ctx, "expenses", from, to) }
            BigButton("Balance: money received minus money spent", enabled = !vm.busy) { vm.downloadReport(ctx, "summary", from, to) }
        }
    }
}
