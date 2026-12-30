package gh.easthoodfarms.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Alerts that reach the phone even when the app is closed. Android lets an app check in the background at most
 * about every 15 minutes, so these are not instant. Each alert is a normal Android notification with a buzz,
 * and TalkBack reads it aloud.
 */
object Alerts {
    const val CHANNEL_ID = "ef_alerts"
    private const val WORK_NAME = "ef_alert_check"
    private const val PREFS = "ef_alerts"

    /** True while a screen of the app is visible. The app then speaks its own notices instead. */
    @Volatile
    var appVisible = false

    fun createChannel(ctx: Context) {
        val channel = NotificationChannel(CHANNEL_ID, "Work waiting for you", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Approvals, KYC results and other work that needs you"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 250, 120, 250)
        }
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }

    fun schedule(ctx: Context) {
        val request = PeriodicWorkRequestBuilder<AlertWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun cancel(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(WORK_NAME)
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }

    fun canNotify(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun notify(ctx: Context, id: Int, text: String) {
        if (!canNotify(ctx)) return
        createChannel(ctx)
        val open = PendingIntent.getActivity(
            ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle("Eastward Farms")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(open)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(id, n)
        } catch (_: SecurityException) {
        }
    }
}

class AlertWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as EasthoodFarmsApp
        if (app.tokens.token == null) return Result.success()
        return try {
            val me = app.api.me()
            val prefs = Alerts.prefs(app)
            when (me.role) {
                "CEO", "DEVELOPER" -> {
                    val n = app.api.stockRequests().count { it.status == "PENDING" } +
                        app.api.flockRequests().count { it.status == "PENDING" }
                    val last = prefs.getInt("pending", 0)
                    if (n > last && !Alerts.appVisible) {
                        Alerts.notify(app, 1, if (n == 1) "1 record is waiting for your approval." else "$n records are waiting for your approval.")
                    }
                    prefs.edit().putInt("pending", n).apply()
                }
                "MANAGER" -> {
                    val n = app.api.staff().count { it.kycStatus == "PENDING" }
                    val last = prefs.getInt("pending", 0)
                    if (n > last && !Alerts.appVisible) {
                        Alerts.notify(app, 1, if (n == 1) "1 cashier KYC is waiting for your review." else "$n cashier KYC submissions are waiting for your review.")
                    }
                    prefs.edit().putInt("pending", n).apply()
                }
                else -> {
                    val seen = prefs.getString("kyc", null)
                    if (seen != null && seen != me.kycStatus && !Alerts.appVisible) {
                        when (me.kycStatus) {
                            "APPROVED" -> Alerts.notify(app, 2, "Your KYC was approved. You can now clock in.")
                            "REJECTED" -> Alerts.notify(app, 2, "Your KYC was sent back. Open the app to fix it and send it again.")
                        }
                    }
                    prefs.edit().putString("kyc", me.kycStatus).apply()
                }
            }
            Result.success()
        } catch (e: Exception) {
            Result.retry()
        }
    }
}
