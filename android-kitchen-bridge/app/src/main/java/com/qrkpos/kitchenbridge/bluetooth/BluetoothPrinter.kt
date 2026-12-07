package com.qrkpos.kitchenbridge.bluetooth

import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket
import android.content.Context
import java.io.IOException
import java.io.OutputStream
import java.util.UUID

/**
 * Bluetooth Classic (SPP) thermal printer handler.
 * Formats ESC/POS commands for 58mm/80mm receipt printers.
 */
class BluetoothPrinter(private val context: Context) {

    private val SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private var socket: BluetoothSocket? = null
    private var outputStream: OutputStream? = null

    fun connect(device: BluetoothDevice): Boolean {
        disconnect()
        try {
            socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
            socket?.connect()
            outputStream = socket?.outputStream
            return outputStream != null
        } catch (e: IOException) {
            disconnect()
            return false
        }
    }

    fun printEscPos(jsonPayload: String): Boolean {
        val outputStream = this.outputStream ?: return false
        try {
            val escPos = buildEscPosReceipt(jsonPayload)
            outputStream.write(escPos)
            outputStream.flush()
            return true
        } catch (e: IOException) {
            return false
        }
    }

    fun disconnect() {
        try {
            outputStream?.close()
        } catch (e: IOException) {
            // Ignore
        }
        try {
            socket?.close()
        } catch (e: IOException) {
            // Ignore
        }
        outputStream = null
        socket = null
    }

    /**
     * Build ESC/POS byte array for a kitchen order ticket.
     * Expected JSON fields:
     *   restaurant_name, table_number, kot_number, order_id,
     *   items: [{name, quantity, price, note}], placed_at, notes
     */
    private fun buildEscPosReceipt(jsonPayload: String): ByteArray {
        val lines = mutableListOf<String>()

        // ESC @ - Initialize printer
        lines.add("\u001B@")

        // Center align, double height/width for header
        lines.add("\u001B\u0061\x01") // ESC a 1 - center
        lines.add("\u001B\u0021\x18") // ESC ! 0x18 - double height + width

        try {
            val org = org.json.JSONObject(jsonPayload)
            val restaurantName = org.optString("restaurant_name", "Kitchen")
            val tableNumber = org.optString("table_number", "—")
            val kotNumber = org.optString("kot_number", "—")
            val orderId = org.optString("order_id", "")
            val placedAt = org.optString("placed_at", "")

            lines.add(restaurantName)
            lines.add("TABLE: $tableNumber")
            lines.add("KOT #$kotNumber")
            if (orderId.isNotEmpty()) lines.add("Order: $orderId")
            if (placedAt.isNotEmpty()) lines.add("Time: $placedAt")
        } catch (e: Exception) {
            lines.add("Kitchen Order Ticket")
        }

        lines.add("\u001B\u0021\x00") // ESC ! 0 - normal text
        lines.add("--------------------------------") // separator

        // Left align
        lines.add("\u001B\u0061\x00") // ESC a 0 - left

        try {
            val org = org.json.JSONObject(jsonPayload)
            val items = org.optJSONArray("items")
            if (items != null) {
                for (i in 0 until items.length()) {
                    val item = items.getJSONObject(i)
                    val name = item.optString("name", "Item")
                    val qty = item.optInt("quantity", 1)
                    val price = item.optDouble("price", 0.0)
                    val note = item.optString("note", "")

                    lines.add("$name x$qty")
                    lines.add(String.format("  %5.2f", price))
                    if (note.isNotEmpty()) {
                        lines.add("  Note: $note")
                    }
                }
            }
        } catch (e: Exception) {
            lines.add("Item details unavailable")
        }

        lines.add("--------------------------------")
        lines.add("\u001B\u0061\x01") // center

        try {
            val org = org.json.JSONObject(jsonPayload)
            val total = org.optDouble("total_amount", 0.0)
            lines.add(String.format("TOTAL: %6.2f", total))
        } catch (e: Exception) {
            // ignore
        }

        lines.add("")
        lines.add("")
        lines.add("Thank You!")
        lines.add("")
        lines.add("")

        // Cut paper
        lines.add("\u001D\u0056\x00") // GS V 0 - full cut
        lines.add("\u001B\u0061\x00") // ESC a 0 - left align

        return lines.joinToString("\n").toByteArray(Charsets.UTF_8)
    }

    companion object {
        fun isBluetoothAvailable(): Boolean {
            return BluetoothAdapter.getDefaultAdapter() != null
        }

        fun isBluetoothEnabled(): Boolean {
            val adapter = BluetoothAdapter.getDefaultAdapter()
            return adapter != null && adapter.isEnabled
        }
    }
}