package gh.easthoodfarms.app.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Shapes
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.unit.dp
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val Forest = Color(0xFF204735)

@Composable
fun EfTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Forest,
            onPrimary = Color.White,
            primaryContainer = Color(0xFFDDECE0),
            onPrimaryContainer = Color(0xFF153829),
            secondary = Color(0xFF7A4A08),
            background = Color(0xFFF5F6F0),
            onBackground = Color(0xFF192D23),
            surface = Color.White,
            onSurface = Color(0xFF192D23),
            surfaceVariant = Color(0xFFE7EEE6),
            onSurfaceVariant = Color(0xFF42594B),
            outline = Color(0xFF647B6C),
            outlineVariant = Color(0xFFD3DED4),
            error = Color(0xFFA40000),
        ),
        shapes = Shapes(small = RoundedCornerShape(9.dp), medium = RoundedCornerShape(14.dp), large = RoundedCornerShape(18.dp)),
        content = content,
    )
}

fun prettyTime(iso: String?): String {
    if (iso.isNullOrBlank()) return "never"
    return try {
        OffsetDateTime.parse(iso).atZoneSameInstant(ZoneId.systemDefault())
            .format(DateTimeFormatter.ofPattern("d MMM, HH:mm"))
    } catch (e: Exception) {
        iso
    }
}

fun minutesLabel(minutes: Int): String = "${minutes / 60} h ${minutes % 60} min"

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScreenScaffold(
    title: String,
    vm: AppViewModel,
    showBack: Boolean = true,
    content: @Composable ColumnScope.() -> Unit,
) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                title = {
                    androidx.compose.foundation.layout.Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                        EfLogo(30.dp)
                        androidx.compose.foundation.layout.Spacer(Modifier.padding(start = 10.dp))
                        Text(title, modifier = Modifier.semantics { heading() })
                    }
                },
                navigationIcon = { if (showBack) TextButton(onClick = { vm.back() }) { Text("Back") } },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .padding(horizontal = 16.dp)
                .semantics { paneTitle = title } // TalkBack speaks the screen name when the screen changes
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (vm.busy) {
                LinearProgressIndicator(modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Loading" })
            }
            vm.message?.let { text ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color(0xFFDDECE0)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(Modifier.padding(12.dp)) {
                        Text("Notice: $text")
                        TextButton(onClick = { vm.clearMessage() }) { Text("Dismiss notice") }
                    }
                }
            }
            UpdateCard(vm)
            content()
            Spacer(Modifier.padding(bottom = 24.dp))
        }
    }
}

@Composable
fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
            content()
        }
    }
}

@Composable
fun BigButton(text: String, enabled: Boolean = true, secondary: Boolean = false, danger: Boolean = false, onClick: () -> Unit) {
    val modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)
    if (secondary) {
        OutlinedButton(onClick = onClick, enabled = enabled, modifier = modifier) { Text(text) }
    } else {
        Button(
            onClick = onClick, enabled = enabled, modifier = modifier,
            colors = if (danger) ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error) else ButtonDefaults.buttonColors(),
        ) { Text(text) }
    }
}

@Composable
fun Field(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    keyboard: KeyboardType = KeyboardType.Text,
    password: Boolean = false,
    modifier: Modifier = Modifier,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onChange,
        label = { Text(label) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(
            keyboardType = if (password) KeyboardType.Password else keyboard,
            capitalization = if (password || keyboard != KeyboardType.Text) KeyboardCapitalization.None else KeyboardCapitalization.Sentences,
        ),
        visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
        modifier = modifier.fillMaxWidth(),
    )
}

@Composable
fun KeyValue(label: String, value: String) {
    if (LocalDensity.current.fontScale > 1.3f) {
        Column(Modifier.fillMaxWidth()) { Text(label); Text(value, style = MaterialTheme.typography.bodyLarge) }
    } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(label, modifier = Modifier.weight(1f))
            Text(value, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge,
                textAlign = androidx.compose.ui.text.style.TextAlign.End)
        }
    }
}

data class FarmMetric(val label: String, val value: String, val detail: String)

@Composable
fun FarmBanner(title: String, detail: String) {
    Card(modifier = Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = Forest, contentColor = Color.White)) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
            Text(detail, color = Color(0xFFE5F0E7))
        }
    }
}

@Composable
private fun FarmMetricTile(metric: FarmMetric, modifier: Modifier) {
    OutlinedCard(modifier = modifier, colors = CardDefaults.outlinedCardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            Text(metric.label, style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
            Text(metric.value, color = Forest, style = MaterialTheme.typography.headlineSmall)
            Text(metric.detail, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
fun FarmMetricGrid(metrics: List<FarmMetric>) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 330.dp && LocalDensity.current.fontScale <= 1.3f) 2 else 1
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            metrics.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    row.forEach { FarmMetricTile(it, Modifier.weight(1f)) }
                    if (row.size < columns) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

/** Shown on every screen while a newer build is published. Announced politely by screen readers. */
@Composable
fun UpdateCard(vm: AppViewModel) {
    val info = vm.update ?: return
    val ctx = androidx.compose.ui.platform.LocalContext.current
    Card(
        colors = CardDefaults.cardColors(containerColor = Color(0xFFFFF3D6)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                "A new version of Eastward Farms is ready (build ${info.code}).",
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.semantics { heading() },
            )
            if (info.notes.isNotBlank()) Text(info.notes)
            vm.updateStatus?.let { Text(it) }
            androidx.compose.material3.Button(onClick = { vm.startUpdate(ctx) }, enabled = !vm.updating) {
                Text(if (vm.updating) "Updating" else "Update now")
            }
        }
    }
}

/** A drop-down list: one button that opens a menu. Spoken as "label: choice" so a screen reader user knows what is picked. */
@Composable
fun Picker(label: String, options: List<String>, selected: String, onSelect: (String) -> Unit) {
    val openState = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.foundation.layout.Box(Modifier.fillMaxWidth()) {
        androidx.compose.material3.OutlinedButton(
            onClick = { openState.value = true },
            modifier = Modifier.fillMaxWidth().semantics {
                contentDescription = "$label: " + selected.ifBlank { "not chosen yet" } + ". Double tap to choose."
                role = androidx.compose.ui.semantics.Role.DropdownList
            },
        ) { Text(if (selected.isBlank()) "Choose $label" else "$label: $selected") }
        androidx.compose.material3.DropdownMenu(expanded = openState.value, onDismissRequest = { openState.value = false }) {
            options.forEach { o ->
                androidx.compose.material3.DropdownMenuItem(text = { Text(o) }, onClick = { onSelect(o); openState.value = false })
            }
        }
    }
}
