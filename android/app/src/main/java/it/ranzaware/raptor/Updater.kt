package it.ranzaware.raptor

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import android.widget.Toast
import androidx.core.content.IntentCompat
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Aggiornamento dell'app dalle release di GitHub (tag android-v*, file
 * raptor.apk firmato). Si controlla all'avvio, al massimo ogni 6 ore; la
 * versione nuova si scarica e si installa sopra quella attuale. Solo per
 * l'APK firmato: la debug ha una firma diversa a ogni build.
 */
object Updater {
    private const val RELEASES = "https://api.github.com/repos/ranzaWARE/raptor/releases?per_page=30"
    private const val TAG_PREFIX = "android-v"
    private const val APK = "raptor.apk"
    private const val EVERY = 6 * 3600_000L
    private const val WAIT_INSTALL = 10 * 60_000L
    const val ACTION_STATUS = "it.ranzaware.raptor.UPDATE_STATUS"
    const val EXTRA_VERSION = "version"

    data class Release(val version: String, val url: String, val size: Long, val sha256: String?)

    @Volatile private var running = false

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("update", Context.MODE_PRIVATE)

    val enabled: Boolean get() = !BuildConfig.DEBUG

    /** All'avvio e al ritorno nell'app. force: dal pulsante nelle impostazioni. */
    fun check(activity: MainActivity, force: Boolean = false) {
        if (!enabled || running) return
        val ctx = activity.applicationContext
        val p = prefs(ctx)
        val now = System.currentTimeMillis()
        if (!force && now - p.getLong("installAt", 0) < WAIT_INSTALL) return
        val cached = cachedApk(ctx)
        val declined = !force && now - p.getLong("declinedAt", 0) < EVERY
        if (cached == null && !force && now - p.getLong("checkedAt", 0) < EVERY) return
        if (cached != null && declined) return
        running = true
        Thread {
            try {
                var apk = cached
                if (apk == null) {
                    p.edit().putLong("checkedAt", now).apply()
                    val rel = latest()
                    if (rel == null || newer(rel.version, BuildConfig.VERSION_NAME) <= 0) {
                        if (force) toast(activity, Lang.t(ctx, "Raptor è aggiornato", "Raptor is up to date"))
                        return@Thread
                    }
                    toast(activity, Lang.t(ctx, "Scarico Raptor ${rel.version}…", "Downloading Raptor ${rel.version}…"))
                    apk = download(ctx, rel)
                }
                install(ctx, apk)
            } catch (e: Exception) {
                Log.w("Raptor", "aggiornamento", e)
                if (force) toast(activity, Lang.t(ctx, "Aggiornamento non riuscito: ${e.message}", "Update failed: ${e.message}"))
            } finally {
                running = false
            }
        }.start()
    }

    private fun toast(activity: MainActivity, text: String) =
        activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_SHORT).show() }

    /** La release Android più recente con raptor.apk. */
    fun latest(): Release? {
        val c = URL(RELEASES).openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 15_000
        c.setRequestProperty("Accept", "application/vnd.github+json")
        c.setRequestProperty("User-Agent", "Raptor-Android")
        val body = try {
            if (c.responseCode != 200) return null
            c.inputStream.bufferedReader().use { it.readText() }
        } finally { c.disconnect() }
        val list = JSONArray(body)
        var best: Release? = null
        for (i in 0 until list.length()) {
            val r = list.getJSONObject(i)
            val tag = r.optString("tag_name")
            if (r.optBoolean("draft") || r.optBoolean("prerelease") || !tag.startsWith(TAG_PREFIX)) continue
            val assets = r.optJSONArray("assets") ?: continue
            for (j in 0 until assets.length()) {
                val a = assets.getJSONObject(j)
                if (a.optString("name") != APK) continue
                val digest = a.optString("digest").takeIf { it.startsWith("sha256:") }?.substring(7)
                val rel = Release(tag.removePrefix(TAG_PREFIX), a.getString("browser_download_url"), a.optLong("size"), digest)
                if (best == null || newer(rel.version, best.version) > 0) best = rel
            }
        }
        return best
    }

    /** > 0 se a è più nuova di b (1.2.10 > 1.2.9). */
    fun newer(a: String, b: String): Int {
        val x = a.split('.', '-').map { it.toIntOrNull() ?: 0 }
        val y = b.split('.', '-').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
            if (d != 0) return d
        }
        return 0
    }

    private fun dir(ctx: Context) = File(ctx.cacheDir, "update").apply { mkdirs() }

    /** Un APK già scaricato e più nuovo di questa versione; i vecchi si cancellano. */
    private fun cachedApk(ctx: Context): File? {
        var keep: File? = null
        for (f in dir(ctx).listFiles().orEmpty()) {
            val v = f.name.removePrefix("raptor-").removeSuffix(".apk")
            if (f.name.endsWith(".apk") && newer(v, BuildConfig.VERSION_NAME) > 0 && keep == null) keep = f else f.delete()
        }
        return keep
    }

    private fun download(ctx: Context, rel: Release): File {
        val part = File(dir(ctx), "download.part")
        val md = MessageDigest.getInstance("SHA-256")
        val c = URL(rel.url).openConnection() as HttpURLConnection
        c.connectTimeout = 15_000
        c.readTimeout = 60_000
        c.setRequestProperty("User-Agent", "Raptor-Android")
        try {
            if (c.responseCode != 200) error("HTTP ${c.responseCode}")
            c.inputStream.use { input ->
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        md.update(buf, 0, n)
                        out.write(buf, 0, n)
                    }
                }
            }
        } finally { c.disconnect() }
        val hex = md.digest().joinToString("") { "%02x".format(it) }
        if ((rel.size > 0 && part.length() != rel.size) || (rel.sha256 != null && !rel.sha256.equals(hex, true))) {
            part.delete()
            error("file scaricato non valido")
        }
        val apk = File(dir(ctx), "raptor-${rel.version}.apk")
        if (!part.renameTo(apk)) error("impossibile salvare l'aggiornamento")
        return apk
    }

    /** Installa sopra la versione attuale. Android chiede conferma se serve. */
    private fun install(ctx: Context, apk: File) {
        val version = apk.name.removePrefix("raptor-").removeSuffix(".apk")
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(ctx.packageName)
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { s ->
            s.openWrite(APK, 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                s.fsync(out)
            }
            val intent = Intent(ctx, UpdateReceiver::class.java).setAction(ACTION_STATUS).putExtra(EXTRA_VERSION, version)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            prefs(ctx).edit().putLong("installAt", System.currentTimeMillis()).apply()
            s.commit(PendingIntent.getBroadcast(ctx, id, intent, flags).intentSender)
        }
    }

    fun onStatus(ctx: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java) ?: return
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try { ctx.startActivity(confirm) } catch (e: Exception) {
                    // App in background: si riprova alla prossima apertura.
                    prefs(ctx).edit().putLong("installAt", 0).apply()
                }
            }
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_FAILURE_ABORTED ->
                prefs(ctx).edit().putLong("declinedAt", System.currentTimeMillis()).putLong("installAt", 0).apply()
            else -> {
                Log.w("Raptor", "aggiornamento: $status ${intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
                // Firma diversa o file rovinato: si scarica di nuovo al prossimo controllo.
                dir(ctx).listFiles()?.forEach { it.delete() }
                prefs(ctx).edit().putLong("installAt", 0).apply()
            }
        }
    }
}

/** Esito dell'installazione dell'aggiornamento. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Updater.ACTION_STATUS) Updater.onStatus(ctx, intent)
    }
}
