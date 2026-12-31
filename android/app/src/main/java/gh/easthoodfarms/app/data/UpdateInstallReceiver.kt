package gh.easthoodfarms.app.data

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.app.NotificationCompat
import gh.easthoodfarms.app.MainActivity

class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Updater.installStatus.value = null
            notify(context, "Eastward Farms updated", "Tap to return to the farm app.", Intent(context, MainActivity::class.java))
            return
        }
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmation = if (Build.VERSION.SDK_INT >= 33)
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                else intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
                val message = "Android requires one confirmation to install this update."
                Updater.installStatus.value = message
                if (confirmation != null) {
                    confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    val opened = gh.easthoodfarms.app.Alerts.appVisible &&
                        runCatching { context.startActivity(confirmation) }.isSuccess
                    if (!opened) notify(context, "Confirm farm app update", message, confirmation)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> Updater.installStatus.value = "Update installed."
            else -> Updater.installStatus.value = "Android did not install the update. You can try again."
        }
    }

    private fun notify(context: Context, title: String, message: String, action: Intent) {
        if (!gh.easthoodfarms.app.Alerts.canNotify(context)) return
        val manager = context.getSystemService(NotificationManager::class.java)
        val channel = "app_updates"
        manager.createNotificationChannel(NotificationChannel(channel, "App updates", NotificationManager.IMPORTANCE_DEFAULT))
        val click = PendingIntent.getActivity(context, 8137, action.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        manager.notify(8137, NotificationCompat.Builder(context, channel)
            .setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle(title)
            .setContentText(message).setContentIntent(click).setAutoCancel(true).build())
    }
}
