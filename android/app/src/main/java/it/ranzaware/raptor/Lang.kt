package it.ranzaware.raptor

import android.content.Context
import java.util.Locale

/**
 * Lingua dei testi nativi (notifiche, sveglia, widget, aggiornamenti): quella
 * scelta nell'app (profilo, la passa la pagina con RaptorNative.setLang),
 * altrimenti quella del telefono. Italiano se non è inglese.
 */
object Lang {
    private const val PREFS = "lang"
    private const val KEY = "lang"

    fun set(ctx: Context, lang: String) {
        if (lang != "it" && lang != "en") return
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (p.getString(KEY, null) == lang) return
        p.edit().putString(KEY, lang).apply()
        Reminders.ensureChannels(ctx, rename = true)
        Widget.updateAll(ctx)
    }

    fun en(ctx: Context): Boolean =
        (ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: Locale.getDefault().language) == "en"

    /** Il testo nella lingua giusta: t(ctx, "Spegni", "Turn off"). */
    fun t(ctx: Context, it: String, en: String) = if (en(ctx)) en else it

    fun locale(ctx: Context): Locale = if (en(ctx)) Locale.UK else Locale.ITALY
    fun speech(ctx: Context) = if (en(ctx)) (if (Locale.getDefault().language == "en") Locale.getDefault().toLanguageTag() else "en-GB") else "it-IT"
}
