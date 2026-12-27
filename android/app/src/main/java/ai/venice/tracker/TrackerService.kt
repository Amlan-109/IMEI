package ai.venice.tracker

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.location.Location
import android.os.Build
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

class TrackerService : Service() {

    private lateinit var fused: FusedLocationProviderClient
    private lateinit var http: OkHttpClient
    private lateinit var wake: PowerManager.WakeLock
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var base = ""
    private var token = ""
    private var imei = ""
    private val buf = ArrayDeque<Location>()
    private var lastSent = 0L
    private var last: Location? = null

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        http = OkHttpClient()
        wake = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tracker:gps")
            .apply { acquire() }
        startForeground(NOTIF_ID, notification())
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        base = intent?.getStringExtra("base") ?: base
        token = intent?.getStringExtra("token") ?: token
        imei = intent?.getStringExtra("imei") ?: imei

        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10000L)
            .setMinUpdateDistanceMeters(15f)
            .setWaitForAccurateLocation(false)
            .build()

        try {
            fused.requestLocationUpdates(req, callback, Looper.getMainLooper())
        } catch (e: SecurityException) {
            stopSelf()
        }
        return START_STICKY
    }

    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (loc in result.locations) consider(loc)
        }
    }

    /**
     * Drop fixes worse than 120 m, keep the last three, send the median unless
     * they scatter past 150 m, in which case send the newest.
     */
    private fun consider(loc: Location) {
        if (loc.accuracy > 120f && buf.isNotEmpty()) return
        buf.addLast(loc)
        while (buf.size > 3) buf.removeFirst()

        val spread = if (buf.size < 2) 0f else buf.first().distanceTo(buf.last())

        val pick = if (spread > 150f) loc else {
            val sorted = buf.sortedWith(compareBy { it.latitude })
            val mid = sorted[buf.size / 2]
            Location("median").apply {
                latitude = mid.latitude
                longitude = mid.longitude
                accuracy = buf.minOf { it.accuracy }
            }
        }

        val moved = last?.let { it.distanceTo(pick) } ?: Float.MAX_VALUE
        val now = System.currentTimeMillis()
        if (now - lastSent < 10000) return
        if (moved < 25f && now - lastSent < 60000) return

        lastSent = now
        last = pick
        send(pick)
    }

    private fun send(loc: Location) {
        val body = JSONObject()
            .put("lat", loc.latitude)
            .put("lon", loc.longitude)
            .put("acc", loc.accuracy.toDouble())
            .put("speed", if (loc.hasSpeed()) loc.speed.toDouble() else JSONObject.NULL)
            .put("batt", battery())
            .put("src", "fused")
            .put("ts", System.currentTimeMillis())
            .put("imei", imei)
            .toString()

        val req = Request.Builder()
            .url("$base/api/ingest")
            .header("authorization", "Bearer $token")
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()

        scope.launch { runCatching { http.newCall(req).execute().close() } }
    }

    private fun battery(): Int {
        val bm = getSystemService(BATTERY_SERVICE) as android.os.BatteryManager
        return bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY)
    }

    private fun notification(): Notification {
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(CHANNEL, "Tracking", NotificationManager.IMPORTANCE_LOW)
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(ch)
        }
        return Notification.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(getString(R.string.notif_text))
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        fused.removeLocationUpdates(callback)
        scope.cancel()
        if (wake.isHeld) wake.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val NOTIF_ID = 41
        private const val CHANNEL = "tracking"
    }
}
