package it.ranzaware.raptor

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Promemoria sul telefono: l'interfaccia passa l'elenco completo dei
 * prossimi promemoria (setReminders) e qui si programmano con AlarmManager.
 * Partono all'orario anche ad app chiusa e senza rete; l'elenco resta nelle
 * preferenze per riprogrammarlo dopo un riavvio.
 */
object Reminders {
    const val CH_NOTIFY = "promemoria"
    const val CH_ALARM = "sveglia"
    const val ACTION_DONE = "it.ranzaware.raptor.DONE"
    const val ACTION_SNOOZE = "it.ranzaware.raptor.SNOOZE"
    const val ACTION_DISMISS = "it.ranzaware.raptor.DISMISS"
    const val SNOOZE_MIN = 10

    private const val PREFS = "raptor"
    private const val KEY_LIST = "reminders"
    private const val KEY_ACTIONS = "actions"

    data class Item(val id: String, val at: Long, val title: String, val body: String, val alarm: Boolean) {
        fun toJson(): JSONObject = JSONObject().put("id", id).put("at", at).put("title", title).put("body", body).put("alarm", alarm)
        fun putInto(i: Intent): Intent = i.putExtra("id", id).putExtra("at", at).putExtra("title", title).putExtra("body", body).putExtra("alarm", alarm)

        companion object {
            fun from(o: JSONObject) = Item(o.getString("id"), o.getLong("at"), o.optString("title", "Task"), o.optString("body", ""), o.optBoolean("alarm"))
            fun from(i: Intent): Item? {
                val id = i.getStringExtra("id") ?: return null
                return Item(id, i.getLongExtra("at", 0L), i.getStringExtra("title") ?: "Task", i.getStringExtra("body") ?: "", i.getBooleanExtra("alarm", false))
            }
        }
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun parse(json: String): List<Item> {
        val arr = JSONArray(json)
        return (0 until arr.length()).map { Item.from(arr.getJSONObject(it)) }
    }

    fun load(ctx: Context): List<Item> = try {
        parse(prefs(ctx).getString(KEY_LIST, "[]") ?: "[]")
    } catch (e: Exception) {
        emptyList()
    }

    private fun save(ctx: Context, items: List<Item>) {
        val arr = JSONArray()
        items.forEach { arr.put(it.toJson()) }
        prefs(ctx).edit().putString(KEY_LIST, arr.toString()).apply()
    }

    /** Sostituisce tutti i promemoria programmati con questi. */
    @Synchronized
    fun setAll(ctx: Context, items: List<Item>) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        for (old in load(ctx)) {
            pending(ctx, old, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        }
        val now = System.currentTimeMillis()
        val future = items.filter { it.at > now }.distinctBy { it.id }
        save(ctx, future)
        future.forEach { schedule(ctx, it) }
    }

    /** Dopo un riavvio o un cambio d'ora: di nuovo tutti quelli futuri. */
    fun rescheduleAll(ctx: Context) = setAll(ctx, load(ctx))

    @Synchronized
    fun add(ctx: Context, item: Item) {
        val list = load(ctx).filter { it.id != item.id } + item
        save(ctx, list)
        schedule(ctx, item)
    }

    @Synchronized
    fun remove(ctx: Context, id: String) {
        save(ctx, load(ctx).filter { it.id != id })
    }

    fun canExact(ctx: Context): Boolean {
        val am = ctx.getSystemService(AlarmManager::class.java)
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
    }

    private fun schedule(ctx: Context, item: Item) {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val pi = pending(ctx, item, PendingIntent.FLAG_UPDATE_CURRENT) ?: return
        if (!canExact(ctx)) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, pi)
            return
        }
        if (item.alarm) {
            val show = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            am.setAlarmClock(AlarmManager.AlarmClockInfo(item.at, show), pi)
        } else {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, item.at, pi)
        }
    }

    private fun uri(id: String): Uri = Uri.parse("raptor://reminder/" + Uri.encode(id))

    private fun pending(ctx: Context, item: Item, flag: Int): PendingIntent? {
        val i = item.putInto(Intent(ctx, ReminderReceiver::class.java).setData(uri(item.id)))
        return PendingIntent.getBroadcast(ctx, 0, i, flag or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun actionIntent(ctx: Context, action: String, item: Item): PendingIntent {
        val i = item.putInto(Intent(ctx, ActionReceiver::class.java).setAction(action).setData(uri(item.id)))
        return PendingIntent.getBroadcast(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun notificationId(id: String) = id.hashCode()

    fun ensureChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CH_NOTIFY) == null) {
            nm.createNotificationChannel(NotificationChannel(CH_NOTIFY, "Promemoria", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Promemoria dei task"
                enableVibration(true)
            })
        }
        if (nm.getNotificationChannel(CH_ALARM) == null) {
            val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: Settings.System.DEFAULT_ALARM_ALERT_URI
            nm.createNotificationChannel(NotificationChannel(CH_ALARM, "Sveglie", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Task con promemoria a sveglia: suonano anche in silenzioso"
                setSound(sound, AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build())
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 800, 400, 800, 400, 800)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setBypassDnd(true)
            })
        }
    }

    /** Il promemoria è arrivato: notifica normale o sveglia. */
    fun show(ctx: Context, item: Item) {
        ensureChannels(ctx)
        val nid = notificationId(item.id)
        val open = PendingIntent.getActivity(ctx, nid,
            Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val b = NotificationCompat.Builder(ctx, if (item.alarm) CH_ALARM else CH_NOTIFY)
            .setSmallIcon(R.drawable.ic_stat)
            .setColor(0xFFF5A000.toInt())
            .setContentTitle(item.title)
            .setContentText(item.body)
            .setWhen(item.at)
            .setShowWhen(true)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(open)
        // La fine di un pomodoro non è un task: niente Fatto / Posticipa.
        if (item.id != "pomodoro") {
            b.addAction(0, "Fatto", actionIntent(ctx, ACTION_DONE, item))
                .addAction(0, "Tra $SNOOZE_MIN min", actionIntent(ctx, ACTION_SNOOZE, item))
        }
        if (item.alarm) {
            val full = PendingIntent.getActivity(ctx, nid,
                item.putInto(Intent(ctx, AlarmActivity::class.java).setData(uri(item.id))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            b.setCategory(NotificationCompat.CATEGORY_ALARM)
                .setFullScreenIntent(full, true)
                .setContentIntent(full)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(10 * 60 * 1000L)
                .addAction(0, "Spegni", actionIntent(ctx, ACTION_DISMISS, item))
        } else {
            b.setCategory(NotificationCompat.CATEGORY_REMINDER)
        }
        val n = b.build()
        // La sveglia suona finché non la spegni (o per 10 minuti)
        if (item.alarm) n.flags = n.flags or Notification.FLAG_INSISTENT
        ctx.getSystemService(NotificationManager::class.java).notify(nid, n)
    }

    fun cancelNotification(ctx: Context, id: String) {
        ctx.getSystemService(NotificationManager::class.java).cancel(notificationId(id))
    }

    // ── Azioni da passare all'interfaccia (Fatto, Posticipa) ──────────
    @Synchronized
    fun queueAction(ctx: Context, action: JSONObject) {
        val p = prefs(ctx)
        val arr = try { JSONArray(p.getString(KEY_ACTIONS, "[]")) } catch (e: Exception) { JSONArray() }
        arr.put(action)
        p.edit().putString(KEY_ACTIONS, arr.toString()).apply()
    }

    @Synchronized
    fun takeActions(ctx: Context): String {
        val p = prefs(ctx)
        val s = p.getString(KEY_ACTIONS, "[]") ?: "[]"
        p.edit().remove(KEY_ACTIONS).apply()
        return s
    }
}
