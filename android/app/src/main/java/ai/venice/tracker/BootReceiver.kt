package ai.venice.tracker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val p = ctx.getSharedPreferences("tracker", Context.MODE_PRIVATE)
        val base = p.getString("base", null) ?: return
        val token = p.getString("token", null) ?: return

        ContextCompat.startForegroundService(
            ctx,
            Intent(ctx, TrackerService::class.java).apply {
                putExtra("base", base)
                putExtra("token", token)
                putExtra("imei", p.getString("imei", ""))
            }
        )
    }
}
