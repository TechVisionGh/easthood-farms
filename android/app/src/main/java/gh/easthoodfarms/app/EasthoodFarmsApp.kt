package gh.easthoodfarms.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import gh.easthoodfarms.app.data.Api
import gh.easthoodfarms.app.data.PointQueue
import gh.easthoodfarms.app.data.TokenStore
import gh.easthoodfarms.app.location.TrackingService

class EasthoodFarmsApp : Application() {
    lateinit var tokens: TokenStore
    lateinit var points: PointQueue
    lateinit var api: Api

    /** Set by the UI so a rejected token sends the user back to sign-in. */
    @Volatile
    var onSessionEnded: () -> Unit = {}

    override fun onCreate() {
        super.onCreate()
        // Safety net: if the app ever crashes, remember it and start the next time without the lock and background alerts,
        // so a problem in an extra feature can never stop the app from opening.
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                getSharedPreferences("ef_ui", MODE_PRIVATE).edit()
                    .putBoolean("app_lock", false)
                    .putString("last_crash", (e.javaClass.name + ": " + e.message + "\n" + e.stackTrace.take(8).joinToString("\n")).take(1500))
                    .putLong("last_crash_at", System.currentTimeMillis())
                    .commit()
            } catch (_: Throwable) {
            }
            previous?.uncaughtException(t, e)
        }
        tokens = TokenStore(this)
        points = PointQueue(this)
        api = Api(tokens, onUnauthorized = {
            tokens.clear()
            points.clear()
            TrackingService.stop(this)
            onSessionEnded()
        })
        val channel = NotificationChannel(
            TrackingService.CHANNEL_ID, "Shift location", NotificationManager.IMPORTANCE_LOW,
        ).apply { description = "Shown while your location is shared during a shift" }
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        try {
            Alerts.createChannel(this)
            if (tokens.token != null) Alerts.schedule(this)
        } catch (_: Throwable) {
        }
    }
}
