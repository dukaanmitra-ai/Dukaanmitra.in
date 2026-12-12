package com.dukaanmitra.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.webkit.JavascriptInterface
import org.json.JSONObject

/**
 * Origin-scoped JavaScript bridge exposed to WebView as `window.DukaanMitraBridge`.
 * Every method verifies that the current main-frame URL is a trusted HTTPS `dukaanmitra.in`
 * origin before exposing native app version, network state, or session sync hooks.
 */
class DukaanMitraBridge(
    private val context: Context,
    private val currentUrlProvider: () -> String?
) {
    companion object {
        const val INTERFACE_NAME = "DukaanMitraBridge"
        private const val PREFS_NAME = "dukaanmitra_native_session"
        private const val KEY_SESSION_JSON = "session_sync_payload"
        private const val MAX_SESSION_PAYLOAD_BYTES = 4096
    }

    private fun isTrustedCaller(): Boolean {
        return WebViewSecurityPolicy.isTrustedBridgeOrigin(currentUrlProvider(), BuildConfig.TARGET_URL)
    }

    @JavascriptInterface
    fun getAppVersion(): String {
        if (!isTrustedCaller()) {
            return JSONObject().put("allowed", false).toString()
        }
        return JSONObject()
            .put("allowed", true)
            .put("platform", "android")
            .put("bridgeVersion", "1.0")
            .put("versionName", BuildConfig.VERSION_NAME)
            .put("versionCode", BuildConfig.VERSION_CODE)
            .toString()
    }

    @JavascriptInterface
    fun getNetworkState(): String {
        if (!isTrustedCaller()) {
            return JSONObject().put("allowed", false).toString()
        }
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val activeNetwork = cm?.activeNetwork
        val capabilities = if (activeNetwork != null) cm.getNetworkCapabilities(activeNetwork) else null

        val isConnected = capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val transport = when {
            capabilities == null -> "none"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
            else -> "other"
        }

        return JSONObject()
            .put("allowed", true)
            .put("connected", isConnected)
            .put("transport", transport)
            .toString()
    }

    @JavascriptInterface
    fun syncNativeSession(sessionJson: String?): Boolean {
        if (!isTrustedCaller()) {
            return false
        }
        val raw = sessionJson?.trim().orEmpty()
        if (raw.isEmpty() || raw.length > MAX_SESSION_PAYLOAD_BYTES) {
            return false
        }
        return try {
            val parsed = JSONObject(raw)
            val sanitized = JSONObject()
                .put("uid", parsed.optString("uid", ""))
                .put("shopId", parsed.optString("shopId", ""))
                .put("role", parsed.optString("role", ""))
                .put("syncedAt", System.currentTimeMillis())

            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_SESSION_JSON, sanitized.toString())
                .apply()
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun getNativeSession(): String {
        if (!isTrustedCaller()) {
            return "{}"
        }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_SESSION_JSON, "{}") ?: "{}"
    }

    @JavascriptInterface
    fun clearNativeSession(): Boolean {
        if (!isTrustedCaller()) {
            return false
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .remove(KEY_SESSION_JSON)
            .apply()
        return true
    }
}
