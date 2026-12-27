package ai.venice.tracker

import android.content.Context
import android.content.SharedPreferences

/** Single home for the three values that must survive process death. */
object Prefs {
    private const val FILE = "tracker"
    private const val BASE = "base"
    private const val TOKEN = "token"
    private const val IMEI = "imei"
    private const val RUNNING = "running"

    private fun p(ctx: Context): SharedPreferences = ctx.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun base(ctx: Context): String? = p(ctx).getString(BASE, null)
    fun token(ctx: Context): String? = p(ctx).getString(TOKEN, null)
    fun imei(ctx: Context): String? = p(ctx).getString(IMEI, null)
    fun running(ctx: Context): Boolean = p(ctx).getBoolean(RUNNING, false)

    fun save(ctx: Context, base: String, token: String, imei: String) {
        p(ctx).edit().putString(BASE, base).putString(TOKEN, token).putString(IMEI, imei).apply()
    }

    fun setRunning(ctx: Context, on: Boolean) {
        p(ctx).edit().putBoolean(RUNNING, on).apply()
    }

    fun complete(ctx: Context): Boolean = !base(ctx).isNullOrBlank() && !token(ctx).isNullOrBlank()
}