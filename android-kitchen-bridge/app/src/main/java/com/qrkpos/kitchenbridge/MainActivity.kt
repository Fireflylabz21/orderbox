package com.qrkpos.kitchenbridge

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.qrkpos.kitchenbridge.bluetooth.BluetoothPrinter
import com.qrkpos.kitchenbridge.api.OrderApi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var tvStatus: TextView
    private lateinit var tvPrinterStatus: TextView
    private lateinit var btnPairPrinter: Button
    private lateinit var btnReprint: Button

    private lateinit var bluetoothPrinter: BluetoothPrinter
    private lateinit var orderApi: OrderApi

    private var lastKotJson: String? = null
    private var isReprinting: Boolean = false

    private val REQUEST_PERMISSIONS = 1002

    private val API_BASE = "https://your-api.vercel.app"

    private val bluetoothReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val action = intent.action
            when {
                BluetoothDevice.ACTION_ACL_CONNECTED == action -> {
                    runOnUiThread {
                        tvPrinterStatus.text = getString(R.string.printer_connected)
                        tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.success))
                    }
                }
                BluetoothDevice.ACTION_ACL_DISCONNECTED == action -> {
                    runOnUiThread {
                        tvPrinterStatus.text = getString(R.string.printer_disconnected)
                        tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.warning))
                    }
                }
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        tvStatus = findViewById(R.id.tvStatus)
        tvPrinterStatus = findViewById(R.id.tvPrinterStatus)
        btnPairPrinter = findViewById(R.id.btnPairPrinter)
        btnReprint = findViewById(R.id.btnReprint)

        bluetoothPrinter = BluetoothPrinter(this)
        orderApi = OrderApi(API_BASE)

        setupWebView()
        setupButtons()
        checkPermissions()

        val filter = IntentFilter()
        filter.addAction(BluetoothDevice.ACTION_ACL_CONNECTED)
        filter.addAction(BluetoothDevice.ACTION_ACL_DISCONNECTED)
        registerReceiver(bluetoothReceiver, filter)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.allowFileAccessFromFileURLs = true
        settings.allowUniversalAccessFromFileURLs = true

        webView.addJavascriptInterface(
            PrinterBridge(this, ::printKotJson, ::getLastKotJson),
            "AndroidPrinter"
        )

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                super.onPageFinished(view, url)
                tvStatus.text = getString(R.string.kitchen_title)
            }
        }

        webView.loadUrl("$API_BASE/kitchen")
    }

    private fun setupButtons() {
        btnPairPrinter.setOnClickListener { pairPrinter() }
        btnReprint.setOnClickListener { reprintLastKot() }
    }

    private fun checkPermissions() {
        val permissions = arrayOf(
            Manifest.permission.BLUETOOTH_CONNECT,
            Manifest.permission.BLUETOOTH_SCAN,
            Manifest.permission.BLUETOOTH_ADVERTISE
        )
        val missing = permissions.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, missing, REQUEST_PERMISSIONS)
        } else {
            enableBluetooth()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_PERMISSIONS) {
            if (grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }) {
                enableBluetooth()
            } else {
                Toast.makeText(this, "Bluetooth permissions required for printing", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun enableBluetooth() {
        val btAdapter = BluetoothAdapter.getDefaultAdapter()
        if (btAdapter == null) {
            Toast.makeText(this, "Bluetooth not supported", Toast.LENGTH_LONG).show()
            return
        }
        if (!btAdapter.isEnabled) {
            val enableIntent = Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE)
            startActivityForResult(enableIntent, 1001)
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1001) {
            if (resultCode == Activity.RESULT_OK) {
                Toast.makeText(this, "Bluetooth enabled", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "Bluetooth required for printer", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun pairPrinter() {
        val btAdapter = BluetoothAdapter.getDefaultAdapter()
        if (btAdapter == null || !btAdapter.isEnabled) {
            Toast.makeText(this, "Please enable Bluetooth first", Toast.LENGTH_SHORT).show()
            return
        }

        val bondedDevices = btAdapter.bondedDevices
        if (bondedDevices.isNotEmpty()) {
            val device = bondedDevices.first()
            connectToPrinter(device)
        } else {
            btAdapter.startDiscovery()
            Toast.makeText(this, "Scanning for printers...", Toast.LENGTH_SHORT).show()
        }
    }

    private fun connectToPrinter(device: BluetoothDevice) {
        runOnUiThread {
            tvPrinterStatus.text = getString(R.string.reconnecting)
            tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.warning))
        }

        CoroutineScope(Dispatchers.IO).launch {
            val success = bluetoothPrinter.connect(device)
            withContext(Dispatchers.Main) {
                if (success) {
                    tvPrinterStatus.text = getString(R.string.printer_connected)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.success))
                } else {
                    tvPrinterStatus.text = getString(R.string.printer_not_paired)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.danger))
                }
            }
        }
    }

    @JavascriptInterface
    fun printKotJson(jsonPayload: String) {
        lastKotJson = jsonPayload
        isReprinting = false

        playNewOrderAlert()

        CoroutineScope(Dispatchers.IO).launch {
            var success = false
            var attempts = 0
            val maxAttempts = 3

            while (!success && attempts < maxAttempts) {
                attempts++
                success = bluetoothPrinter.printEscPos(jsonPayload)
                if (!success && attempts < maxAttempts) {
                    kotlinx.coroutines.delay(2000 * attempts.toLong())
                }
            }

            withContext(Dispatchers.Main) {
                if (success) {
                    tvPrinterStatus.text = getString(R.string.print_ok)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.success))
                    updatePrintStatus("PRINTED")
                } else {
                    tvPrinterStatus.text = getString(R.string.print_failed)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.danger))
                    updatePrintStatus("FAILED")
                    sendFallbackNotification(jsonPayload)
                }
            }
        }
    }

    private fun getLastKotJson(): String {
        return lastKotJson ?: "{}"
    }

    private fun reprintLastKot() {
        if (lastKotJson == null || isReprinting) {
            Toast.makeText(this, "No order to reprint", Toast.LENGTH_SHORT).show()
            return
        }
        isReprinting = true

        CoroutineScope(Dispatchers.IO).launch {
            val success = bluetoothPrinter.printEscPos(lastKotJson!!)
            withContext(Dispatchers.Main) {
                if (success) {
                    tvPrinterStatus.text = getString(R.string.print_ok)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.success))
                    updatePrintStatus("PRINTED")
                    Toast.makeText(this@MainActivity, "KOT reprinted", Toast.LENGTH_SHORT).show()
                } else {
                    tvPrinterStatus.text = getString(R.string.print_failed)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.danger))
                    Toast.makeText(this@MainActivity, "Reprint failed", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun playNewOrderAlert() {
        val intent = Intent(this, AudioAlertService::class.java).apply {
            action = com.qrkpos.kitchenbridge.audio.AudioAlertService.ACTION_PLAY_ALERT
        }
        startService(intent)
    }

    private fun updatePrintStatus(status: String) {
        try {
            val json = JSONObject(lastKotJson ?: "{}")
            val orderId = json.optString("order_id", "")
            if (orderId.isNotEmpty()) {
                CoroutineScope(Dispatchers.IO).launch {
                    orderApi.updatePrintStatus(orderId, status)
                }
            }
        } catch (e: Exception) {
            // Ignore parse errors
        }
    }

    private fun sendFallbackNotification(jsonPayload: String) {
        try {
            val json = JSONObject(jsonPayload)
            val orderId = json.optString("order_id", "")
            val tableNumber = json.optString("table_number", "")
            val items = json.optJSONArray("items")

            CoroutineScope(Dispatchers.IO).launch {
                orderApi.sendFallback(orderId, tableNumber, items)
                withContext(Dispatchers.Main) {
                    tvPrinterStatus.text = getString(R.string.fallback_sent)
                    tvPrinterStatus.setTextColor(ContextCompat.getColor(this@MainActivity, R.color.warning))
                    updatePrintStatus("FALLBACK_SENT")
                }
            }
        } catch (e: Exception) {
            // Ignore
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            unregisterReceiver(bluetoothReceiver)
        } catch (e: Exception) {
            // Ignore
        }
        bluetoothPrinter.disconnect()
    }
}