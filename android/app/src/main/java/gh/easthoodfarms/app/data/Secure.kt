package gh.easthoodfarms.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject

private fun securePrefs(context: Context, name: String): SharedPreferences {
    val key = MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
    return EncryptedSharedPreferences.create(
        context, name, key,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )
}

/** The sign-in token lives in encrypted storage, never in plain preferences or logs. */
class TokenStore(context: Context) {
    private val prefs = securePrefs(context.applicationContext, "ef_secure")
    private val plain = context.applicationContext.getSharedPreferences("ef_ui", Context.MODE_PRIVATE)

    /** Why the saved sign-in was dropped. Kept so the app can tell the person, instead of a silent sign-out. */
    fun noteReason(reason: String) = plain.edit().putString("signout_reason", reason).apply()
    fun takeReason(): String? = plain.getString("signout_reason", null).also { plain.edit().remove("signout_reason").apply() }

    var token: String?
        get() = prefs.getString("token", null)
        set(value) { prefs.edit().apply { if (value == null) remove("token") else putString("token", value) }.apply() }

    fun clear() = prefs.edit().clear().apply()
}

/**
 * Location points waiting to be uploaded. Points are kept with their real device time, so a
 * stretch without signal still reaches the manager in order once the phone is back online.
 */
class PointQueue(context: Context) {
    private val prefs = securePrefs(context.applicationContext, "ef_points")
    private val lock = Any()

    fun add(point: JSONObject) = synchronized(lock) {
        val arr = read()
        arr.put(point)
        // Keep the newest 2000 points; a full day at 2-minute intervals is about 720.
        val trimmed = JSONArray()
        val start = maxOf(0, arr.length() - MAX_POINTS)
        for (i in start until arr.length()) trimmed.put(arr.get(i))
        prefs.edit().putString("points", trimmed.toString()).apply()
    }

    fun peek(n: Int): List<JSONObject> = synchronized(lock) {
        val arr = read()
        (0 until minOf(n, arr.length())).map { arr.getJSONObject(it) }
    }

    fun drop(n: Int) = synchronized(lock) {
        val arr = read()
        val rest = JSONArray()
        for (i in n until arr.length()) rest.put(arr.get(i))
        prefs.edit().putString("points", rest.toString()).apply()
    }

    fun size(): Int = synchronized(lock) { read().length() }

    fun clear() = synchronized(lock) { prefs.edit().remove("points").apply() }

    private fun read(): JSONArray = try {
        JSONArray(prefs.getString("points", "[]"))
    } catch (e: Exception) {
        JSONArray()
    }

    private companion object {
        const val MAX_POINTS = 2000
    }
}
