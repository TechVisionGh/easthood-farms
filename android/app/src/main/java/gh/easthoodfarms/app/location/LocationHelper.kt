package gh.easthoodfarms.app.location

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import androidx.core.content.ContextCompat
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationServices
import android.os.SystemClock
import androidx.core.location.LocationCompat
import kotlinx.coroutines.withTimeoutOrNull
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import com.google.android.gms.tasks.Task
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

fun hasLocationPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

private suspend fun <T> Task<T>.awaitOrNull(): T? = suspendCancellableCoroutine { cont ->
    addOnSuccessListener { if (cont.isActive) cont.resume(it) }
    addOnFailureListener { if (cont.isActive) cont.resume(null) }
    addOnCanceledListener { if (cont.isActive) cont.resume(null) }
}

/** One fresh high-accuracy fix, or the last known one, or null if the device cannot give a position. */
@SuppressLint("MissingPermission")
suspend fun currentPosition(context: Context): Location? {
    if (!hasLocationPermission(context)) return null
    val client = LocationServices.getFusedLocationProviderClient(context)
    return try {
        val cts = CancellationTokenSource()
        client.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, cts.token).awaitOrNull()
            ?: client.lastLocation.awaitOrNull()
    } catch (e: SecurityException) {
        null
    }
}

/** Clock-in never falls back to a cached or mock location. */
@SuppressLint("MissingPermission")
suspend fun freshClockInPosition(context: Context): Location? {
    if (!hasLocationPermission(context)) return null
    val cts = CancellationTokenSource()
    return try {
        val request = CurrentLocationRequest.Builder()
            .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
            .setMaxUpdateAgeMillis(0)
            .setDurationMillis(25000)
            .build()
        val pos = withTimeoutOrNull(30000) {
            LocationServices.getFusedLocationProviderClient(context).getCurrentLocation(request, cts.token).awaitOrNull()
        } ?: return null
        val age = SystemClock.elapsedRealtimeNanos() - pos.elapsedRealtimeNanos
        if (age < 0 || age > 60_000_000_000L || !pos.hasAccuracy() || LocationCompat.isMock(pos)) null else pos
    } catch (_: SecurityException) { null } finally { cts.cancel() }
}
