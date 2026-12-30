package gh.easthoodfarms.app.location

import android.annotation.SuppressLint
import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.LocationAvailability
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import gh.easthoodfarms.app.MainActivity
import gh.easthoodfarms.app.EasthoodFarmsApp
import gh.easthoodfarms.app.data.ApiException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject

/**
 * Runs only while a cashier is clocked in and has consented. It shows a visible notification,
 * records a point every few minutes, and uploads in batches. Points wait in an encrypted queue when
 * there is no signal. The cashier can always see it is running, and clocking out stops it.
 */
class TrackingService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val flushLock = Mutex()
    private var callback: LocationCallback? = null
    private var reportedUnavailable = false

    private val app get() = application as EasthoodFarmsApp

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        if (app.tokens.token == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (callback == null) startUpdates()
        return START_STICKY
    }

    @SuppressLint("MissingPermission")
    private fun startUpdates() {
        if (!hasLocationPermission(this)) {
            report("PERMISSION_DENIED")
            return
        }
        val intervalMs = intent_interval_ms
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, intervalMs)
            .setMinUpdateIntervalMillis(intervalMs / 2)
            .build()
        val cb = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                reportedUnavailable = false
                result.locations.forEach { loc ->
                    app.points.add(
                        JSONObject()
                            .put("kind", "POSITION")
                            .put("latitude", loc.latitude)
                            .put("longitude", loc.longitude)
                            .put("accuracy", loc.accuracy.toDouble())
                            .put("recorded_at_ms", loc.time)
                    )
                }
                flush()
            }

            override fun onLocationAvailability(availability: LocationAvailability) {
                // Report the change once, not on every callback.
                if (!availability.isLocationAvailable && !reportedUnavailable) {
                    reportedUnavailable = true
                    report("POSITION_UNAVAILABLE")
                }
            }
        }
        callback = cb
        try {
            LocationServices.getFusedLocationProviderClient(this)
                .requestLocationUpdates(request, cb, mainLooper)
        } catch (e: SecurityException) {
            callback = null
            report("PERMISSION_DENIED")
        }
    }

    private fun report(kind: String) {
        app.points.add(JSONObject().put("kind", kind).put("recorded_at_ms", System.currentTimeMillis()))
        flush()
    }

    private val intent_interval_ms: Long
        get() = getSharedPreferences("ef_tracking", MODE_PRIVATE).getLong("interval_ms", 120_000L)

    private fun flush() {
        scope.launch {
            flushLock.withLock {
                while (true) {
                    val batch = app.points.peek(MAX_BATCH)
                    if (batch.isEmpty()) return@withLock
                    try {
                        val (accepted, rejected) = app.api.uploadPoints(batch)
                        app.points.drop(batch.size)
                        // If the server accepts nothing, the shift is probably over: confirm and stop.
                        if (accepted == 0 && rejected > 0) {
                            val me = app.api.me()
                            if (!me.clockedIn || !me.consent) {
                                stopTracking()
                                return@withLock
                            }
                        }
                    } catch (e: ApiException) {
                        if (e.status == 401) { stopTracking(); return@withLock }
                        return@withLock // no signal or server trouble: keep points, try again next time
                    }
                }
            }
        }
    }

    private fun stopTracking() {
        stopSelf()
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Easthood Farms shift")
            .setContentText("Your location is shared with your manager while you are clocked in.")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    override fun onDestroy() {
        callback?.let { LocationServices.getFusedLocationProviderClient(this).removeLocationUpdates(it) }
        callback = null
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        const val CHANNEL_ID = "shift_location"
        private const val NOTIFICATION_ID = 41
        private const val MAX_BATCH = 100

        fun start(context: Context, intervalSeconds: Int) {
            context.getSharedPreferences("ef_tracking", Context.MODE_PRIVATE)
                .edit().putLong("interval_ms", intervalSeconds.coerceAtLeast(30) * 1000L).apply()
            ContextCompat.startForegroundService(context, Intent(context, TrackingService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, TrackingService::class.java))
        }
    }
}
