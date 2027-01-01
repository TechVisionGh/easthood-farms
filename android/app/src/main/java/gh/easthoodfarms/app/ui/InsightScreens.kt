package gh.easthoodfarms.app.ui

import androidx.compose.material3.Checkbox
import androidx.compose.material3.Text
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import org.json.JSONObject

private val operationNames = linkedMapOf("CLEANING" to "Cleaning","DISINFECTION" to "Disinfection","VISITOR" to "Visitor entry",
    "PEST_CONTROL" to "Pest control","INSPECTION" to "Inspection","BATCH_SOURCE" to "Incoming batch / supplier","BATCH_DISPATCH" to "Outgoing batch / customer")
private fun shown(v: String?, unit: String = "") = if (v == null) "Not recorded" else v + unit

@Composable
fun FlockInsightsScreen(vm: AppViewModel, id: Long) {
    LaunchedEffect(id) { vm.loadFlockInsights(id) }
    val f = vm.flockInsights?.takeIf { it.id == id }
    var kind by rememberSaveable(id) { mutableStateOf("Cleaning") }
    var date by rememberSaveable(id) { mutableStateOf(farmToday().toString()) }
    var reference by rememberSaveable(id) { mutableStateOf("") }
    var note by rememberSaveable(id) { mutableStateOf("") }
    var issue by rememberSaveable(id) { mutableStateOf(false) }
    var lay by rememberSaveable(id) { mutableStateOf("") }
    var feed by rememberSaveable(id) { mutableStateOf("") }
    var selected by rememberSaveable(id) { mutableStateOf<Long?>(null) }
    var resolution by rememberSaveable(id) { mutableStateOf("") }
    LaunchedEffect(f?.id,f?.layingTarget,f?.feedTarget) {
        if (f != null) { lay = f.layingTarget.orEmpty(); feed = f.feedTarget.orEmpty() }
    }
    ScreenScaffold("Performance & biosecurity" + (f?.let { ": " + it.name } ?: ""),vm) {
        if (f == null) {
            Text(if (vm.busy) "Loading" else "Information unavailable")
            BigButton("Retry",secondary=true,enabled=!vm.busy) { vm.loadFlockInsights(id) }
            return@ScreenScaffold
        }
        val w=f.current
        val p=f.previous
        FarmBanner("Last seven completed days","Through " + f.end + " · " + w.recordedDays + " of 7 days approved · " + w.feedDays + " days with feed records")
        FarmMetricGrid(listOf(
            FarmMetric("Eggs",shown(w.eggs), if(w.eggs==null) "" else w.crates + " crates + " + w.looseEggs + " loose eggs; previous: " + shown(p.eggs," eggs")),
            FarmMetric("Laying rate",shown(w.laying,"%"),"Previous week: " + shown(p.laying,"%")),
            FarmMetric("Feed per crate",shown(w.feedPerCrate," kg"),w.matchedDays.toString() + " matched days; previous: " + shown(p.feedPerCrate," kg")),
            FarmMetric("Next 7 days forecast",shown(w.forecast),if(w.forecast==null) "Requires 7 approved days and stable bird counts" else "Eggs, assuming production continues"),
            FarmMetric("Deaths recorded",w.deaths.toString(),"Previous week: " + p.deaths),
            FarmMetric("Estimated margin","GHS " + w.margin,"Previous: GHS " + p.margin)
        ))
        Text("Margin values sellable eggs and birds at today's configured prices, less recorded feed and health costs. Not actual sales or full profit. Incomplete records can distort comparisons. Laying rate uses closing birds on reported days.")
        Section("Owner-defined targets") {
            KeyValue("Laying target",shown(f.layingTarget,"%"))
            KeyValue("Feed target",shown(f.feedTarget," kg/crate"))
            val layDifference = w.laying?.toBigDecimalOrNull()?.let { actual -> f.layingTarget?.toBigDecimalOrNull()?.let { actual-it } }
            val feedDifference = w.feedPerCrate?.toBigDecimalOrNull()?.let { actual -> f.feedTarget?.toBigDecimalOrNull()?.let { actual-it } }
            KeyValue("Laying actual minus target",shown(layDifference?.toPlainString()," percentage points"))
            KeyValue("Feed actual minus target",shown(feedDifference?.toPlainString()," kg/crate"))
            if (vm.me?.isCeoLike == true && f.active) {
                Text("Leave a target blank to remove it. Use your breed and age-specific farm plan.")
                Field("Laying target (%)",lay,{lay=it},KeyboardType.Decimal)
                Field("Feed target (kg per 30 eggs)",feed,{feed=it},KeyboardType.Decimal)
                BigButton("Save targets",enabled=!vm.busy) { vm.saveTargets(id,lay,feed) }
            }
        }
        Section("Vaccination reminders") {
            if (f.health.isEmpty()) Text("No reminders due within 7 days. A reminder requires a recorded next-due date.")
            f.health.forEach { r -> Text(r.name + ": " + r.date + " — " + r.status.replace('_',' ').lowercase()) }
            BigButton("Open vaccines & health",secondary=true) { vm.go(Screen.FlockHealthScreen(id)) }
        }
        Section("Daily trend (14 completed days)") {
            if (f.days.isEmpty()) Text("No completed days yet.")
            f.days.forEach { d ->
                val eggs = d.eggs?.toBigDecimalOrNull()
                val production = when {
                    eggs == null -> "Not recorded"
                    d.closing <= 0 -> "Not applicable"
                    else -> eggs.multiply(java.math.BigDecimal(100)).divide(java.math.BigDecimal(d.closing), 1, java.math.RoundingMode.HALF_UP).stripTrailingZeros().toPlainString() + "%"
                }
                Text(d.date + ": " + shown(d.eggs," eggs") + "; production percentage: " + production + "; " + d.closing + " closing birds; " + d.deaths + " deaths")
            }
        }
        if (f.active) Section("Record biosecurity or traceability") {
            Picker("Activity",operationNames.values.toList(),kind) { kind=it }
            Field("Date (year-month-day)",date,{date=it},KeyboardType.Ascii)
            Field("Person, location or lot reference",reference,{reference=it})
            Field("Activity details (lot, quantity or cleaning method as relevant)",note,{note=it})
            Row(Modifier.fillMaxWidth().toggleable(value=issue,role=Role.Checkbox,onValueChange={issue=it}),verticalAlignment=Alignment.CenterVertically) {
                Checkbox(checked=issue,onCheckedChange=null)
                Text("Follow-up action required")
            }
            BigButton("Save activity",enabled=!vm.busy && reference.isNotBlank() && note.isNotBlank()) {
                val body=JSONObject().put("kind",operationNames.entries.first { it.value==kind }.key).put("record_date",date)
                    .put("reference",reference).put("note",note).put("needs_action",issue)
                vm.recordOperation(id,body) { reference=""; note=""; issue=false }
            }
        }
        Section("Activity history (latest 100; open follow-ups first)") {
            if(f.operations.isEmpty()) Text("No activities recorded yet.")
            f.operations.forEach { r ->
                Section((operationNames[r.kind] ?: r.kind) + " · " + r.date) {
                    Text(r.reference + ": " + r.note)
                    Text("Recorded by " + r.recorder + " · " + if(r.open) "Follow-up required" else if(r.resolution.isNotBlank()) "Resolved" else "Recorded")
                    if(r.resolution.isNotBlank()) Text("Resolution by " + r.resolver + ": " + r.resolution)
                    if(r.open) {
                        if(selected==r.id) {
                            Field("Resolution",resolution,{resolution=it})
                            BigButton("Resolve follow-up",enabled=!vm.busy && resolution.isNotBlank()) {
                                vm.resolveOperation(id,r.id,resolution) { selected=null; resolution="" }
                            }
                            BigButton("Cancel",secondary=true) { selected=null }
                        } else BigButton("Resolve " + (operationNames[r.kind] ?: r.kind) + " follow-up",secondary=true) { selected=r.id; resolution="" }
                    }
                }
            }
        }
    }
}
