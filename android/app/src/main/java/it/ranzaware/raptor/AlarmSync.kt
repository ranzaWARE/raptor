package it.ranzaware.raptor

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Calendar
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/**
 * Le sveglie create dal PC devono suonare anche se l'app sul telefono non
 * viene aperta: ogni 15 minuti (e all'avvio del telefono) si chiedono al
 * server le sveglie e si programmano con AlarmManager, senza l'interfaccia.
 */
object AlarmSync {
    private const val PREFS = "raptor"
    private const val KEY_SERVER = "server"
    private const val WORK = "sveglie"

    /** Server e token collegati nell'app (da store.js), o null se scollegato. */
    fun setServer(ctx: Context, json: String?) {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val cfg = try { if (json.isNullOrBlank() || json == "null") null else JSONObject(json) } catch (e: Exception) { null }
        val wm = WorkManager.getInstance(ctx)
        if (cfg == null || cfg.optString("url").isEmpty() || cfg.optString("token").isEmpty()) {
            p.edit().remove(KEY_SERVER).apply()
            wm.cancelUniqueWork(WORK)
            return
        }
        p.edit().putString(KEY_SERVER, JSONObject().put("url", cfg.getString("url")).put("token", cfg.getString("token")).toString()).apply()
        schedule(ctx)
    }

    fun schedule(ctx: Context) {
        val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(WORK, ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<Job>(15, TimeUnit.MINUTES).setConstraints(net).build())
    }

    /** Subito, una volta (dopo un riavvio). */
    fun now(ctx: Context) {
        if (ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SERVER, null) == null) return
        val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("$WORK-ora", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<Job>().setConstraints(net).build())
        schedule(ctx)
    }

    class Job(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
        override fun doWork(): Result = try { run(applicationContext); Result.success() } catch (e: Exception) {
            android.util.Log.w("Raptor", "sync sveglie", e)
            Result.retry()
        }
    }

    fun run(ctx: Context) {
        val raw = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SERVER, null) ?: return
        val cfg = JSONObject(raw)
        val url = URL(cfg.getString("url").trimEnd('/') + "/api/alarms")
        val c = url.openConnection() as java.net.HttpURLConnection
        if (c is HttpsURLConnection) pinned(ctx, url)?.let { (factory, ok) -> c.sslSocketFactory = factory; c.hostnameVerifier = ok }
        c.setRequestProperty("Authorization", "Bearer " + cfg.getString("token"))
        c.setRequestProperty("Accept", "application/json")
        c.connectTimeout = 15000
        c.readTimeout = 15000
        val body = try {
            if (c.responseCode != 200) return
            c.inputStream.bufferedReader().use { it.readText() }
        } finally { c.disconnect() }
        val arr = JSONObject(body).optJSONArray("alarms") ?: JSONArray()
        val now = System.currentTimeMillis()
        val clocks = (0 until arr.length()).mapNotNull { i -> item(ctx, arr.getJSONObject(i), now) }
        // Al posto delle sveglie già programmate; task ed eventi restano.
        Reminders.setAll(ctx, Reminders.load(ctx).filter { it.kind != "clock" } + clocks)
    }

    private fun daysLabel(ctx: Context, d: String): String {
        val en = Lang.en(ctx)
        return when (d) {
            "" -> if (en) "once" else "una volta"
            "12345" -> if (en) "weekdays" else "giorni feriali"
            "1234567" -> if (en) "every day" else "ogni giorno"
            "67" -> if (en) "weekend" else "fine settimana"
            else -> d.map { (if (en) "mtwtfss" else "lmmgvsd")[it - '1'] }.joinToString(" ")
        }
    }

    /** Come RaptorModel.nextAlarm: la prossima volta, o null se spenta. */
    private fun item(ctx: Context, a: JSONObject, now: Long): Reminders.Item? {
        if (a.optInt("deleted") == 1 || a.optInt("enabled", 1) == 0) return null
        val time = a.optString("time")
        val days = a.optString("days")
        val base = Reminders.Item("al:" + a.getString("id"), 0L, a.optString("label").ifEmpty { Lang.t(ctx, "Sveglia", "Alarm") }, Lang.t(ctx, "Sveglia delle $time", "$time alarm") + " · ${daysLabel(ctx, days)}", true,
            "clock", time, days, if (a.isNull("skip")) "" else a.optString("skip"), a.optInt("snooze", 10).coerceIn(1, 60))
        val at = if (days.isNotEmpty()) Reminders.nextAlarm(base, now) else {
            val date = if (a.isNull("date")) return null else a.optString("date")
            val m = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$").find(date) ?: return null
            val t = Regex("^(\\d{2}):(\\d{2})$").find(time) ?: return null
            val cal = Calendar.getInstance().apply {
                set(m.groupValues[1].toInt(), m.groupValues[2].toInt() - 1, m.groupValues[3].toInt(), t.groupValues[1].toInt(), t.groupValues[2].toInt(), 0)
                set(Calendar.MILLISECOND, 0)
            }
            cal.timeInMillis.takeIf { it > now }
        }
        return at?.let { base.copy(at = it) }
    }

    /**
     * Server con certificato self-signed: vale l'impronta accettata nell'app
     * (MainActivity.trustOnFirstUse, preferenze "certs"). Senza impronta si
     * usano solo le CA del telefono.
     */
    private fun pinned(ctx: Context, url: URL): Pair<javax.net.ssl.SSLSocketFactory, javax.net.ssl.HostnameVerifier>? {
        val host = "${url.host}:${if (url.port == -1) 443 else url.port}"
        val fp = ctx.getSharedPreferences("certs", Context.MODE_PRIVATE).getString(host, null) ?: return null
        val tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(null as KeyStore?) }
        val system = tmf.trustManagers.filterIsInstance<X509TrustManager>().first()
        val sha = { cert: X509Certificate -> MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString("") { "%02X".format(it) } }
        var pinnedOk = false
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = system.checkClientTrusted(chain, authType)
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
                try { system.checkServerTrusted(chain, authType) } catch (e: CertificateException) {
                    if (chain.isEmpty() || sha(chain[0]) != fp) throw e
                    pinnedOk = true
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
        }
        val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(tm), null) }
        val default = HttpsURLConnection.getDefaultHostnameVerifier()
        // Il certificato accettato a mano vale anche se il nome non coincide (es. IP).
        return ssl.socketFactory to javax.net.ssl.HostnameVerifier { h, s -> pinnedOk || default.verify(h, s) }
    }
}
