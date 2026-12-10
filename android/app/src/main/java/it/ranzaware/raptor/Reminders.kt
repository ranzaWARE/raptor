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

    /**
     * kind: "task" (promemoria di un task), "event" (evento del calendario) o
     * "clock" (sveglia). Una sveglia che si ripete porta con sé ora, giorni
     * (1 lunedì … 7 domenica) e il giorno da saltare: dopo che ha suonato,
     * la successiva si programma qui, anche se l'interfaccia resta chiusa.
     */
    data class Item(
        val id: String, val at: Long, val title: String, val body: String, val alarm: Boolean,
        val kind: String = "task", val time: String = "", val days: String = "", val skip: String = "", val snooze: Int = SNOOZE_MIN,
    ) {
        val isTask get() = kind == "task"
        val isSnoozed get() = id.endsWith(SNOOZED)

        fun toJson(): JSONObject = JSONObject().put("id", id).put("at", at).put("title", title).put("body", body).put("alarm", alarm)
            .put("kind", kind).put("time", time).put("days", days).put("skip", skip).put("snooze", snooze)
        fun putInto(i: Intent): Intent = i.putExtra("id", id).putExtra("at", at).putExtra("title", title).putExtra("body", body).putExtra("alarm", alarm)
            .putExtra("kind", kind).putExtra("time", time).putExtra("days", days).putExtra("skip", skip).putExtra("snooze", snooze)

        companion object {
            fun from(o: JSONObject) = Item(o.getString("id"), o.getLong("at"), o.optString("title", "Task"), o.optString("body", ""), o.optBoolean("alarm"),
                o.optString("kind", "task").ifEmpty { "task" }, o.optString("time", ""), o.optString("days", ""), o.optString("skip", ""),
                o.optInt("snooze", SNOOZE_MIN).coerceIn(1, 60))
            fun from(i: Intent): Item? {
                val id = i.getStringExtra("id") ?: return null
                return Item(id, i.getLongExtra("at", 0L), i.getStringExtra("title") ?: "Task", i.getStringExtra("body") ?: "", i.getBooleanExtra("alarm", false),
                    i.getStringExtra("kind") ?: "task", i.getStringExtra("time") ?: "", i.getStringExtra("days") ?: "", i.getStringExtra("skip") ?: "",
                    i.getIntExtra("snooze", SNOOZE_MIN))
            }
        }
    }

    const val SNOOZED = "#posticipa"

    /** Prossima volta di una sveglia che si ripete, dopo «after». */
    fun nextAlarm(item: Item, after: Long): Long? {
        val m = Regex("^(\\d{2}):(\\d{2})$").find(item.time) ?: return null
        if (item.days.isEmpty()) return null
        val c = java.util.Calendar.getInstance().apply {
            timeInMillis = after
            set(java.util.Calendar.HOUR_OF_DAY, m.groupValues[1].toInt())
            set(java.util.Calendar.MINUTE, m.groupValues[2].toInt())
            set(java.util.Calendar.SECOND, 0)
            set(java.util.Calendar.MILLISECOND, 0)
        }
        if (c.timeInMillis <= after) c.add(java.util.Calendar.DAY_OF_MONTH, 1)
        val ymd = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT)
        // skip: giorni saltati, «2026-12-10,2026-12-17».
        val skip = item.skip.split(',').filter { it.isNotBlank() }.toSet()
        repeat(60) {
            // Calendar: domenica 1 … sabato 7; qui lunedì 1 … domenica 7
            val dow = (c.get(java.util.Calendar.DAY_OF_WEEK) + 5) % 7 + 1
            if (item.days.contains(dow.toString()) && ymd.format(c.time) !in skip) return c.timeInMillis
            c.add(java.util.Calendar.DAY_OF_MONTH, 1)
        }
        return null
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
        val before = load(ctx)
        // Sveglie ed eventi posticipati: l'interfaccia non li conosce, restano.
        val snoozed = before.filter { it.isSnoozed && it.at > System.currentTimeMillis() }
        for (old in before) {
            pending(ctx, old, PendingIntent.FLAG_NO_CREATE)?.let { am.cancel(it); it.cancel() }
        }
        val now = System.currentTimeMillis()
        // Una sveglia che si ripete e che doveva suonare a telefono spento
        // passa alla prossima volta.
        val future = (items + snoozed).mapNotNull { if (it.at > now) it else if (it.kind == "clock" && !it.isSnoozed) nextAlarm(it, now)?.let { at -> it.copy(at = at) } else null }
            .distinctBy { it.id }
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

    /** rename: la lingua è cambiata, i canali che ci sono prendono i nomi nuovi. */
    fun ensureChannels(ctx: Context, rename: Boolean = false) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CH_NOTIFY) == null || rename) {
            nm.createNotificationChannel(NotificationChannel(CH_NOTIFY, Lang.t(ctx, "Promemoria", "Reminders"), NotificationManager.IMPORTANCE_HIGH).apply {
                description = Lang.t(ctx, "Promemoria dei task", "Task reminders")
                enableVibration(true)
            })
        }
        if (nm.getNotificationChannel(CH_ALARM) == null || rename) {
            val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: Settings.System.DEFAULT_ALARM_ALERT_URI
            nm.createNotificationChannel(NotificationChannel(CH_ALARM, Lang.t(ctx, "Sveglie", "Alarms"), NotificationManager.IMPORTANCE_HIGH).apply {
                description = Lang.t(ctx, "Sveglie e promemoria a sveglia: suonano anche in silenzioso", "Alarms and alarm reminders: they ring even in silent mode")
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
        // Eventi e sveglie non si spuntano: solo Posticipa.
        if (item.id != "pomodoro") {
            if (item.isTask) b.addAction(0, Lang.t(ctx, "Fatto", "Done"), actionIntent(ctx, ACTION_DONE, item))
            b.addAction(0, Lang.t(ctx, "Tra ${item.snooze} min", "In ${item.snooze} min"), actionIntent(ctx, ACTION_SNOOZE, item))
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
                .addAction(0, Lang.t(ctx, "Spegni", "Turn off"), actionIntent(ctx, ACTION_DISMISS, item))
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
