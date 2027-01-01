package gh.easthoodfarms.app.ui

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.Alignment
import androidx.compose.material3.Checkbox
import androidx.compose.material3.RadioButton
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gh.easthoodfarms.app.data.Sale

private fun statusLabel(status: String) = when (status) {
    "OPEN" -> "Awaiting payment"
    "CREDIT" -> "On credit"
    "PAID" -> "Paid"
    "CANCELLED" -> "Cancelled"
    "PENDING" -> "Pending"
    "SUCCESSFUL" -> "Successful"
    "FAILED" -> "Failed"
    "EXPIRED" -> "Expired"
    "REVERSED" -> "Reversed"
    else -> status
}

// ------------------------------------------------------------------ till

@Composable
fun PosScreen(vm: AppViewModel) {
    val me = vm.me ?: return
    LaunchedEffect(Unit) { vm.loadSales() }

    ScreenScaffold("Point of sale", vm) {
        Text("On shift since ${prettyTime(me.clockInAt)}.")
        BigButton("New sale") { vm.go(Screen.NewSale) }
        BigButton("Clock out", secondary = true, enabled = !vm.busy) { vm.clockOut() }
        BigButton("Credit customers: record a payment", secondary = true) { vm.go(Screen.CreditList) }
        Text("This shift", style = MaterialTheme.typography.titleMedium)
        if (vm.sales.isEmpty()) Text("No sales yet this shift.")
        vm.sales.forEach { s ->
            Card(
                Modifier.fillMaxWidth().clickable(role = androidx.compose.ui.semantics.Role.Button) { vm.go(Screen.SaleDetail(s.id)) }
                    .semantics { contentDescription = "Sale ${s.reference}, GHS ${s.total}, ${statusLabel(s.status)}. Double tap to open." },
            ) {
                Column(Modifier.padding(12.dp)) {
                    Text(s.reference, fontWeight = FontWeight.Bold)
                    Text("GHS ${s.total}  |  ${statusLabel(s.status)}")
                }
            }
        }
        BigButton("Refresh list", secondary = true) { vm.loadSales() }
    }
}

// ------------------------------------------------------------------ new sale

@Composable
fun NewSaleScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadProducts() }
    val quantities = remember { mutableStateOf(mapOf<Long, String>()) }
    var customer by rememberSaveable { mutableStateOf("") }
    var phone by rememberSaveable { mutableStateOf("") }
    var credit by rememberSaveable { mutableStateOf(false) }

    fun cents(text: String): Long? = text.trim().toBigDecimalOrNull()
        ?.multiply(java.math.BigDecimal(100))?.setScale(0, java.math.RoundingMode.HALF_UP)?.toLong()
    val picked = vm.products.filter { (quantities.value[it.id]?.toDoubleOrNull() ?: 0.0) > 0.0 }
    val total = picked.sumOf {
        val q = cents(quantities.value[it.id].orEmpty()) ?: 0L
        val p = cents(it.price) ?: 0L
        (q * p + 50) / 100
    }

    ScreenScaffold("New sale", vm) {
        Text("Choose what the customer is buying. Prices are set by the CEO and only stock the CEO approved is listed.")
        if (vm.products.isEmpty() && !vm.busy) {
            Text("There is nothing in stock to sell right now. Ask your manager to record stock and the CEO to approve it.",
                fontWeight = FontWeight.Bold)
        }
        vm.products.forEach { p ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(p.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text("GHS ${p.price} per ${p.unit}. ${stockQuantity(p.name, p.unit, p.available, p.availableEggs)} in stock.")
                    Field("Quantity of ${p.name} (${p.unit})", quantities.value[p.id].orEmpty(), {
                        quantities.value = quantities.value + (p.id to it)
                    }, KeyboardType.Decimal)
                }
            }
        }
        Text("Total: GHS ${"%d.%02d".format(total / 100, total % 100)}", style = MaterialTheme.typography.titleMedium)
        Row(
            Modifier.fillMaxWidth().selectable(selected = credit, onClick = { credit = !credit }, role = Role.Checkbox)
                .padding(vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(checked = credit, onCheckedChange = null)
            Text("Credit sale: the customer pays later", modifier = Modifier.padding(start = 12.dp))
        }
        Field(if (credit) "Customer name (required)" else "Customer name (optional)", customer, { customer = it })
        Field(if (credit) "Customer phone (required)" else "Customer phone (optional)", phone, { phone = it }, KeyboardType.Phone)
        if (credit) Text("The goods are recorded as owed. You can record the customer's payments later under Credit customers.")
        BigButton(
            if (credit) "Record credit sale" else "Continue to payment",
            enabled = total > 0 && !vm.busy && (!credit || (customer.isNotBlank() && phone.isNotBlank())),
        ) {
            vm.createSale(picked.map { it.id to quantities.value[it.id].orEmpty().trim() }, customer, phone, credit)
        }
    }
}

// ------------------------------------------------------------------ sale and payment

@Composable
fun SaleDetailScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadSale(id) }
    val sale = vm.sale?.takeIf { it.id == id }
    val me = vm.me

    val pendingCode = sale?.pendingPayment?.takeIf { it.method == "MOMO_REFERENCE" }?.code
    // While a code is waiting, keep asking our own server. It learns about the payment from the webhook.
    LaunchedEffect(pendingCode) { if (pendingCode != null) vm.pollWhilePending(id) }

    ScreenScaffold(sale?.reference ?: "Sale", vm) {
        if (sale == null) {
            Text("Loading sale...")
            return@ScreenScaffold
        }
        Text("Status: ${statusLabel(sale.status)}", style = MaterialTheme.typography.titleMedium)
        Section("Items") {
            sale.items.forEach { Text("${it.description}: ${it.quantity} x ${it.unitPrice} = ${it.lineTotal}") }
            KeyValue("Total (GHS)", sale.total)
            KeyValue("Paid (GHS)", sale.paid)
            KeyValue("Still due (GHS)", sale.outstanding)
        }

        if (sale.isOpen) {
            val pending = sale.pendingPayment
            when {
                pending != null && pending.method == "MOMO_REFERENCE" && pending.code != null ->
                    MomoCodePanel(vm, sale, pending.code, pending.amount, pending.expiresAt, me?.policy?.receivingNumber.orEmpty())
                pending != null -> Section("Checking payment") {
                    Text("A Mobile Money transaction ID is being checked with the provider. Refresh in a moment.")
                    BigButton("Refresh", secondary = true) { vm.loadSale(sale.id) }
                }
                else -> PaymentChoices(vm, sale)
            }
        }

        if (sale.isPaid) BigButton("Open receipt") { vm.go(Screen.Receipt(sale.id)) }

        if (sale.payments.isNotEmpty()) {
            Section("Payment attempts") {
                sale.payments.forEach { p ->
                    Column {
                        Text("${p.methodLabel}: GHS ${p.amount} (${statusLabel(p.status)})", fontWeight = FontWeight.Bold)
                        if (p.method == "CASH") Text("Received ${p.amountTendered}, change ${p.changeGiven}")
                        if (p.failureReason.isNotBlank()) Text(p.failureReason)
                    }
                }
            }
        }
    }
}

@Composable
private fun MomoCodePanel(vm: AppViewModel, sale: Sale, code: String, amount: String, expiresAt: String?, number: String) {
    Section("Waiting for Mobile Money payment") {
        Text(
            "Tell the customer: send GHS $amount by MTN MoMo or Telecel Cash to " +
                "${number.ifBlank { "the shop's MoMo number" }}, and type this code as the reference."
        )
        Text(
            code,
            fontSize = 34.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace,
            modifier = Modifier.semantics { contentDescription = "Reference code: " + code.toCharArray().joinToString(", ") },
        )
        Text("Valid until ${prettyTime(expiresAt)}. It works only for this exact amount. This screen updates by itself. Do not hand over goods until it says Paid.")
        BigButton("Check now", secondary = true) { vm.recheckMomo(sale.id) }
        BigButton("Cancel code", secondary = true) { vm.cancelMomo(sale.id) }
    }
}

@Composable
private fun PaymentChoices(vm: AppViewModel, sale: Sale) {
    var tendered by rememberSaveable { mutableStateOf("") }
    var txn by rememberSaveable { mutableStateOf("") }
    val due = sale.outstanding.toDoubleOrNull() ?: 0.0
    val got = tendered.toDoubleOrNull()

    Section("Pay with cash") {
        Field("Amount received (GHS)", tendered, { tendered = it }, KeyboardType.Decimal)
        Text(
            when {
                got == null -> "Change to give: enter the amount received."
                got < due -> "Not enough. Still short by GHS ${"%.2f".format(due - got)}."
                else -> "Change to give: GHS ${"%.2f".format(got - due)}"
            },
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        BigButton("Record cash payment", enabled = got != null && got >= due && !vm.busy) { vm.payCash(sale.id, tendered) }
    }

    Section("Pay with Mobile Money (customer uses a code)") {
        Text("Creates a one-time code for GHS ${sale.outstanding}. The customer sends the money with the code as the reference, and this screen confirms it automatically.")
        BigButton("Get Mobile Money code", enabled = !vm.busy) { vm.startMomoCode(sale.id) }
    }

    Section("Customer already paid by Mobile Money (manual)") {
        Text("Use this when the customer paid without a code. Type the transaction ID from their MoMo message. The system checks it with the provider; typing an ID does not by itself mark anything paid.")
        Field("Transaction ID (digits only)", txn, { txn = it.filter { c -> c.isDigit() } }, KeyboardType.Number)
        BigButton("Verify and record payment", enabled = txn.length >= 6 && !vm.busy) { vm.claimMomo(sale.id, txn) }
    }

    BigButton("Cancel this sale", secondary = true) { vm.cancelSale(sale.id) }
}

// ------------------------------------------------------------------ receipt

@Composable
fun ReceiptScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadSale(id) }
    val sale = vm.sale?.takeIf { it.id == id }
    val ctx = LocalContext.current
    var paper by rememberSaveable { mutableStateOf(ReceiptPaper.A5.name) }
    val selectedPaper = ReceiptPaper.valueOf(paper)

    ScreenScaffold("Receipt", vm) {
        if (sale == null || !sale.isPaid) {
            Text("Receipts are available for paid sales only.")
            return@ScreenScaffold
        }
        val text = buildString {
            appendLine("Eastward Farms receipt")
            appendLine("Sale ${sale.reference}")
            appendLine(prettyTime(sale.completedAt))
            appendLine()
            sale.items.forEach { appendLine("${it.description}: ${it.quantity} x ${it.unitPrice} = ${it.lineTotal}") }
            appendLine("Total GHS ${sale.total}")
            sale.payments.filter { it.status == "SUCCESSFUL" }.forEach {
                append("${it.methodLabel}: GHS ${it.amount}")
                if (it.method == "CASH") append(" (received ${it.amountTendered}, change ${it.changeGiven})")
                appendLine()
            }
        }
        Section("Eastward Farms receipt") {
            Text(text)
        }
        Section("Receipt paper size") {
            Column(Modifier.selectableGroup()) {
                ReceiptPaper.entries.forEach { size ->
                    Row(
                        Modifier.fillMaxWidth()
                            .selectable(selected = size == selectedPaper, onClick = { paper = size.name }, role = Role.RadioButton)
                            .padding(vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        RadioButton(selected = size == selectedPaper, onClick = null)
                        Text(size.label)
                    }
                }
            }
            Text("Select the paper loaded in the printer, then confirm your printer and size in the print dialog.")
        }
        BigButton("Print receipt") {
            try {
                val printText = if (selectedPaper == ReceiptPaper.A4 || selectedPaper == ReceiptPaper.A5) buildString {
                    appendLine("Eastward Farms receipt")
                    appendLine("Sale ${sale.reference}")
                    appendLine(prettyTime(sale.completedAt))
                    appendLine()
                    appendLine("Item / quantity × price\tAmount (GHS)")
                    sale.items.forEach {
                        appendLine(it.description)
                        appendLine("${it.quantity} × ${it.unitPrice}\t${it.lineTotal}")
                    }
                    appendLine()
                    appendLine("Total GHS\t${sale.total}")
                    sale.payments.filter { it.status == "SUCCESSFUL" }.forEach {
                        appendLine("${it.methodLabel}: GHS ${it.amount}")
                        if (it.method == "CASH") appendLine("Received ${it.amountTendered}, change ${it.changeGiven}")
                    }
                } else text
                printSaleReceipt(ctx, sale.reference, printText, selectedPaper)
            } catch (_: Exception) {
                vm.say("Printing could not start. Check that a print service is enabled on this device.")
            }
        }
        BigButton("Share receipt", secondary = true) {
            val send = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
            ctx.startActivity(Intent.createChooser(send, "Share receipt"))
        }
        BigButton("Back to POS", secondary = true) { vm.showPos() }
    }
}
