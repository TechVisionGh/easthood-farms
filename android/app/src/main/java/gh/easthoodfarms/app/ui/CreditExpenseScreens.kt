package gh.easthoodfarms.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Card
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

// ------------------------------------------------------------------ credit customers

@Composable
fun CreditListScreen(vm: AppViewModel) {
    var search by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.loadCredit() }
    val total = vm.creditSales.sumOf { (it.outstanding.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO) }
    val overdue = vm.creditSales.count { it.overdue }
    val isCeo = vm.me?.isCeoLike == true
    val notCashier = vm.me?.isCashier != true
    val sum = vm.creditSummary

    ScreenScaffold("Credit customers", vm) {
        Text("Customers who took goods and still owe money. Open one to record a payment.")
        if (isCeo) BigButton("Credit limit & overdue settings", secondary = true, enabled = !vm.busy) {
            vm.go(Screen.CreditSettingsScreen)
        }
        if (notCashier && sum != null && sum.customers.isNotEmpty()) {
            Section("Who still owes") {
                Text("Total owed: GHS ${sum.totalOutstanding}" +
                    if (sum.overdueCount > 0) "  —  ${sum.overdueCount} overdue (older than ${sum.overdueDays} days)" else "",
                    fontWeight = FontWeight.Bold)
                sum.customers.forEach { c ->
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp)) {
                            Text(c.name, fontWeight = FontWeight.Bold)
                            Text("Owes GHS ${c.outstanding} across ${c.sales} sale(s)" +
                                if (c.overdue) "  —  overdue, oldest ${c.oldestDays} days" else "")
                            Text(c.phone)
                        }
                    }
                }
            }
        }
        Field("Search by name, phone or sale number", search, { search = it })
        BigButton("Search", secondary = true, enabled = !vm.busy) { vm.loadCredit(search) }
        Text("Total owed: GHS ${total.setScale(2, java.math.RoundingMode.HALF_UP).toPlainString()} across ${vm.creditSales.size} sale(s)" +
            if (overdue > 0) ", $overdue overdue" else ".",
            fontWeight = FontWeight.Bold)
        if (vm.creditSales.isEmpty() && !vm.busy) Text("Nobody owes money right now.")
        vm.creditSales.forEach { s ->
            Card(
                Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) { vm.go(Screen.CreditDetail(s.id)) }
                    .semantics { contentDescription = "${s.customerName} owes GHS ${s.outstanding} on sale ${s.reference}. Double tap to open." },
            ) {
                Column(Modifier.padding(12.dp)) {
                    Text(s.customerName, fontWeight = FontWeight.Bold)
                    Text("Owes GHS ${s.outstanding} of GHS ${s.total}" + if (s.overdue) "  —  overdue (${s.ageDays} days)" else "")
                    Text("${s.customerPhone}  |  ${s.reference}  |  ${prettyTime(s.createdAt)}")
                }
            }
        }
    }
}

@Composable
fun CreditSettingsScreen(vm: AppViewModel) {
    var limit by rememberSaveable { mutableStateOf("") }
    var days by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.loadCreditSettings() }
    val c = vm.creditSettings

    ScreenScaffold("Credit limits", vm) {
        if (c == null) { Text("Loading..."); return@ScreenScaffold }
        Section("Where things stand") {
            Text(if (c.limit > 0) "Credit limit per customer: GHS ${c.limit}" else "Credit limit per customer: no limit")
            Text("A balance counts as overdue after ${c.overdueDays} days.")
        }
        Section("Change the limits") {
            Text("These apply to new credit sales, for every cashier. A new credit sale is refused when it would push a customer over the limit. Leave a box empty to keep what is saved.")
            Field("Credit limit per customer (GHS, 0 for no limit)", limit, { limit = it }, keyboard = KeyboardType.Number)
            Field("Overdue after (days)", days, { days = it }, keyboard = KeyboardType.Number)
            BigButton("Save", enabled = !vm.busy && (limit.isNotBlank() || days.isNotBlank())) {
                vm.saveCreditSettings(limit, days); limit = ""; days = ""
            }
        }
    }
}

@Composable
fun CreditDetailScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadCreditSale(id) }
    val sale = vm.sale?.takeIf { it.id == id }
    val isCashier = vm.me?.role == "CASHIER"
    var amount by rememberSaveable { mutableStateOf("") }
    var txn by rememberSaveable { mutableStateOf("") }
    var momoAmount by rememberSaveable { mutableStateOf("") }

    ScreenScaffold(sale?.customerName?.ifBlank { null } ?: "Credit sale", vm) {
        if (sale == null) { Text("Loading..."); return@ScreenScaffold }
        Text(if (sale.isPaid) "Fully paid" else "Still owed: GHS ${sale.outstanding}", style = androidx.compose.material3.MaterialTheme.typography.titleMedium)
        Section("Customer") {
            Text("${sale.customerName}, ${sale.customerPhone}")
            Text("Sale ${sale.reference}, ${prettyTime(sale.createdAt)}")
        }
        Section("Goods taken") {
            sale.items.forEach { Text("${it.description}: ${it.quantity} x ${it.unitPrice} = ${it.lineTotal}") }
            KeyValue("Total (GHS)", sale.total)
            KeyValue("Paid so far (GHS)", sale.paid)
            KeyValue("Still owed (GHS)", sale.outstanding)
        }
        if (sale.onCredit && isCashier) {
            val owed = sale.outstanding.toDoubleOrNull() ?: 0.0
            val got = amount.toDoubleOrNull()
            Section("Customer pays cash") {
                Field("Amount received (GHS)", amount, { amount = it }, KeyboardType.Decimal)
                BigButton("Record cash payment", enabled = !vm.busy && got != null && got > 0 && got <= owed + 0.0001) {
                    vm.creditCash(sale.id, amount); amount = ""
                }
                if (got != null && got > owed) Text("That is more than the GHS ${sale.outstanding} owed.")
            }
            Section("Customer pays by Mobile Money") {
                Text("Type the transaction ID from their MoMo message and the amount they sent. The system checks it with the provider first.")
                Field("Transaction ID (digits only)", txn, { txn = it.filter { c -> c.isDigit() } }, KeyboardType.Number)
                Field("Amount they sent (GHS)", momoAmount, { momoAmount = it }, KeyboardType.Decimal)
                BigButton("Verify and record", enabled = !vm.busy && txn.length >= 6 && (momoAmount.toDoubleOrNull() ?: 0.0) > 0) {
                    vm.creditMomo(sale.id, txn, momoAmount); txn = ""; momoAmount = ""
                }
            }
        }
        if (sale.payments.isNotEmpty()) {
            Section("Payments received") {
                sale.payments.filter { it.status == "SUCCESSFUL" }.forEach {
                    Text("${it.methodLabel}: GHS ${it.amount}")
                }
            }
        }
    }
}

// ------------------------------------------------------------------ expenditure

@Composable
fun ExpensesScreen(vm: AppViewModel) {
    val isCeo = vm.me?.isCeoLike == true
    val today = java.time.LocalDate.now()
    var from by rememberSaveable { mutableStateOf(today.withDayOfMonth(1).toString()) }
    var to by rememberSaveable { mutableStateOf(today.toString()) }
    var voiding by rememberSaveable { mutableStateOf<Long?>(null) }
    var reason by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.loadExpenses(from, to) }
    val total = vm.expenses.filter { !it.voided }.sumOf { it.amount.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO }

    ScreenScaffold("Expenditure", vm) {
        Text(if (isCeo) "Everything the managers have recorded. You can void an entry that looks wrong; it stays in the records."
             else "Money spent on the farm. The CEO can see everything you record.")
        BigButton("Record an expense") { vm.go(Screen.AddExpense) }
        Section("Dates (year-month-day)") {
            Field("From", from, { from = it }, KeyboardType.Ascii)
            Field("To", to, { to = it }, KeyboardType.Ascii)
            BigButton("Show", secondary = true, enabled = !vm.busy) { vm.loadExpenses(from, to) }
        }
        Text("Total spent in this period: GHS ${total.setScale(2, java.math.RoundingMode.HALF_UP).toPlainString()}", fontWeight = FontWeight.Bold)
        if (vm.expenses.isEmpty() && !vm.busy) Text("No expenses in this period.")
        vm.expenses.forEach { e ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val title = e.category + if (e.item.isNotBlank()) ": ${e.item}" else ""
                    Text("$title, GHS ${e.amount}" + if (e.voided) " (VOIDED)" else "", fontWeight = FontWeight.Bold)
                    Text("${e.date}. Recorded by ${e.recordedBy}." + (if (e.payee.isNotBlank()) " Paid to ${e.payee}." else "") +
                        (e.quantity?.let { " Quantity $it." } ?: "") + (if (e.description.isNotBlank()) " ${e.description}" else ""))
                    if (e.voided) Text("Reason: ${e.voidReason}")
                    if (isCeo && !e.voided) {
                        if (voiding == e.id) {
                            Field("Reason for voiding", reason, { reason = it })
                            BigButton("Confirm void", danger = true, enabled = !vm.busy && reason.isNotBlank()) {
                                vm.voidExpense(e.id, reason, from, to); voiding = null; reason = ""
                            }
                        } else BigButton("Void this entry", secondary = true) { voiding = e.id; reason = "" }
                    }
                }
            }
        }
    }
}

@Composable
fun AddExpenseScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadExpenseOptions() }
    val opts = vm.expenseOptions
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
    var category by rememberSaveable { mutableStateOf("") }
    var item by rememberSaveable { mutableStateOf("") }
    var amount by rememberSaveable { mutableStateOf("") }
    var quantity by rememberSaveable { mutableStateOf("") }
    var payee by rememberSaveable { mutableStateOf("") }
    var description by rememberSaveable { mutableStateOf("") }

    ScreenScaffold("Record an expense", vm) {
        Field("Date (year-month-day)", date, { date = it }, KeyboardType.Ascii)
        Section("Category") {
            Column(Modifier.selectableGroup()) {
                opts?.categories?.forEach { c ->
                    Row(
                        Modifier.fillMaxWidth().selectable(selected = category == c, onClick = { category = c; item = "" }, role = Role.RadioButton)
                            .padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = category == c, onClick = null)
                        Text(c, modifier = Modifier.padding(start = 12.dp))
                    }
                }
            }
        }
        if (category == "Feed" && opts != null) {
            Section("What was bought?") {
                Column(Modifier.selectableGroup()) {
                    opts.feedItems.forEach { f ->
                        Row(
                            Modifier.fillMaxWidth().selectable(selected = item == f, onClick = { item = f }, role = Role.RadioButton)
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = item == f, onClick = null)
                            Text(f, modifier = Modifier.padding(start = 12.dp))
                        }
                    }
                }
            }
        } else if (category.isNotBlank()) {
            Field("Item (optional)", item, { item = it })
        }
        Field("Amount spent (GHS)", amount, { amount = it }, KeyboardType.Decimal)
        Field("Quantity bought (optional)", quantity, { quantity = it }, KeyboardType.Decimal)
        Field(if (category == "Salary") "Name of person paid (required)" else "Paid to (optional)", payee, { payee = it })
        Field("Note (optional)", description, { description = it })
        BigButton(
            "Save expense",
            enabled = !vm.busy && category.isNotBlank() && (amount.toDoubleOrNull() ?: 0.0) > 0 && (category != "Salary" || payee.isNotBlank()),
        ) { vm.recordExpense(date, category, item, amount, quantity, payee, description) }
    }
}
