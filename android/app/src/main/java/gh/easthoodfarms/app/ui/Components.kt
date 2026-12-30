package gh.easthoodfarms.app.ui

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

private val Navy = Color(0xFF17324D)

@Composable
fun EfTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Navy,
            onPrimary = Color.White,
            secondary = Color(0xFF7A4A08),
            background = Color(0xFFFFF9EE),
            surface = Color.White,
            error = Color(0xFFA40000),
        ),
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
        topBar = {
            TopAppBar(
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
                    colors = CardDefaults.cardColors(containerColor = Color(0xFFE6EDF5)),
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
    Card(modifier = Modifier.fillMaxWidth()) {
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
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label)
        Text(value, style = MaterialTheme.typography.bodyLarge)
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
