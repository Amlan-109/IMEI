package ai.venice.tracker

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.telephony.TelephonyManager
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : AppCompatActivity() {

    private lateinit var baseUrl: EditText
    private lateinit var tokenField: EditText
    private lateinit var imeiField: EditText
    private lateinit var note: TextView
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        supportActionBar?.hide()

        val pad = (16 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }
        val title = TextView(this).apply {
            text = getString(R.string.app_name)
            textSize = 20f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, pad)
        }
        root.addView(title)

        status = TextView(this).apply { text = "idle" }
        baseUrl = EditText(this).apply {
            hint = "https://your-host.example"
            setText(Prefs.base(this@MainActivity) ?: "")
            inputType = InputType.TYPE_TEXT_VARIATION_URI
        }
        tokenField = EditText(this).apply {
            hint = "device token"
            setText(Prefs.token(this@MainActivity) ?: "")
        }
        imeiField = EditText(this).apply {
            hint = "IMEI, dial *#06#"
            setText(Prefs.imei(this@MainActivity) ?: "")
            inputType = InputType.TYPE_CLASS_NUMBER
        }

        note = TextView(this)
        refreshImei()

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

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            addView(root)
        }
        ViewCompat.setOnApplyWindowInsetsListener(scroll) { v, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
        setContentView(scroll)
        ViewCompat.requestApplyInsets(scroll)

        askForegroundPermissions()

        applyIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyIntent(intent)
    }

    private fun applyIntent(intent: Intent?) {
        intent?.data?.getQueryParameter("t")?.let { tokenField.setText(it) }
    }

    private fun refreshImei() {
        val detected = detectImei()
        if (detected != null && imeiField.text.isNullOrBlank()) imeiField.setText(detected)
        note.text = if (detected != null) getString(R.string.imei_detected, detected)
        else getString(R.string.imei_unavailable)
    }

    /**
     * IMEI needs READ_PHONE_STATE at minimum, and returns null on Android 10+
     * without carrier privileges. The dialog is the fallback either way.
     */
    private fun detectImei(): String? = try {
        val tm = getSystemService(TelephonyManager::class.java)
        @Suppress("DEPRECATION", "HardwareIds")
        val raw = if (Build.VERSION.SDK_INT >= 29) tm.imei else tm.deviceId
        raw?.let { Imei.complete(it) }
    } catch (e: SecurityException) {
        null
    }

    /** Foreground permissions first. Background location is a separate dialog. */
    private fun askForegroundPermissions() {
        val wanted = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
            Manifest.permission.READ_PHONE_STATE
        )
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS

        val missing = wanted.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toTypedArray(), REQ_FG)
        } else {
            askBackground()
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
            refreshImei()
            val locOk = listOf(
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ).all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }
            if (locOk) askBackground()
            else status.text = getString(R.string.perm_denied)
        }
        if (code == REQ_BG && results.isNotEmpty() &&
            results[0] != PackageManager.PERMISSION_GRANTED
        ) {
            status.text = getString(R.string.bg_denied)
        }
    }

    private fun begin() {
        val base = baseUrl.text.toString().trim().trimEnd('/')
        val token = tokenField.text.toString().trim()
        if (base.isEmpty() || token.isEmpty()) {
            status.text = getString(R.string.need_server)
            return
        }
        if (!base.startsWith("http://") && !base.startsWith("https://")) {
            status.text = getString(R.string.need_scheme)
            return
        }

        val rawImei = imeiField.text.toString().trim()
        val imei = if (rawImei.isEmpty()) "" else Imei.complete(rawImei) ?: run {
            status.text = getString(R.string.imei_bad)
            return
        }
        if (imei.isNotEmpty()) imeiField.setText(imei)

        Prefs.save(this, base, token, imei)

        ContextCompat.startForegroundService(
            this,
            Intent(this, TrackerService::class.java).apply {
                putExtra("base", base)
                putExtra("token", token)
                putExtra("imei", imei)
            }
        )
        status.text = getString(R.string.running)
    }

    companion object {
        private const val REQ_FG = 1
        private const val REQ_BG = 2
    }
}