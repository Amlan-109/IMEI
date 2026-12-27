package ai.venice.tracker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        if (!Prefs.complete(ctx)) return
        if (!Prefs.running(ctx)) return

        ContextCompat.startForegroundService(
            ctx,
            Intent(ctx, TrackerService::class.java).apply {
                putExtra("base", Prefs.base(ctx))
                putExtra("token", Prefs.token(ctx))
                putExtra("imei", Prefs.imei(ctx) ?: "")
            }
        )
    }
}