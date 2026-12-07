package com.qrkpos.kitchenbridge

import android.content.Context
import android.webkit.JavascriptInterface

/**
 * JavaScript bridge exposed to the WebView as `window.AndroidPrinter`.
 * The kitchen PWA calls `AndroidPrinter.printKOT(jsonPayload)` when a new order arrives.
 */
class PrinterBridge(
    private val context: Context,
    private val onPrintKot: (String) -> Unit,
    private val onGetLastKot: () -> String
) {

    @JavascriptInterface
    fun printKOT(jsonPayload: String) {
        // Callback to MainActivity which handles printing + retries + fallback
        onPrintKot(jsonPayload)
    }

    @JavascriptInterface
    fun getLastKOT(): String {
        return onGetLastKot()
    }
}