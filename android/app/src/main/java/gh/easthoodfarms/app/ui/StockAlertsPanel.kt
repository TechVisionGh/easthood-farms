package gh.easthoodfarms.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/** Accessible, read-only stock alerts above the existing stock management screen. */
@Composable
fun StockAlertsPanel(vm: AppViewModel) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("Inventory alerts", style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.semantics { heading() })
        when {
            vm.stockAlertsError != null -> Text(
                "Alerts unavailable: ${vm.stockAlertsError}",
                color = MaterialTheme.colorScheme.error,
            )
            vm.stockAlerts.isEmpty() -> Text("No products are below their alert threshold.")
            else -> {
                Text("${vm.stockAlerts.size} products need attention.")
                vm.stockAlerts.take(4).forEach { alert ->
                    Text(
                        "${if (alert.status == "OUT_OF_STOCK") "Out of stock" else "Low stock"}: " +
                            "${alert.name}, ${stockQuantity(alert.name, alert.unit, alert.available, alert.availableEggs)} available, threshold ${stockQuantity(alert.name, alert.unit, alert.lowLevel)}.",
                    )
                }
                if (vm.stockAlerts.size > 4) Text(
                    "${vm.stockAlerts.size - 4} more alerts. Check product stock levels."
                )
            }
        }
        Button(onClick = { vm.loadStockAlerts() }, enabled = !vm.busy) {
            Text("Refresh inventory alerts")
        }
    }
}
