package it.ranzaware.raptor

import android.Manifest
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Promemoria per luogo: «quando arrivo a casa», «quando esco dall'ufficio».
 * L'interfaccia passa i luoghi dei task aperti (setPlaces); qui diventano
 * avvisi di prossimità del sistema (LocationManager, niente servizi Google),
 * che funzionano ad app chiusa se è concessa la posizione «sempre».
 */
object Places {
    private const val PREFS = "raptor"
    private const val KEY = "places"

    data class P(val id: String, val title: String, val name: String, val lat: Double, val lng: Double, val radius: Float, val arrive: Boolean) {
        fun toJson(): JSONObject = JSONObject().put("id", id).put("title", title).put("name", name)
            .put("lat", lat).put("lng", lng).put("radius", radius.toDouble()).put("arrive", arrive)
        companion object {
            fun from(o: JSONObject) = P(o.getString("id"), o.optString("title", "Task"), o.optString("name", ""),
                o.getDouble("lat"), o.getDouble("lng"), o.optDouble("radius", 200.0).toFloat().coerceIn(50f, 5000f), o.optBoolean("arrive", true))
        }
    }

    fun hasForeground(ctx: Context) = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    fun hasBackground(ctx: Context) = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun load(ctx: Context): List<P> = try {
        val arr = JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]") ?: "[]")
        (0 until arr.length()).map { P.from(arr.getJSONObject(it)) }
    } catch (e: Exception) { emptyList() }

    private fun pending(ctx: Context, p: P, flag: Int): PendingIntent? {
        val i = Intent(ctx, PlaceReceiver::class.java).setData(Uri.parse("raptor://place/" + Uri.encode(p.id)))
            .putExtra("id", p.id).putExtra("title", p.title).putExtra("name", p.name).putExtra("arrive", p.arrive)
        // Mutabile: il sistema aggiunge KEY_PROXIMITY_ENTERING
        return PendingIntent.getBroadcast(ctx, 0, i, flag or PendingIntent.FLAG_MUTABLE)
    }

    @Synchronized
    fun setAll(ctx: Context, json: String) {
        val lm = ctx.getSystemService(LocationManager::class.java)
        for (old in load(ctx)) pending(ctx, old, PendingIntent.FLAG_NO_CREATE)?.let { pi ->
            try { lm.removeProximityAlert(pi) } catch (e: SecurityException) {}
            pi.cancel()
        }
        val list = try {
            val arr = JSONArray(json)
            (0 until arr.length()).map { P.from(arr.getJSONObject(it)) }.take(90)
        } catch (e: Exception) { emptyList() }
        val arr = JSONArray()
        list.forEach { arr.put(it.toJson()) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, arr.toString()).apply()
        register(ctx, list)
    }

    fun registerAll(ctx: Context) = register(ctx, load(ctx))

    private fun register(ctx: Context, list: List<P>) {
        if (!hasForeground(ctx)) return
        val lm = ctx.getSystemService(LocationManager::class.java)
        for (p in list) {
            val pi = pending(ctx, p, PendingIntent.FLAG_UPDATE_CURRENT) ?: continue
            try { lm.addProximityAlert(p.lat, p.lng, p.radius, -1, pi) } catch (e: SecurityException) {} catch (e: IllegalArgumentException) {}
        }
    }
}

/** Entrata o uscita da un luogo: notifica come un promemoria. */
class PlaceReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (!intent.hasExtra(LocationManager.KEY_PROXIMITY_ENTERING)) return
        val entering = intent.getBooleanExtra(LocationManager.KEY_PROXIMITY_ENTERING, false)
        val arrive = intent.getBooleanExtra("arrive", true)
        if (entering != arrive) return
        val id = intent.getStringExtra("id") ?: return
        val name = intent.getStringExtra("name") ?: ""
        val body = if (arrive) Lang.t(ctx, "Sei arrivato: $name", "You arrived: $name") else Lang.t(ctx, "Sei uscito: $name", "You left: $name")
        Reminders.show(ctx, Reminders.Item(id, System.currentTimeMillis(), intent.getStringExtra("title") ?: "Task", body.trim(), false))
    }
}
