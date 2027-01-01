package gh.easthoodfarms.app.ui

import java.math.BigDecimal
import java.math.RoundingMode

/** A decimal crate is a fractional crate, NOT the number of pieces after the dot. */
internal fun stockQuantity(name: String, unit: String, quantity: String, exactEggs: Long? = null): String {
    val normalized = unit.lowercase()
    if (!Regex("\\begg", RegexOption.IGNORE_CASE).containsMatchIn(name) || normalized !in listOf("crate", "tray")) return "$quantity $unit"
    val eggs = exactEggs ?: cratePieces(quantity) ?: return "$quantity $unit"
    val n = kotlin.math.abs(eggs)
    return "${if (eggs < 0) "-" else ""}${n / 30} ${normalized}s ${n % 30} pieces"
}
internal fun cratePieces(quantity: String): Long? = quantity.toBigDecimalOrNull()?.multiply(BigDecimal.valueOf(30))
    ?.setScale(0, RoundingMode.HALF_UP)?.toLong()
