package it.ranzaware.raptor

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject

/** Scatta all'orario del promemoria. */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        Reminders.remove(ctx, item.id)
        Reminders.show(ctx, item)
        // Sveglia che si ripete: si programma subito la prossima volta.
        if (item.kind == "clock" && !item.isSnoozed) {
            Reminders.nextAlarm(item, maxOf(System.currentTimeMillis(), item.at) + 1000)?.let { Reminders.add(ctx, item.copy(at = it)) }
        }
    }
}

/** Pulsanti della notifica e della sveglia: Fatto, Posticipa, Spegni. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val item = Reminders.Item.from(intent) ?: return
        Reminders.cancelNotification(ctx, item.id)
        when (intent.action) {
            Reminders.ACTION_DONE -> {
                Reminders.remove(ctx, item.id)
                Reminders.queueAction(ctx, JSONObject().put("type", "done").put("id", item.id))
            }
            Reminders.ACTION_SNOOZE -> {
                val at = System.currentTimeMillis() + item.snooze * 60_000L
                if (!item.isTask) {
                    // Sveglia o evento: suona di nuovo tra poco, con un id a parte
                    // per non togliere la prossima volta già programmata.
                    val id = if (item.isSnoozed) item.id else item.id + Reminders.SNOOZED
                    Reminders.add(ctx, item.copy(id = id, at = at))
                    return
                }
                Reminders.add(ctx, item.copy(at = at))
                Reminders.queueAction(ctx, JSONObject().put("type", "snooze").put("id", item.id).put("at", at))
            }
            else -> return
        }
        MainActivity.notifyActions()
    }
}

/** Dopo un riavvio, un aggiornamento dell'app o un cambio d'ora. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        Reminders.rescheduleAll(ctx)
        AlarmSync.now(ctx)
        Places.registerAll(ctx)
        Widget.updateAll(ctx)
    }
}
