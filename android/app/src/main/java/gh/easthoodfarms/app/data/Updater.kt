package gh.easthoodfarms.app.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.app.PendingIntent
import android.content.pm.PackageInstaller
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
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
 * Android 12+ may permit a signed self-update without another confirmation. Android makes the final decision.
 */
object Updater {
    internal val installStatus = MutableStateFlow<String?>(null)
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
                val code = j.optInt("version_code", 0)
                val sha = j.optString("sha256").lowercase()
                val size = j.optLong("size", 0L)
                if (code <= 0 || apk != "easthood-farms-$code.apk" ||
                    !sha.matches(Regex("[0-9a-f]{64}")) || size !in 1L..200_000_000L) return@withContext null
                UpdateInfo(
                    code = code,
                    name = j.optString("version_name"),
                    apkUrl = base + apk,
                    sha256 = sha,
                    size = size,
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
                            if (done + n > info.size) throw ApiException(0, "Update download exceeded its expected size.")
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
        } catch (e: ApiException) {
            file.delete()
            throw e
        } catch (e: java.io.IOException) {
            file.delete()
            throw ApiException(0, "No connection while downloading the update. Try again.")
        }
        val got = digest.digest().joinToString("") { "%02x".format(it) }
        if (file.length() != info.size || got != info.sha256) {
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

    suspend fun install(ctx: Context, file: File, code: Int) = withContext(Dispatchers.IO) {
        val app = ctx.applicationContext
        @Suppress("DEPRECATION")
        val archive = app.packageManager.getPackageArchiveInfo(file.path, 0)
            ?: throw ApiException(0, "The update is not a valid Android package.")
        @Suppress("DEPRECATION")
        val archiveCode = if (Build.VERSION.SDK_INT >= 28) archive.longVersionCode else archive.versionCode.toLong()
        if (archive.packageName != app.packageName || archiveCode != code.toLong() || code <= installedCode(app))
            throw ApiException(0, "The update is not the expected newer version.")
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(app.packageName)
            setSize(file.length())
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, file.length()).use { output ->
                    file.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                val callback = Intent(app, UpdateInstallReceiver::class.java)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                val result = PendingIntent.getBroadcast(app, id, callback, flags)
                installStatus.value = "Installing the verified update. Please wait."
                session.commit(result.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        } finally { file.delete() }
    }
}
