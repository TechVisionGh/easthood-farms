package gh.easthoodfarms.app.data

data class StockAlert(
    val name: String,
    val unit: String,
    val available: String,
    val lowLevel: String,
    val status: String,
    val availableEggs: Long? = null,
)
