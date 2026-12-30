package gh.easthoodfarms.app.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.core.content.FileProvider
import gh.easthoodfarms.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** What the server says the newest build is. */
data class UpdateInfo(
    val code: Int,
    val name: String,
    val apkUrl: String,
    val sha256: String,
    val size: Long,
    val notes: String,
)

/**
 * In-app updates. The build server publishes the newest APK and a small latest.json to a public storage bucket.
 * The app reads latest.json, downloads the APK, checks its fingerprint and then hands it to Android's installer.
 * Android always asks the person to confirm; an app cannot install itself silently.
 */
object Updater {
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .build()

    private fun storageBase(): String? {
        val host = Regex("^(https://[^/]+)/").find(BuildConfig.API_BASE_URL)?.groupValues?.get(1) ?: return null
        return "$host/storage/v1/object/public/apk/"
    }

    fun installedCode(ctx: Context): Int {
        val info = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
        @Suppress("DEPRECATION")
        return if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode.toInt() else info.versionCode
    }

    /** Returns the published build, or null when nothing is published or the phone is offline. */
    suspend fun latest(): UpdateInfo? = withContext(Dispatchers.IO) {
        try {
            val base = storageBase() ?: return@withContext null
            val req = Request.Builder().url("${base}latest.json?t=${System.currentTimeMillis()}")
                .header("Cache-Control", "no-cache").build()
            http.newCall(req).execute().use { r ->
                if (!r.isSuccessful) return@withContext null
                val j = JSONObject(r.body?.string().orEmpty())
                val apk = j.optString("apk")
                if (apk.isBlank() || !j.has("version_code")) return@withContext null
                UpdateInfo(
                    code = j.getInt("version_code"),
                    name = j.optString("version_name"),
                    apkUrl = base + apk,
                    sha256 = j.optString("sha256").lowercase(),
                    size = j.optLong("size", 0L),
                    notes = j.optString("notes"),
                )
            }
        } catch (e: Exception) {
            null
        }
    }

    /** Downloads the APK into the app cache and checks its SHA-256. [onProgress] gets 0 to 100. */
    suspend fun download(ctx: Context, info: UpdateInfo, onProgress: (Int) -> Unit): File = withContext(Dispatchers.IO) {
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, "easthood-farms-${info.code}.apk")
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            http.newCall(Request.Builder().url(info.apkUrl).build()).execute().use { r ->
                if (!r.isSuccessful) throw ApiException(r.code, "The update could not be downloaded (code ${r.code}).")
                val body = r.body ?: throw ApiException(0, "The update download was empty.")
                val total = if (info.size > 0) info.size else body.contentLength()
                var done = 0L
                var last = -1
                body.byteStream().use { input ->
                    file.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            digest.update(buf, 0, n)
                            done += n
                            if (total > 0) {
                                val pct = (done * 100 / total).toInt().coerceIn(0, 100)
                                if (pct / 10 != last / 10) { last = pct; onProgress(pct) }
                            }
                        }
                    }
                }
            }
        } catch (e: java.io.IOException) {
            file.delete()
            throw ApiException(0, "No connection while downloading the update. Try again.")
        }
        val got = digest.digest().joinToString("") { "%02x".format(it) }
        if (info.sha256.isNotBlank() && got != info.sha256) {
            file.delete()
            throw ApiException(0, "The downloaded update did not match its fingerprint, so it was discarded. Try again.")
        }
        file
    }

    fun canInstall(ctx: Context): Boolean = ctx.packageManager.canRequestPackageInstalls()

    /** Opens the Android page where the person allows this app to install updates. */
    fun openInstallPermission(ctx: Context) {
        ctx.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }

    fun install(ctx: Context, file: File) {
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", file)
        ctx.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK),
        )
    }
}
