package gh.easthoodfarms.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import gh.easthoodfarms.app.data.Flock
import gh.easthoodfarms.app.data.FlockRequest
import org.json.JSONObject

// ------------------------------------------------------------------ flocks overview (manager and CEO)

@Composable
fun FlocksScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadFlocks() }
    val isCeo = vm.me?.isCeoLike == true
    val waiting = vm.flockRequests.filter { it.status == "PENDING" }
    val history = vm.flockRequests.filter { it.status != "PENDING" }
    var name by rememberSaveable { mutableStateOf("") }
    var breed by rememberSaveable { mutableStateOf("") }
    var birds by rememberSaveable { mutableStateOf("") }
    var placed by rememberSaveable { mutableStateOf(farmToday().toString()) }

    ScreenScaffold("Birds", vm) {
        Text(
            if (isCeo) "Manage flock placement, bird population and flock history. Approve daily production under Stock: approve and load → Daily Record."
            else "Record the eggs collected and the deaths, culled and sold birds each day. Once the CEO approves it, the bird count changes and the eggs go into stock.",
        )
        if (!isCeo) BigButton("Daily Bird Record") { vm.go(Screen.RecordFlocks) }

        Section("Birds on the farm now") {
            if (vm.flocks.isEmpty() && !vm.busy) Text(if (isCeo) "No flocks yet. Add one below." else "No flocks yet. The CEO adds them.")
            vm.flocks.forEach { f -> FlockLine(vm, f, isCeo) }
            if (vm.flocks.any { it.active }) Text("Total live birds: ${vm.flocks.filter { it.active }.sumOf { it.birds }}", fontWeight = FontWeight.Bold)
        }

        if (isCeo) {
            Section("Add a flock") {
                Field("Name, for example House 1", name, { name = it })
                Field("Breed (optional)", breed, { breed = it })
                Field("Number of birds placed", birds, { birds = it }, KeyboardType.Number)
                Field("Date placed (year-month-day)", placed, { placed = it }, KeyboardType.Ascii)
                BigButton("Add flock", enabled = !vm.busy && name.isNotBlank() && birds.isNotBlank()) {
                    vm.createFlock(name, breed, birds, placed)
                    name = ""; breed = ""; birds = ""
                }
            }
        }

        if (!isCeo) Section("Sent and waiting (${waiting.size})") {
            if (waiting.isEmpty()) Text("Nothing waiting.")
            waiting.forEach { r -> FlockRequestCard(vm, r, isCeo) }
        }
        Section("Recently decided") {
            if (history.isEmpty()) Text("Nothing yet.")
            history.forEach { r ->
                val why = if (r.decisionNote.isNotBlank()) " Reason: ${r.decisionNote}." else ""
                Text("${r.flock}, ${r.recordDate}: ${summary(r)}. ${r.statusLabel}.$why")
            }
        }
        BigButton("Refresh", secondary = true) { vm.loadFlocks() }
    }
}

private fun summary(r: FlockRequest): String =
    "deaths ${r.deaths}, culled ${r.culled}, sold ${r.sold}, added ${r.added}, eggs ${r.eggs.substringBefore('.')}"

@Composable
private fun FlockLine(vm: AppViewModel, f: Flock, isCeo: Boolean) {
    var removing by rememberSaveable(f.id) { mutableStateOf(false) }
    var reason by rememberSaveable(f.id) { mutableStateOf("") }
    if (removing) AlertDialog(onDismissRequest = { removing = false },
        title = { Text("Delete flock ${f.name}") },
        text = { Column { Text("Removes this flock and its records from daily operations and reports. Audit history is kept."); Field("Reason for deleting", reason, { reason = it }) } },
        confirmButton = { BigButton("Confirm delete flock", enabled = reason.isNotBlank() && !vm.busy) { vm.removeFlock(f.id, reason); removing = false } },
        dismissButton = { BigButton("Cancel", secondary = true) { removing = false } })
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${f.name}: ${f.birds} birds" + if (f.active) "" else ". Closed.", fontWeight = FontWeight.Bold)
            Text("Placed ${f.placedDate}." + if (f.breed.isNotBlank()) " Breed: ${f.breed}." else "")
            BigButton("Feed & efficiency", secondary = true) { vm.go(Screen.FlockFeedScreen(f.id)) }
            BigButton("Water & house conditions", secondary = true) { vm.go(Screen.FlockEnvironmentScreen(f.id)) }
            BigButton("Vaccines & health", secondary = true) { vm.go(Screen.FlockHealthScreen(f.id)) }
            BigButton("Weight & growth", secondary = true) { vm.go(Screen.FlockWeightScreen(f.id)) }
            BigButton("Profit", secondary = true) { vm.go(Screen.FlockProfitScreen(f.id)) }
            BigButton("Performance & biosecurity", secondary = true) { vm.go(Screen.FlockInsightsScreen(f.id)) }
            if (isCeo) {
                BigButton(if (f.active) "Close flock ${f.name}" else "Reopen flock ${f.name}", secondary = true, enabled = !vm.busy) {
                    vm.setFlockActive(f.id, !f.active)
                }
                BigButton("Delete flock ${f.name}", secondary = true, enabled = !vm.busy) { reason = ""; removing = true }
            }
        }
    }
}

private fun eggQuantityLabel(value: String): String {
    val n = value.toBigDecimalOrNull()?.toInt() ?: 0
    return "${n / 30} crates ${n % 30} pieces ($n eggs)"
}
@Composable
private fun FlockRecordSummary(r: FlockRequest) {
    fun number(n: Long?) = n?.toString() ?: "Unavailable"
    fun percentage(n: String?) = n?.let { "$it%" } ?: "Not applicable"
    KeyValue("Opening number of birds", number(r.openingBirds))
    if (r.availableBeforeRecord != null && r.availableBeforeRecord != r.openingBirds)
        KeyValue("Birds available before this record", number(r.availableBeforeRecord))
    KeyValue("Mortality", "${r.deaths} birds (${percentage(r.mortalityRate)})")
    KeyValue("Birds sold", r.sold.toString())
    KeyValue("Total eggs picked", eggQuantityLabel(r.eggs))
    KeyValue("Production percentage", percentage(r.productionRate))
    KeyValue("Large eggs picked", eggQuantityLabel(r.eggsLarge))
    KeyValue("Medium eggs picked", eggQuantityLabel(r.eggsMedium))
    KeyValue("Small eggs picked", eggQuantityLabel(r.eggsSmall))
    KeyValue("Cracked eggs", eggQuantityLabel(r.eggsCracked))
    val saleable = listOf(r.eggsLarge, r.eggsMedium, r.eggsSmall).sumOf { it.toBigDecimalOrNull()?.toInt() ?: 0 }
    KeyValue("Saleable eggs (graded)", eggQuantityLabel(saleable.toString()))
    KeyValue(if (r.status == "APPROVED") "Closing number of birds" else "Projected closing number of birds", number(r.closingBirds))
    if ((r.eggs.toBigDecimalOrNull()?.toInt() ?: 0) > saleable + (r.eggsCracked.toBigDecimalOrNull()?.toInt() ?: 0))
        Text("Older record: some eggs have no grade and cannot be added to graded stock automatically.")
}

@Composable
fun FlockApprovalsScreen(vm: AppViewModel) {
    LaunchedEffect(Unit) { vm.loadFlockApprovals() }
    val waiting = vm.flockRequests.filter { it.status == "PENDING" }
    val approved = vm.flockRequests.filter { it.status == "APPROVED" }
    ScreenScaffold("Daily Record", vm) {
        Text("Review the Production Manager’s daily production separately for each batch. Approving updates the bird balance and saleable stock.")
        Section("Waiting for your approval (${waiting.size})") {
            if (waiting.isEmpty()) Text("No daily records waiting for approval.")
            waiting.forEach { r -> androidx.compose.runtime.key(r.id) { FlockRequestCard(vm, r, true) } }
        }
        Section("Current stock balance") {
            vm.products.forEach { p -> Text("${p.name}: ${stockQuantity(p.name, p.unit, p.available, p.availableEggs)}.") }
        }
        Section("Recently approved") {
            if (approved.isEmpty()) Text("No approved records yet.")
            approved.forEach { r ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("${r.flock}, ${r.recordDate}", fontWeight = FontWeight.Bold)
                        FlockRecordSummary(r)
                        if (r.decisionNote.isNotBlank()) Text("Decision note: ${r.decisionNote}")
                        androidx.compose.runtime.key(r.id, r.decidedAt) { ApprovedRecordCorrection(vm, r) }
                    }
                }
            }
        }
        BigButton("Refresh", secondary = true) { vm.loadFlockApprovals() }
    }
}

@Composable
private fun ApprovedRecordCorrection(vm: AppViewModel, r: FlockRequest) {
    var open by rememberSaveable { mutableStateOf(false) }
    var reason by rememberSaveable { mutableStateOf("") }
    var deaths by rememberSaveable { mutableStateOf("") }
    var sold by rememberSaveable { mutableStateOf("") }
    var culled by rememberSaveable { mutableStateOf("") }
    var added by rememberSaveable { mutableStateOf("") }
    var large by rememberSaveable { mutableStateOf("") }
    var medium by rememberSaveable { mutableStateOf("") }
    var small by rememberSaveable { mutableStateOf("") }
    var cracked by rememberSaveable { mutableStateOf("") }
    BigButton(if (open) "Cancel correction" else "Correct approved record", secondary = true, enabled = !vm.busy && r.decidedAt != null) { open = !open }
    if (open) {
        Text("The batch and date stay the same. Enter replacement totals, not extra eggs. Leave a field blank to keep its present count. Use individual eggs (one crate is 30 eggs).")
        Field("Correct mortality", deaths, { deaths = it }, KeyboardType.Number)
        Field("Correct birds sold", sold, { sold = it }, KeyboardType.Number)
        Field("Correct birds culled", culled, { culled = it }, KeyboardType.Number)
        Field("Correct birds added", added, { added = it }, KeyboardType.Number)
        Field("Correct large eggs", large, { large = it }, KeyboardType.Number)
        Field("Correct medium eggs", medium, { medium = it }, KeyboardType.Number)
        Field("Correct small eggs", small, { small = it }, KeyboardType.Number)
        Field("Correct cracked or broken eggs", cracked, { cracked = it }, KeyboardType.Number)
        Field("Reason for correction", reason, { reason = it })
        val fields = listOf("deaths" to deaths, "sold" to sold, "culled" to culled, "added" to added,
            "eggs_large" to large, "eggs_medium" to medium, "eggs_small" to small, "eggs_cracked" to cracked)
        val valid = reason.isNotBlank() && reason.trim().length <= 300 &&
            fields.any { it.second.isNotBlank() } && fields.all { it.second.isBlank() || it.second.trim().matches(Regex("[0-9]{1,7}")) }
        BigButton("Save correction for ${r.flock}", enabled = !vm.busy && valid && r.decidedAt != null) {
            val body = JSONObject().put("correction_reason", reason.trim()).put("expected_decided_at", r.decidedAt)
            fields.forEach { (key, value) -> if (value.isNotBlank()) body.put(key, value.trim()) }
            vm.approveFlock(r.id, body)
        }
    }
}

@Composable
private fun FlockRequestCard(vm: AppViewModel, r: FlockRequest, isCeo: Boolean) {
    var deaths by rememberSaveable(r.id) { mutableStateOf("") }
    var culled by rememberSaveable(r.id) { mutableStateOf("") }
    var sold by rememberSaveable(r.id) { mutableStateOf("") }
    var added by rememberSaveable(r.id) { mutableStateOf("") }
    var eggs by rememberSaveable(r.id) { mutableStateOf("") }
    var large by rememberSaveable(r.id) { mutableStateOf("") }
    var medium by rememberSaveable(r.id) { mutableStateOf("") }
    var small by rememberSaveable(r.id) { mutableStateOf("") }
    var cracked by rememberSaveable(r.id) { mutableStateOf("") }
    val graded = listOf(r.eggsLarge, r.eggsMedium, r.eggsSmall, r.eggsCracked).any { (it.toDoubleOrNull() ?: 0.0) > 0.0 }
    var reason by rememberSaveable(r.id) { mutableStateOf("") }
    var correcting by rememberSaveable(r.id) { mutableStateOf(false) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${r.flock}, ${r.recordDate}", fontWeight = FontWeight.Bold)
            if (isCeo) {
                FlockRecordSummary(r)
                Text("Submitted by ${r.submittedBy}, ${prettyTime(r.submittedAt)}.")
            } else Text("${summary(r)}. By ${r.submittedBy}, ${prettyTime(r.submittedAt)}." + if (r.cause.isNotBlank()) " Cause given: ${r.cause}." else "")
            if (isCeo) {
                BigButton(if (correcting) "Cancel corrections" else "Correct submitted counts", secondary = true) { correcting = !correcting }
                if (correcting) {
                Text("Leave a box empty to accept the submitted count. The summary above shows the original submission.")
                Field("Deaths you counted", deaths, { deaths = it }, KeyboardType.Number)
                Field("Culled you counted", culled, { culled = it }, KeyboardType.Number)
                Field("Birds sold you confirm", sold, { sold = it }, KeyboardType.Number)
                Field("Birds added you confirm", added, { added = it }, KeyboardType.Number)
                if (graded) {
                    Text("Reported grades: large ${r.eggsLarge}, medium ${r.eggsMedium}, small ${r.eggsSmall}, cracked ${r.eggsCracked}. Correct individual eggs, not crates.")
                    Field("Large eggs you confirm", large, { large = it }, KeyboardType.Number)
                    Field("Medium eggs you confirm", medium, { medium = it }, KeyboardType.Number)
                    Field("Small eggs you confirm", small, { small = it }, KeyboardType.Number)
                    Field("Cracked eggs you confirm", cracked, { cracked = it }, KeyboardType.Number)
                } else Field("Eggs collected you confirm", eggs, { eggs = it }, KeyboardType.Number)
                }
                Text("Approving adds the large, medium and small eggs to stock. Cracked eggs are not added.")
                BigButton("Approve record for ${r.flock}", enabled = !vm.busy) {
                    val b = JSONObject()
                    if (correcting) {
                    if (deaths.isNotBlank()) b.put("deaths", deaths.trim())
                    if (culled.isNotBlank()) b.put("culled", culled.trim())
                    if (sold.isNotBlank()) b.put("sold", sold.trim())
                    if (added.isNotBlank()) b.put("added", added.trim())
                    if (eggs.isNotBlank() && !graded) b.put("eggs", eggs.trim())
                    if (graded) listOf("eggs_large" to large, "eggs_medium" to medium, "eggs_small" to small, "eggs_cracked" to cracked)
                        .forEach { (key, value) -> if (value.isNotBlank()) b.put(key, value.trim()) }
                    }
                    vm.approveFlock(r.id, b)
                }
                Field("Reason, if you reject", reason, { reason = it })
                BigButton("Reject record for ${r.flock}", secondary = true, enabled = !vm.busy && reason.isNotBlank()) {
                    vm.rejectFlock(r.id, reason)
                }
            } else {
                Text("Status: ${r.statusLabel}.")
                Field("Reason for deleting pending record", reason, { reason = it })
                BigButton("Withdraw pending record", secondary = true, enabled = !vm.busy && reason.isNotBlank()) { vm.withdrawFlock(r.id, reason) }
            }
        }
    }
}

// ------------------------------------------------------------------ the daily bird record

// Crate and loose egg counts are separate whole numbers.
internal fun crateEggs(crates: String?, pieces: String?): Int? {
    val c = crates.orEmpty().trim()
    val p = pieces.orEmpty().trim()
    val whole = Regex("[0-9]{1,6}")
    if ((c.isNotEmpty() && !whole.matches(c)) || (p.isNotEmpty() && !whole.matches(p))) return null
    val eggs = (c.toIntOrNull() ?: 0) * 30 + (p.toIntOrNull() ?: 0)
    return eggs.takeIf { it <= 999_999 }
}

@Composable
fun RecordFlocksScreen(vm: AppViewModel) {
    val isCeo = vm.me?.isCeoLike == true
    var date by rememberSaveable { mutableStateOf(farmToday().toString()) }
    var note by rememberSaveable(date) { mutableStateOf("") }
    var selectedFlock by rememberSaveable(date) { mutableStateOf(0L) }
    var deaths by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var cause by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var culled by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var sold by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var added by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var egLarge by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var egMedium by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var egSmall by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var egCracked by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var largePieces by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var mediumPieces by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var smallPieces by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    var crackedPieces by remember(date) { mutableStateOf(mapOf<Long, String>()) }
    // The opening count comes from the records. Nobody types it.
    LaunchedEffect(date) { if (Regex("\\d{4}-\\d{2}-\\d{2}").matches(date)) vm.loadFlockDay(date) }

    fun i(t: String?) = t?.trim()?.toIntOrNull() ?: 0
    fun e(c: String?, p: String?) = if (isCeo) c?.trim()?.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO else java.math.BigDecimal(crateEggs(c, p) ?: 0)
    fun eggEntered(c: String?, p: String?) = !c.isNullOrBlank() || (!isCeo && !p.isNullOrBlank())
    fun eggPayload(c: String?, p: String?) = if (isCeo || !eggEntered(c, p)) c.orEmpty() else crateEggs(c, p).toString()
    fun eggsTyped(id: Long) = e(egLarge[id], largePieces[id]) + e(egMedium[id], mediumPieces[id]) + e(egSmall[id], smallPieces[id]) + e(egCracked[id], crackedPieces[id])
    fun birdFields(id: Long) = if (isCeo) listOf(deaths[id], culled[id], sold[id], added[id]) else listOf(deaths[id], sold[id])
    fun eggFields(id: Long) = listOf(egLarge[id] to largePieces[id], egMedium[id] to mediumPieces[id], egSmall[id] to smallPieces[id], egCracked[id] to crackedPieces[id])
    fun hasEntry(id: Long) = birdFields(id).any { !it.isNullOrBlank() } || eggFields(id).any { (c,p) -> eggEntered(c,p) }
    val datedFlocks = if (vm.flockDayDate == date) vm.flockDay else emptyList()
    val shownFlocks = datedFlocks.filter { (isCeo && selectedFlock == 0L) || it.id == selectedFlock }
    val editable = shownFlocks.filter { !it.waiting && !it.recorded }
    val anything = editable.any { hasEntry(it.id) }
    fun closing(f: gh.easthoodfarms.app.data.FlockDay) = f.closing.toLong() + i(added[f.id]) - i(deaths[f.id]) - i(culled[f.id]) - i(sold[f.id])
    val valid = editable.all { f ->
        fun wholeValid(value: String?, limit: Long) = value.isNullOrBlank() ||
            (value.trim().matches(Regex("[0-9]{1,7}")) && (value.trim().toLongOrNull() ?: Long.MAX_VALUE) <= limit)
        birdFields(f.id).all { wholeValid(it, 5_000_000L) } &&
            eggFields(f.id).all { (c,p) -> if (isCeo) wholeValid(c, 999_999L) else crateEggs(c,p) != null } &&
            eggsTyped(f.id) <= java.math.BigDecimal(999_999) && closing(f) >= 0
    }

    ScreenScaffold(if (isCeo) "Daily record" else "Daily Bird Record", vm) {
        Text(
            if (isCeo) "Your entries take effect straight away, and the eggs go into stock."
            else "Choose one batch and enter its birds and egg crates. Submit each batch separately to the General Manager for approval. Opening and available birds are calculated automatically.",
        )
        Field("Date (year-month-day)", date, { date = it }, KeyboardType.Ascii)
        if (vm.flockDayDate != date && !vm.busy && runCatching { java.time.LocalDate.parse(date) }.isSuccess) {
            Text("Flock records have not loaded for this date.")
            BigButton("Reload flocks", secondary = true) { vm.loadFlockDay(date) }
        }
        if (vm.flockDayDate == date && datedFlocks.isEmpty() && !vm.busy) Text("No flocks are available for this date. Ask your General Manager to add flocks.")
        if (datedFlocks.isNotEmpty()) {
            Section("Select flock or batch") {
                ((if (isCeo) listOf(0L to "All flocks") else emptyList()) + datedFlocks.map { it.id to it.name }).forEach { (id, label) ->
                    Row(Modifier.fillMaxWidth().selectable(selectedFlock == id, role = Role.RadioButton, onClick = { selectedFlock = id }),
                        verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = selectedFlock == id, onClick = null)
                        Text(label)
                    }
                }
            }
        }
        if (!isCeo && datedFlocks.isNotEmpty() && selectedFlock == 0L) Text("Select a batch to begin recording.")
        shownFlocks.forEach { f ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(f.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text("Opening birds: ${f.opening}. Available birds: ${f.closing}.")
                    if (f.recorded) {
                        Text("Already approved for this day: deaths ${f.deaths}, culled ${f.culled}, sold ${f.sold}, added ${f.added}; eggs ${f.eggs.substringBefore('.')} (L ${f.eggsLarge.substringBefore('.')}, M ${f.eggsMedium.substringBefore('.')}, S ${f.eggsSmall.substringBefore('.')}, cracked ${f.eggsCracked.substringBefore('.')}).")
                    }
                    if (f.productionRate.isNotBlank()) Text("Production rate that day: ${f.productionRate} percent (eggs per bird). Mortality: ${f.mortality} percent.")
                    if (f.waiting) {
                        Text("A record for this flock is already waiting for the CEO. Open Birds: flocks and records sent to review or withdraw it.")
                    } else if (f.recorded) {
                        Text("This flock's daily record is approved. It cannot be submitted twice. Ask the General Manager if the approved record needs review.")
                    } else {
                    Field("${f.name} deaths", deaths[f.id].orEmpty(), { deaths = deaths + (f.id to it) }, KeyboardType.Number)
                    if (isCeo) {
                        Field("${f.name} cause of death, for example heat or disease (optional)", cause[f.id].orEmpty(), { cause = cause + (f.id to it) })
                        Field("${f.name} culled", culled[f.id].orEmpty(), { culled = culled + (f.id to it) }, KeyboardType.Number)
                    }
                    Field("${f.name} birds sold", sold[f.id].orEmpty(), { sold = sold + (f.id to it) }, KeyboardType.Number)
                    if (isCeo) Field("${f.name} birds added", added[f.id].orEmpty(), { added = added + (f.id to it) }, KeyboardType.Number)
                    Text(if (isCeo) "Eggs collected, by grade — enter individual eggs, not crates. One crate contains 30 eggs. Enter zero if none were collected." else "Enter full crates and loose pieces in separate boxes. One crate has 30 eggs. Leave an unused box blank or enter zero.", fontWeight = FontWeight.Bold)
                    val suffix = if (isCeo) "" else " (crates)"
                    val keyboard = KeyboardType.Number
                    Field("${f.name} large eggs$suffix", egLarge[f.id].orEmpty(), { egLarge = egLarge + (f.id to it) }, keyboard)
                    if (!isCeo) {
                        Field("${f.name} large eggs (pieces)", largePieces[f.id].orEmpty(), { largePieces = largePieces + (f.id to it) }, KeyboardType.Number)
                        if (eggEntered(egLarge[f.id], largePieces[f.id])) crateEggs(egLarge[f.id], largePieces[f.id])?.let { Text("Large eggs: $it individual eggs.") }
                    }
                    Field("${f.name} medium eggs$suffix", egMedium[f.id].orEmpty(), { egMedium = egMedium + (f.id to it) }, keyboard)
                    if (!isCeo) {
                        Field("${f.name} medium eggs (pieces)", mediumPieces[f.id].orEmpty(), { mediumPieces = mediumPieces + (f.id to it) }, KeyboardType.Number)
                        if (eggEntered(egMedium[f.id], mediumPieces[f.id])) crateEggs(egMedium[f.id], mediumPieces[f.id])?.let { Text("Medium eggs: $it individual eggs.") }
                    }
                    Field("${f.name} small eggs$suffix", egSmall[f.id].orEmpty(), { egSmall = egSmall + (f.id to it) }, keyboard)
                    if (!isCeo) {
                        Field("${f.name} small eggs (pieces)", smallPieces[f.id].orEmpty(), { smallPieces = smallPieces + (f.id to it) }, KeyboardType.Number)
                        if (eggEntered(egSmall[f.id], smallPieces[f.id])) crateEggs(egSmall[f.id], smallPieces[f.id])?.let { Text("Small eggs: $it individual eggs.") }
                    }
                    Field("${f.name} cracked or broken eggs$suffix", egCracked[f.id].orEmpty(), { egCracked = egCracked + (f.id to it) }, keyboard)
                    if (!isCeo) {
                        Field("${f.name} cracked or broken eggs (pieces)", crackedPieces[f.id].orEmpty(), { crackedPieces = crackedPieces + (f.id to it) }, KeyboardType.Number)
                        if (eggEntered(egCracked[f.id], crackedPieces[f.id])) crateEggs(egCracked[f.id], crackedPieces[f.id])?.let { Text("Cracked or broken eggs: $it individual eggs.") }
                    }
                    val closing = closing(f)
                    if (valid && eggFields(f.id).any { (c,p) -> eggEntered(c,p) }) {
                        val rate = if (closing > 0) eggsTyped(f.id).multiply(java.math.BigDecimal(100)).divide(java.math.BigDecimal(closing), 1, java.math.RoundingMode.HALF_UP) else null
                        val n = eggsTyped(f.id).toBigInteger()
                        val crate = java.math.BigInteger.valueOf(30)
                        Text("Total eggs: $n; ${n.divide(crate)} full crates and ${n.remainder(crate)} loose eggs." + (if (rate != null) ". Production rate: $rate percent." else ""))
                        if (!isCeo) Text("Saleable eggs: ${n.subtract(e(egCracked[f.id], crackedPieces[f.id]).toBigInteger())}. Cracked and broken eggs count toward production only.")
                    }
                    Text("Closing birds once approved: $closing")
                    }
                }
            }
        }
        if (shownFlocks.isNotEmpty() && editable.isEmpty()) Text("All selected flocks already have a record for this date. Choose another date or flock.")
        if (!valid) Text(if (isCeo) "Enter valid whole numbers. Deaths, culled and sold birds cannot exceed available birds plus additions." else "Enter whole, nonnegative counts of crates, pieces and birds. Deaths and sold birds cannot exceed available birds.", color = MaterialTheme.colorScheme.error)
        if (isCeo) {
            Field("Note (optional)", note, { note = it })
            Text(if (selectedFlock == 0L) "Submit all filled, unrecorded flock records. Blank and already recorded flocks are skipped." else "Submit only the selected flock’s record.")
        }
        BigButton(if (isCeo) "Save bird record" else "Send to General Manager for approval", enabled = !vm.busy && anything && valid && runCatching { java.time.LocalDate.parse(date) }.isSuccess) {
            val lines = editable.filter {
                hasEntry(it.id)
            }.map {
                JSONObject().put("flock_id", it.id).put("deaths", deaths[it.id].orEmpty()).put("cause", cause[it.id].orEmpty())
                    .put("culled", culled[it.id].orEmpty()).put("sold", sold[it.id].orEmpty()).put("added", added[it.id].orEmpty())
                    .put("eggs_large", eggPayload(egLarge[it.id], largePieces[it.id])).put("eggs_medium", eggPayload(egMedium[it.id], mediumPieces[it.id]))
                    .put("eggs_small", eggPayload(egSmall[it.id], smallPieces[it.id])).put("eggs_cracked", eggPayload(egCracked[it.id], crackedPieces[it.id]))
            }
            vm.submitFlockRecord(date, note, lines)
        }
    }
}

@Composable
fun FlockFeedScreen(vm: AppViewModel, id: Long) {
    var kg by rememberSaveable { mutableStateOf("") }
    var cost by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(farmToday().toString()) }
    var note by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(id) { vm.loadFlockFeed(id) }
    val f = vm.flockFeed

    ScreenScaffold("Feed", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text("Feed given to ${f.flockName}, and how well it is turned into eggs. The production manager records feed; no approval needed.")
        Section("Efficiency so far") {
            KeyValue("Total feed (kg)", f.totalKg)
            KeyValue("Total feed cost (GHS)", f.totalCost)
            KeyValue("Birds on hand", f.birds.toString())
            KeyValue("Feed per bird (kg)", f.kgPerBird.ifBlank { "—" })
            KeyValue("Total eggs collected", f.eggsCount.ifBlank { "—" })
            KeyValue("Feed per crate of eggs (kg)", f.kgPerCrate.ifBlank { "not enough egg records yet" })
            KeyValue("Feed per kg of weight gain", f.kgPerKgGain.ifBlank { "needs weight records" })
            Text("One crate contains 30 eggs. Feed per crate of eggs is the feed-conversion ratio for layers; feed per kg of gain is the one for broilers. Lower is better.")
        }
        Section("Record feed given") {
            Field("Feed given (kg)", kg, { kg = it }, KeyboardType.Decimal)
            Field("Cost (GHS, optional)", cost, { cost = it }, KeyboardType.Decimal)
            Field("Date (year-month-day)", date, { date = it })
            Field("Note (optional), for example the feed type", note, { note = it })
            BigButton("Record feed", enabled = !vm.busy && kg.isNotBlank()) {
                vm.recordFeed(id, kg, cost, date, note); kg = ""; cost = ""; note = ""
            }
        }
        Section("Recent feed") {
            if (f.entries.isEmpty()) Text("No feed recorded yet.")
            f.entries.forEach { e ->
                Text("${e.recordDate}: ${e.kg} kg" + (if (e.cost != "0.00") ", GHS ${e.cost}" else "") + if (e.note.isNotBlank()) " — ${e.note}" else "")
            }
        }
    }
}

@Composable
fun FlockEnvironmentScreen(vm: AppViewModel, id: Long) {
    var water by rememberSaveable(id) { mutableStateOf("") }
    var temperature by rememberSaveable(id) { mutableStateOf("") }
    var humidity by rememberSaveable(id) { mutableStateOf("") }
    var date by rememberSaveable(id) { mutableStateOf(farmToday().toString()) }
    var note by rememberSaveable(id) { mutableStateOf("") }
    LaunchedEffect(id) { vm.loadFlockEnvironment(id) }
    val f = vm.flockEnvironment?.takeIf { it.flockId == id }
    ScreenScaffold("Water & house conditions", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text(f.flockName)
        Text("Record the full day's water consumption once per flock. Enter temperature and humidity if measured.")
        Section("Daily observation") {
            Field("Date (year-month-day)", date, { date = it })
            Field("Water consumed (litres)", water, { water = it }, KeyboardType.Decimal)
            Field("Temperature (°C, optional)", temperature, { temperature = it }, KeyboardType.Decimal)
            Field("Relative humidity (percent, optional)", humidity, { humidity = it }, KeyboardType.Decimal)
            Field("Note (optional)", note, { note = it })
            BigButton("Save observation", enabled = !vm.busy && water.isNotBlank()) {
                vm.recordEnvironment(id, JSONObject().put("record_date", date).put("water_l", water)
                    .put("temperature_c", temperature).put("humidity_pct", humidity).put("note", note)) {
                    water = ""; temperature = ""; humidity = ""; note = ""
                }
            }
        }
        Section("Recent daily observations") {
            if (f.entries.isEmpty()) Text("No observations recorded yet.")
            f.entries.forEach { e ->
                Text(e.date + ": " + e.water + " litres" +
                    (if (e.mlPerBird.isNotBlank()) ", ${e.mlPerBird} ml per closing bird" else "") +
                    (if (e.temperature.isNotBlank()) ", ${e.temperature} °C" else "") +
                    (if (e.humidity.isNotBlank()) ", ${e.humidity}% humidity" else "") +
                    (if (e.note.isNotBlank()) " — ${e.note}" else ""))
            }
        }
    }
}

@Composable
fun FlockHealthScreen(vm: AppViewModel, id: Long) {
    var kind by rememberSaveable { mutableStateOf("VACCINE") }
    var name by rememberSaveable { mutableStateOf("") }
    var cost by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(farmToday().toString()) }
    var nextDue by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(id) { vm.loadFlockHealth(id) }
    val f = vm.flockHealth
    val kinds = listOf("VACCINE" to "Vaccine", "TREATMENT" to "Treatment / medicine", "CHECK" to "Check-up", "OTHER" to "Other")
    fun label(k: String) = kinds.firstOrNull { it.first == k }?.second ?: k

    ScreenScaffold("Vaccines & health", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text("Vaccinations, treatments and health checks for ${f.flockName}. Set a next-due date for a vaccine and it is flagged when due.")
        Section("Record a vaccine or treatment") {
            kinds.forEach { (value, lab) ->
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()
                    .selectable(selected = kind == value, role = Role.RadioButton) { kind = value }.padding(vertical = 2.dp)) {
                    RadioButton(selected = kind == value, onClick = null)
                    Text(lab, modifier = Modifier.padding(start = 8.dp))
                }
            }
            Field("Name (vaccine or medicine)", name, { name = it })
            Field("Cost (GHS, optional)", cost, { cost = it }, KeyboardType.Decimal)
            Field("Date (year-month-day)", date, { date = it })
            Field("Next due (year-month-day, optional)", nextDue, { nextDue = it })
            Field("Note (optional)", note, { note = it })
            val ready = (kind != "VACCINE" && kind != "TREATMENT") || name.isNotBlank()
            BigButton("Save record", enabled = !vm.busy && ready) {
                vm.recordHealth(id, kind, name, cost, date, nextDue, note); name = ""; cost = ""; nextDue = ""; note = ""
            }
        }
        Section("History") {
            if (f.events.isEmpty()) Text("Nothing recorded yet.")
            f.events.forEach { e ->
                Text("${e.recordDate}: ${label(e.kind)}" + (if (e.name.isNotBlank()) " — ${e.name}" else "") +
                    (if (e.cost != "0.00") ", GHS ${e.cost}" else "") +
                    (if (e.nextDue.isNotBlank()) ". Next due ${e.nextDue}" + (if (e.dueSoon) " (due now)" else "") else "") +
                    (if (e.note.isNotBlank()) ". ${e.note}" else ""))
            }
        }
    }
}

@Composable
fun FlockWeightScreen(vm: AppViewModel, id: Long) {
    var grams by rememberSaveable { mutableStateOf("") }
    var sample by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(farmToday().toString()) }
    var note by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(id) { vm.loadFlockWeight(id) }
    val f = vm.flockWeight

    ScreenScaffold("Weight & growth", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text("Average bird weight over time for ${f.flockName}. Record the average of a few weighed birds; the growth is worked out for you.")
        Section("Growth so far") {
            KeyValue("Latest average (kg)", f.latestKg.ifBlank { "—" })
            KeyValue("First record (kg)", f.firstKg.ifBlank { "—" })
            KeyValue("Total gain (kg)", f.gainKg.ifBlank { "—" })
            KeyValue("Daily gain (g/day)", f.dailyGainG.ifBlank { "needs two records" })
        }
        Section("Record a weighing") {
            Field("Average weight (grams)", grams, { grams = it }, KeyboardType.Number)
            Field("Birds weighed (optional)", sample, { sample = it }, KeyboardType.Number)
            Field("Date (year-month-day)", date, { date = it })
            Field("Note (optional)", note, { note = it })
            BigButton("Record weight", enabled = !vm.busy && grams.isNotBlank()) {
                vm.recordWeight(id, grams, sample, date, note); grams = ""; sample = ""; note = ""
            }
        }
        Section("Recent weighings") {
            if (f.entries.isEmpty()) Text("No weights recorded yet.")
            f.entries.forEach { e ->
                Text("${e.recordDate}: ${e.kg} kg" + (if (e.sample > 1) " (${e.sample} birds)" else "") + if (e.note.isNotBlank()) " — ${e.note}" else "")
            }
        }
    }
}

@Composable
fun FlockProfitScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadFlockProfit(id) }
    val f = vm.flockProfit

    ScreenScaffold("Profit", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text("Estimated production value for ${f.flockName}, not cash received. Sellable eggs valued at the price per 30 eggs, plus birds sold, less recorded feed and health costs. Cracked eggs are excluded.")
        Section("Money in") {
            KeyValue("Eggs collected", f.eggsCount.ifBlank { "—" })
            KeyValue("Cracked eggs (not valued)", f.crackedEggs.ifBlank { "—" })
            KeyValue("Sellable eggs (${f.sellableEggs}, about ${f.eggsCrates} crates at GHS ${f.eggPrice} per crate)", "GHS ${f.eggRevenue}")
            KeyValue("Birds sold (${f.birdsSold} x GHS ${f.birdPrice})", "GHS ${f.birdRevenue}")
            KeyValue("Total money in", "GHS ${f.revenue}")
        }
        Section("Money out") {
            KeyValue("Feed cost", "GHS ${f.feedCost}")
            KeyValue("Health cost", "GHS ${f.healthCost}")
            KeyValue("Total money out", "GHS ${f.costs}")
        }
        Text("Profit so far: GHS ${f.profit}", fontWeight = FontWeight.Bold)
        if (f.ungradedRecords > 0) Text("Some older records have no complete grade breakdown. Check the original counts before relying on this estimate.")
        if (f.eggPrice == "0.00" && f.birdPrice == "0.00") {
            Text("Set flock profit valuation prices under Products and prices so the money-in figures are filled in.")
        }
    }
}

@Composable
fun FlockPricesScreen(vm: AppViewModel) {
    var egg by rememberSaveable { mutableStateOf("") }
    var bird by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { vm.loadFlockPrices() }
    val p = vm.flockPrices

    ScreenScaffold("Egg & bird prices", vm) {
        if (p == null) { Text("Loading..."); return@ScreenScaffold }
        Section("Where things stand") {
            Text("Egg crate price (30 eggs): GHS ${p.eggCratePrice}")
            Text("Bird price: GHS ${p.birdPrice}")
        }
        Section("Change the prices") {
            Text("These are valuation prices for estimated flock profit, not selling prices. Leave a box empty to keep what is saved.")
            Field("Egg crate price (GHS)", egg, { egg = it }, KeyboardType.Decimal)
            Field("Bird price (GHS)", bird, { bird = it }, KeyboardType.Decimal)
            BigButton("Save", enabled = !vm.busy && (egg.isNotBlank() || bird.isNotBlank())) {
                vm.saveFlockPrices(egg, bird); egg = ""; bird = ""
            }
        }
    }
}
