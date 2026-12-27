package ai.venice.tracker

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class TrackerService : Service() {

    private lateinit var fused: FusedLocationProviderClient
    private lateinit var http: OkHttpClient
    private lateinit var wake: PowerManager.WakeLock
    private lateinit var queue: Queue
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val drainLock = Mutex()

    private var base = ""
    private var token = ""
    private var imei = ""

    private val buf = ArrayDeque<Location>()
    private var lastSent = 0L
    private var last: Location? = null
    private var backoff = 0L
    @Volatile private var authFailed = false

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        queue = Queue(this)
        http = OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(15, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()

        wake = (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tracker:gps")

        startInForeground()
    }

    private fun startInForeground() {
        val n = notification()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else {
            startForeground(NOTIF_ID, n)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // sticky restarts arrive with a null intent, so fall back to prefs
        base = intent?.getStringExtra("base") ?: Prefs.base(this) ?: base
        token = intent?.getStringExtra("token") ?: Prefs.token(this) ?: token
        imei = intent?.getStringExtra("imei") ?: Prefs.imei(this) ?: imei

        if (base.isBlank() || token.isBlank()) {
            stopSelf()
            return START_NOT_STICKY
        }

        if (intent?.hasExtra("token") == true && authFailed) {
            authFailed = false
            notifyRefresh()
        }

        Prefs.setRunning(this, true)
        acquireWake()
        requestUpdates()
        scope.launch { drain() }
        return START_STICKY
    }

    private fun acquireWake() {
        if (wake.isHeld) wake.release()
        wake.acquire(15 * 60 * 1000L)
    }

    private fun requestUpdates() {
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10000L)
            .setMinUpdateDistanceMeters(15f)
            .setWaitForAccurateLocation(false)
            .build()
        try {
            fused.requestLocationUpdates(req, callback, Looper.getMainLooper())
        } catch (e: SecurityException) {
            stopSelf()
        }
    }

    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            acquireWake()
            for (loc in result.locations) consider(loc)
        }
    }

    /**
     * Drop fixes worse than 120 m, keep the last three, send the per-axis median
     * unless they scatter past 150 m, in which case send the newest.
     */
    private fun consider(loc: Location) {
        if (loc.accuracy > 120f && buf.isNotEmpty()) return
        buf.addLast(loc)
        while (buf.size > 3) buf.removeFirst()

        val spread = if (buf.size < 2) 0f else buf.first().distanceTo(buf.last())

        val pick = if (spread > 150f) loc else {
            val lats = buf.map { it.latitude }.sorted()
            val lons = buf.map { it.longitude }.sorted()
            val mid = buf.size / 2
            Location("median").apply {
                latitude = lats[mid]
                longitude = lons[mid]
                accuracy = buf.minOf { it.accuracy }
            }
        }

        val moved = last?.let { it.distanceTo(pick) } ?: Float.MAX_VALUE
        val now = System.currentTimeMillis()
        if (now - lastSent < 10000) return
        if (moved < 25f && now - lastSent < 60000) return

        lastSent = now
        last = pick
        enqueue(pick)
    }

    private fun enqueue(loc: Location) {
        val body = JSONObject()
            .put("lat", loc.latitude)
            .put("lon", loc.longitude)
            .put("acc", loc.accuracy.toDouble())
            .put("speed", if (loc.hasSpeed()) loc.speed.toDouble() else JSONObject.NULL)
            .put("batt", battery())
            .put("src", if (loc.accuracy > 500f) "net" else "fused")
            .put("ts", System.currentTimeMillis())
            .put("imei", imei)
            .toString()

        scope.launch {
            queue.push(body)
            drain()
        }
    }

    private fun battery(): Any {
        val bm = getSystemService(BATTERY_SERVICE) as android.os.BatteryManager
        val pct = bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY)
        return if (pct in 0..100) pct else JSONObject.NULL
    }

    /** Send in order, stop at the first failure, back off. */
    private suspend fun drain() {
        if (!drainLock.tryLock()) return
        try {
            while (true) {
                val batch = queue.snapshot()
                if (batch.isEmpty()) return
                var sent = 0
                for (line in batch) {
                    if (!postOnce(line)) {
                        if (sent > 0) queue.dropFirst(sent)
                        backoff = if (backoff == 0L) 2000 else minOf(backoff * 2, 60000)
                        delay(backoff)
                        return
                    }
                    sent++
                }
                backoff = 0
                queue.dropFirst(sent)
            }
        } finally {
            drainLock.unlock()
        }
    }

    private fun postOnce(body: String): Boolean = try {
        val req = Request.Builder()
            .url("$base/api/ingest")
            .header("authorization", "Bearer $token")
            .post(body.toRequestBody(JSON))
            .build()
        http.newCall(req).execute().use { r ->
            when {
                r.isSuccessful -> {
                    if (authFailed) {
                        authFailed = false
                        notifyRefresh()
                    }
                    true
                }
                r.code == 401 -> {
                    if (!authFailed) {
                        authFailed = true
                        notifyRefresh()
                    }
                    false
                }
                // 4xx other than 401/429 is permanent: dropping beats retrying forever
                r.code in 400..499 && r.code != 429 -> true
                else -> false
            }
        }
    } catch (e: Exception) {
        false
    }

    private fun notifyRefresh() {
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID, notification())
    }

    private fun notification(): Notification {
        if (Build.VERSION.SDK_INT >= 26) {
            val ch = NotificationChannel(CHANNEL, "Tracking", NotificationManager.IMPORTANCE_LOW)
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(ch)
        }

        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return Notification.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.notif_title))
            .setContentText(getString(if (authFailed) R.string.need_token else R.string.notif_text))
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    override fun onDestroy() {
        runCatching { fused.removeLocationUpdates(callback) }
        Prefs.setRunning(this, false)
        scope.cancel()
        if (wake.isHeld) wake.release()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val NOTIF_ID = 41
        private const val CHANNEL = "tracking"
        private val JSON = "application/json".toMediaType()
    }
}