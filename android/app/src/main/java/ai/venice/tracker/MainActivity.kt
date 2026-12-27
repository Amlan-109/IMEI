package ai.venice.tracker

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.telephony.TelephonyManager
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var baseUrl: EditText
    private lateinit var tokenField: EditText
    private lateinit var imeiField: EditText
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val pad = (16 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        status = TextView(this).apply { text = "idle" }
        baseUrl = EditText(this).apply {
            hint = "https://your-host.example"
            setText(prefs().getString("base", ""))
        }
        tokenField = EditText(this).apply {
            hint = "device token"
            setText(prefs().getString("token", ""))
        }
        imeiField = EditText(this).apply {
            hint = "IMEI, dial *#06#"
            setText(prefs().getString("imei", ""))
            inputType = InputType.TYPE_CLASS_NUMBER
        }

        val detected = detectImei()
        val note = TextView(this).apply {
            text = if (detected != null) "IMEI readable on this build: $detected"
            else getString(R.string.imei_unavailable)
        }

        val start = Button(this).apply {
            text = "Start"
            setOnClickListener { begin() }
        }
        val stop = Button(this).apply {
            text = "Stop"
            setOnClickListener {
                stopService(Intent(this@MainActivity, TrackerService::class.java))
                status.text = "stopped"
            }
        }

        root.addView(TextView(this).apply { text = "Server" })
        root.addView(baseUrl)
        root.addView(TextView(this).apply { text = "Token" })
        root.addView(tokenField)
        root.addView(TextView(this).apply { text = "IMEI" })
        root.addView(imeiField)
        root.addView(note)
        root.addView(start)
        root.addView(stop)
        root.addView(status)
        setContentView(root)

        askForegroundPermissions()

        intent?.data?.getQueryParameter("t")?.let { tokenField.setText(it) }
    }

    private fun prefs() = getSharedPreferences("tracker", MODE_PRIVATE)

    /**
     * IMEI needs READ_PRIVILEGED_PHONE_STATE (system app) or carrier privileges.
     * Plain READ_PHONE_STATE returns null on Android 10 and later, hence the
     * Android ID fallback plus a prompt for the real one.
     */
    private fun detectImei(): String? = try {
        val tm = getSystemService(TelephonyManager::class.java)
        @Suppress("DEPRECATION", "HardwareIds")
        if (Build.VERSION.SDK_INT >= 29) tm.imei else tm.deviceId
    } catch (e: SecurityException) {
        null
    }

    /** Foreground permissions first. Background location is a separate dialog. */
    private fun askForegroundPermissions() {
        val wanted = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS

        val missing = wanted.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_FG)
        }
    }

    private fun askBackground() {
        if (Build.VERSION.SDK_INT < 30) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            == PackageManager.PERMISSION_GRANTED
        ) return
        ActivityCompat.requestPermissions(
            this,
            arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION),
            REQ_BG
        )
        status.text = getString(R.string.bg_rationale)
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (code == REQ_FG) {
            if (results.all { it == PackageManager.PERMISSION_GRANTED }) askBackground()
            else status.text = getString(R.string.perm_denied)
        }
        if (code == REQ_BG && results.isNotEmpty() &&
            results[0] != PackageManager.PERMISSION_GRANTED
        ) {
            status.text = "Background denied. Tracking stops when the screen locks."
        }
    }

    private fun begin() {
        val base = baseUrl.text.toString().trim().trimEnd('/')
        val token = tokenField.text.toString().trim()
        if (base.isEmpty() || token.isEmpty()) {
            status.text = "server and token required"
            return
        }
        prefs().edit()
            .putString("base", base)
            .putString("token", token)
            .putString("imei", imeiField.text.toString().trim())
            .apply()

        ContextCompat.startForegroundService(
            this,
            Intent(this, TrackerService::class.java).apply {
                putExtra("base", base)
                putExtra("token", token)
                putExtra("imei", imeiField.text.toString().trim())
            }
        )
        status.text = "running"
    }

    companion object {
        private const val REQ_FG = 1
        private const val REQ_BG = 2
    }
}
