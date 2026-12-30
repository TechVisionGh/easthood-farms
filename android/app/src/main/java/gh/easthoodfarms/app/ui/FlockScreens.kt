package gh.easthoodfarms.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
            else "Record deaths, culled and sold birds and eggs collected each day. The CEO approves it before the bird count changes.",
        )
        BigButton(if (isCeo) "Daily bird record" else "Daily bird record: send to the CEO") { vm.go(Screen.RecordFlocks) }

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
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("${f.name}: ${f.birds} birds" + if (f.active) "" else ". Closed.", fontWeight = FontWeight.Bold)
            Text("Placed ${f.placedDate}." + if (f.breed.isNotBlank()) " Breed: ${f.breed}." else "")
            BigButton("Feed & efficiency", secondary = true) { vm.go(Screen.FlockFeedScreen(f.id)) }
            if (isCeo) {
                BigButton(if (f.active) "Close flock ${f.name}" else "Reopen flock ${f.name}", secondary = true, enabled = !vm.busy) {
                    vm.setFlockActive(f.id, !f.active)
                }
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
                Field("Eggs collected you confirm", eggs, { eggs = it }, KeyboardType.Decimal)
                BigButton("Approve record for ${r.flock}", enabled = !vm.busy) {
                    val b = JSONObject()
                    if (deaths.isNotBlank()) b.put("deaths", deaths.trim())
                    if (culled.isNotBlank()) b.put("culled", culled.trim())
                    if (sold.isNotBlank()) b.put("sold", sold.trim())
                    if (added.isNotBlank()) b.put("added", added.trim())
                    if (eggs.isNotBlank()) b.put("eggs", eggs.trim())
                    vm.approveFlock(r.id, b)
                }
                Field("Reason, if you reject", reason, { reason = it })
                BigButton("Reject record for ${r.flock}", secondary = true, enabled = !vm.busy && reason.isNotBlank()) {
                    vm.rejectFlock(r.id, reason)
                }
            } else {
                Text("Status: ${r.statusLabel}.")
            }
        }
    }
}

// ------------------------------------------------------------------ the daily bird record

@Composable
fun RecordFlocksScreen(vm: AppViewModel) {
    val isCeo = vm.me?.isCeoLike == true
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
    var note by rememberSaveable { mutableStateOf("") }
    var deaths by remember { mutableStateOf(mapOf<Long, String>()) }
    var cause by remember { mutableStateOf(mapOf<Long, String>()) }
    var culled by remember { mutableStateOf(mapOf<Long, String>()) }
    var sold by remember { mutableStateOf(mapOf<Long, String>()) }
    var added by remember { mutableStateOf(mapOf<Long, String>()) }
    var eggs by remember { mutableStateOf(mapOf<Long, String>()) }
    // The opening count comes from the records. Nobody types it.
    LaunchedEffect(date) { if (Regex("\\d{4}-\\d{2}-\\d{2}").matches(date)) vm.loadFlockDay(date) }

    fun i(t: String?) = t?.trim()?.toIntOrNull() ?: 0
    fun e(t: String?) = t?.trim()?.toBigDecimalOrNull() ?: java.math.BigDecimal.ZERO
    val anything = vm.flockDay.any { i(deaths[it.id]) + i(culled[it.id]) + i(sold[it.id]) + i(added[it.id]) > 0 || e(eggs[it.id]).signum() > 0 }

    ScreenScaffold("Daily bird record", vm) {
        Text(
            if (isCeo) "Your entries take effect straight away."
            else "Enter what happened on the day. The opening number of birds fills in by itself from the day before. The count only changes after the CEO approves.",
        )
        Field("Date (year-month-day)", date, { date = it }, KeyboardType.Ascii)
        if (vm.flockDay.isEmpty() && !vm.busy) Text("There are no flocks for this date. The CEO adds flocks under Birds.")
        vm.flockDay.forEach { f ->
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(f.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text("Opening birds: ${f.opening}")
                    if (f.deaths + f.culled + f.sold + f.added > 0 || f.eggs != "0.00") {
                        Text("Already approved for this day: deaths ${f.deaths}, culled ${f.culled}, sold ${f.sold}, added ${f.added}, eggs ${f.eggs.substringBefore('.')}.")
                    }
                    if (f.layingRate.isNotBlank()) Text("Laying rate that day: ${f.layingRate} percent. Mortality: ${f.mortality} percent.")
                    if (f.waiting) Text("A record for this flock is already waiting for the CEO on this date.")
                    Field("${f.name} deaths", deaths[f.id].orEmpty(), { deaths = deaths + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} cause of death, for example heat or disease (optional)", cause[f.id].orEmpty(), { cause = cause + (f.id to it) })
                    Field("${f.name} culled", culled[f.id].orEmpty(), { culled = culled + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} birds sold", sold[f.id].orEmpty(), { sold = sold + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} birds added", added[f.id].orEmpty(), { added = added + (f.id to it) }, KeyboardType.Number)
                    Field("${f.name} eggs collected", eggs[f.id].orEmpty(), { eggs = eggs + (f.id to it) }, KeyboardType.Decimal)
                    val closing = f.closing + i(added[f.id]) - i(deaths[f.id]) - i(culled[f.id]) - i(sold[f.id])
                    Text("Closing birds once approved: $closing")
                }
            }
        }
        Field("Note (optional)", note, { note = it })
        BigButton(if (isCeo) "Save bird record" else "Send to the CEO for approval", enabled = !vm.busy && anything) {
            val lines = vm.flockDay.filter {
                i(deaths[it.id]) + i(culled[it.id]) + i(sold[it.id]) + i(added[it.id]) > 0 || e(eggs[it.id]).signum() > 0
            }.map {
                JSONObject().put("flock_id", it.id).put("deaths", deaths[it.id].orEmpty()).put("cause", cause[it.id].orEmpty())
                    .put("culled", culled[it.id].orEmpty()).put("sold", sold[it.id].orEmpty())
                    .put("added", added[it.id].orEmpty()).put("eggs", eggs[it.id].orEmpty())
            }
            vm.submitFlockRecord(date, note, lines)
        }
    }
}

@Composable
fun FlockFeedScreen(vm: AppViewModel, id: Long) {
    var kg by rememberSaveable { mutableStateOf("") }
    var date by rememberSaveable { mutableStateOf(java.time.LocalDate.now().toString()) }
    var note by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(id) { vm.loadFlockFeed(id) }
    val f = vm.flockFeed

    ScreenScaffold("Feed", vm) {
        if (f == null) { Text("Loading..."); return@ScreenScaffold }
        Text("Feed given to ${f.flockName}, and how well it is turned into eggs. The production manager records feed; no approval needed.")
        Section("Efficiency so far") {
            KeyValue("Total feed (kg)", f.totalKg)
            KeyValue("Birds on hand", f.birds.toString())
            KeyValue("Feed per bird (kg)", f.kgPerBird.ifBlank { "—" })
            KeyValue("Eggs recorded (crates)", f.eggsCrates)
            KeyValue("Feed per crate of eggs (kg)", f.kgPerCrate.ifBlank { "not enough egg records yet" })
            Text("Feed per crate of eggs is the feed-conversion ratio for layers: the lower it is, the better the flock turns feed into eggs.")
        }
        Section("Record feed given") {
            Field("Feed given (kg)", kg, { kg = it }, KeyboardType.Decimal)
            Field("Date (year-month-day)", date, { date = it })
            Field("Note (optional), for example the feed type", note, { note = it })
            BigButton("Record feed", enabled = !vm.busy && kg.isNotBlank()) {
                vm.recordFeed(id, kg, date, note); kg = ""; note = ""
            }
        }
        Section("Recent feed") {
            if (f.entries.isEmpty()) Text("No feed recorded yet.")
            f.entries.forEach { e ->
                Text("${e.recordDate}: ${e.kg} kg" + if (e.note.isNotBlank()) " — ${e.note}" else "")
            }
        }
    }
}
