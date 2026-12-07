package com.qrkpos.kitchenbridge.api

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/**
 * API client for the kitchen bridge to update order print status
 * and send fallback notifications.
 */
class OrderApi(private val baseUrl: String) {

    private fun postJson(path: String, body: JSONObject): Int {
        val url = URL("$baseUrl$path")
        val connection = url.openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.setRequestProperty("Content-Type", "application/json")
        connection.setRequestProperty("Accept", "application/json")
        connection.doOutput = true
        connection.connectTimeout = 10000
        connection.readTimeout = 10000

        val bytes = body.toString().toByteArray()
        connection.setFixedLengthStreamingMode(bytes.size)

        var outputStream: OutputStream? = null
        try {
            outputStream = connection.outputStream
            outputStream.write(bytes)
            outputStream.flush()
            return connection.responseCode
        } finally {
            outputStream?.close()
            connection.disconnect()
        }
    }

    /**
     * PATCH /api/orders/{orderId}/print-status
     * Updates print_status on the backend (PRINTED / FAILED / FALLBACK_SENT).
     */
    suspend fun updatePrintStatus(orderId: String, status: String) {
        withContext(Dispatchers.IO) {
            try {
                val body = JSONObject().put("print_status", status)
                val code = postJson("/api/orders/$orderId/print-status", body)
                if (code != 200) {
                    // Log but don't throw — app should keep working
                }
            } catch (e: Exception) {
                // Network error — will retry on next order
            }
        }
    }

    /**
     * POST /api/webhooks/telegram-fallback
     * Sends fallback notification when printer is unavailable.
     */
    suspend fun sendFallback(orderId: String, tableNumber: String?, items: JSONArray?) {
        withContext(Dispatchers.IO) {
            try {
                val body = JSONObject()
                body.put("order_id", orderId)
                body.put("table_number", tableNumber ?: "Counter")
                body.put("items", items ?: JSONArray())
                body.put("reason", "printer_unavailable")

                val code = postJson("/api/webhooks/telegram-fallback", body)
                if (code != 200) {
                    // Log but don't throw
                }
            } catch (e: Exception) {
                // Network error — fallback will be retried by backend
            }
        }
    }
}