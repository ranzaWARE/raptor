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
                val at = System.currentTimeMillis() + Reminders.SNOOZE_MIN * 60_000L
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
        Places.registerAll(ctx)
        Widget.updateAll(ctx)
    }
}
