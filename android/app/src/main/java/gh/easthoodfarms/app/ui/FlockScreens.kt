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
    var placed by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }

    ScreenScaffold("Birds", vm) {
        Text(
            if (isCeo) "You place each flock and approve every daily count. Managers cannot change the number of birds without your approval."
            else "Record the eggs collected and the deaths, culled and sold birds each day. Once the CEO approves it, the bird count changes and the eggs go into stock.",
        )
        BigButton(if (isCeo) "Daily record: eggs, deaths and birds" else "Daily record: send to the CEO") { vm.go(Screen.RecordFlocks) }
        if (isCeo) BigButton("Set egg & bird prices (for profit)", secondary = true) { vm.go(Screen.FlockPricesScreen) }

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

        Section(if (isCeo) "Waiting for your approval (${waiting.size})" else "Sent and waiting (${waiting.size})") {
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
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${r.flock}, ${r.recordDate}", fontWeight = FontWeight.Bold)
            Text("${summary(r)}. By ${r.submittedBy}, ${prettyTime(r.submittedAt)}." + if (r.cause.isNotBlank()) " Cause given: ${r.cause}." else "")
            if (isCeo) {
                Text("Leave a box empty to accept what the manager sent. Type a number only to correct it.")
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
                Text("Approving adds the large, medium and small eggs to stock. Cracked eggs are not added.")
                BigButton("Approve record for ${r.flock}", enabled = !vm.busy) {
                    val b = JSONObject()
                    if (deaths.isNotBlank()) b.put("deaths", deaths.trim())
                    if (culled.isNotBlank()) b.put("culled", culled.trim())
                    if (sold.isNotBlank()) b.put("sold", sold.trim())
                    if (added.isNotBlank()) b.put("added", added.trim())
                    if (eggs.isNotBlank() && !graded) b.put("eggs", eggs.trim())
                    if (graded) listOf("eggs_large" to large, "eggs_medium" to medium, "eggs_small" to small, "eggs_cracked" to cracked)
                        .forEach { (key, value) -> if (value.isNotBlank()) b.put(key, value.trim()) }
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

@Composable
fun RecordFlocksScreen(vm: AppViewModel) {
    val isCeo = vm.me?.isCeoLike == true
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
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
    // The opening count comes from the records. Nobody types it.
    LaunchedEffect(date) { if (Regex("\\d{4}-\\d{2}-\\d{2}").matches(date)) vm.loadFlockDay(date) }

    fun i(t: String?) = t?.trim()?.toIntOrNull() ?: 0
    fun e(t: String?) = t?.trim()?.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO
    fun eggsTyped(id: Long) = e(egLarge[id]) + e(egMedium[id]) + e(egSmall[id]) + e(egCracked[id])
    fun numericFields(id: Long) = listOf(deaths[id], culled[id], sold[id], added[id], egLarge[id], egMedium[id], egSmall[id], egCracked[id])
    fun hasEntry(id: Long) = numericFields(id).any { !it.isNullOrBlank() }
    val datedFlocks = if (vm.flockDayDate == date) vm.flockDay else emptyList()
    val shownFlocks = datedFlocks.filter { selectedFlock == 0L || it.id == selectedFlock }
    val editable = shownFlocks.filter { !it.waiting && !it.recorded }
    val anything = editable.any { hasEntry(it.id) }
    fun closing(f: gh.easthoodfarms.app.data.FlockDay) = f.closing.toLong() + i(added[f.id]) - i(deaths[f.id]) - i(culled[f.id]) - i(sold[f.id])
    val valid = editable.all { f ->
        val values = numericFields(f.id)
        values.withIndex().all { (index, value) ->
            value.isNullOrBlank() || (value.trim().matches(Regex("[0-9]{1,7}")) &&
                (value.trim().toLongOrNull() ?: Long.MAX_VALUE) <= if (index < 4) 5_000_000L else 999_999L)
        } && eggsTyped(f.id) <= java.math.BigDecimal(999_999) && closing(f) >= 0
    }

    ScreenScaffold("Daily record", vm) {
        Text(
            if (isCeo) "Your entries take effect straight away, and the eggs go into stock."
            else "Enter the eggs collected and what happened to the birds on the day. The opening number of birds fills in by itself. Once the CEO approves, the bird count changes and the eggs go into stock.",
        )
        Field("Date (year-month-day)", date, { date = it }, KeyboardType.Ascii)
        if (vm.flockDayDate != date && !vm.busy && runCatching { java.time.LocalDate.parse(date) }.isSuccess) {
            Text("Flock records have not loaded for this date.")
            BigButton("Reload flocks", secondary = true) { vm.loadFlockDay(date) }
        }
        if (vm.flockDayDate == date && datedFlocks.isEmpty() && !vm.busy) Text("No flocks are available for this date. Ask your General Manager to add flocks.")
        if (datedFlocks.isNotEmpty()) {
            Section("Select flock or batch") {
                (listOf(0L to "All flocks") + datedFlocks.map { it.id to it.name }).forEach { (id, label) ->
                    Row(Modifier.fillMaxWidth().selectable(selectedFlock == id, role = Role.RadioButton, onClick = { selectedFlock = id }),
                        verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = selectedFlock == id, onClick = null)
                        Text(label)
                    }
                }
            }
        }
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
                    Field("${f.name} cause of death, for example heat or disease (optional)", cause[f.id].orEmpty(), { cause = cause + (f.id to it) })
                    Field("${f.name} culled", culled[f.id].orEmpty(), { culled = culled + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} birds sold", sold[f.id].orEmpty(), { sold = sold + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} birds added", added[f.id].orEmpty(), { added = added + (f.id to it) }, KeyboardType.Number)
                    Text("Eggs collected, by grade — enter individual eggs, not crates. One crate contains 30 eggs. Enter zero if none were collected.", fontWeight = FontWeight.Bold)
                    Field("${f.name} large eggs", egLarge[f.id].orEmpty(), { egLarge = egLarge + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} medium eggs", egMedium[f.id].orEmpty(), { egMedium = egMedium + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} small eggs", egSmall[f.id].orEmpty(), { egSmall = egSmall + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} cracked or broken eggs", egCracked[f.id].orEmpty(), { egCracked = egCracked + (f.id to it) }, KeyboardType.Number)
                    val closing = closing(f)
                    if (valid && listOf(egLarge[f.id], egMedium[f.id], egSmall[f.id], egCracked[f.id]).any { !it.isNullOrBlank() }) {
                        val rate = if (closing > 0) eggsTyped(f.id).multiply(java.math.BigDecimal(100)).divide(java.math.BigDecimal(closing), 1, java.math.RoundingMode.HALF_UP) else null
                        val n = eggsTyped(f.id).toBigInteger()
                        val crate = java.math.BigInteger.valueOf(30)
                        Text("Total eggs: $n; ${n.divide(crate)} full crates and ${n.remainder(crate)} loose eggs." + (if (rate != null) ". Production rate: $rate percent." else ""))
                    }
                    Text("Closing birds once approved: $closing")
                    }
                }
            }
        }
        if (shownFlocks.isNotEmpty() && editable.isEmpty()) Text("All selected flocks already have a record for this date. Choose another date or flock.")
        if (!valid) Text("Enter valid whole numbers. Deaths, culled and sold birds cannot exceed available birds plus additions.", color = MaterialTheme.colorScheme.error)
        Field("Note (optional)", note, { note = it })
        Text(if (selectedFlock == 0L) "Submit all filled, unrecorded flock records. Blank and already recorded flocks are skipped." else "Submit only the selected flock’s record.")
        BigButton(if (isCeo) "Save bird record" else "Send to the CEO for approval", enabled = !vm.busy && anything && valid && runCatching { java.time.LocalDate.parse(date) }.isSuccess) {
            val lines = editable.filter {
                hasEntry(it.id)
            }.map {
                JSONObject().put("flock_id", it.id).put("deaths", deaths[it.id].orEmpty()).put("cause", cause[it.id].orEmpty())
                    .put("culled", culled[it.id].orEmpty()).put("sold", sold[it.id].orEmpty()).put("added", added[it.id].orEmpty())
                    .put("eggs_large", egLarge[it.id].orEmpty()).put("eggs_medium", egMedium[it.id].orEmpty())
                    .put("eggs_small", egSmall[it.id].orEmpty()).put("eggs_cracked", egCracked[it.id].orEmpty())
            }
            vm.submitFlockRecord(date, note, lines)
        }
    }
}

@Composable
fun FlockFeedScreen(vm: AppViewModel, id: Long) {
    var kg by rememberSaveable { mutableStateOf("") }
    var cost by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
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
    var date by rememberSaveable(id) { mutableStateOf(java.time.LocalDate.now().toString()) }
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
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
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
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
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
            Text("Set the egg and bird prices on the Birds page so the money-in figures are filled in.")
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
            Text("These value the eggs produced and the birds sold when working out each flock's profit. Leave a box empty to keep what is saved.")
            Field("Egg crate price (GHS)", egg, { egg = it }, KeyboardType.Decimal)
            Field("Bird price (GHS)", bird, { bird = it }, KeyboardType.Decimal)
            BigButton("Save", enabled = !vm.busy && (egg.isNotBlank() || bird.isNotBlank())) {
                vm.saveFlockPrices(egg, bird); egg = ""; bird = ""
            }
        }
    }
}
