package com.dukaanmitra.app

import android.content.Context
import android.webkit.JavascriptInterface
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Native-to-Web JavaScript bridge exposed to the WebView as `window.DukaanMitraNative`.
 * Supports:
 * 1. Registering Android device push tokens with core-engine (/api/v1/devices/push-token).
 * 2. Storing & handing off authenticated session context + target approval deep links.
 * 3. Triggering native Android approval notifications that reopen the target proposal.
 */
class NativeBridge(
    private val context: Context,
    private val onSessionHandoffReady: (String) -> Unit
) {
    private val prefs = context.getSharedPreferences("dukaanmitra_native_session", Context.MODE_PRIVATE)
    private val executor = Executors.newSingleThreadExecutor()

    @Volatile
    var pendingApprovalId: String? = null

    fun getOrCreateDeviceToken(): String {
        val existing = prefs.getString("device_push_token", null)
        if (!existing.isNullOrBlank()) return existing
        val created = "android_fcm_${UUID.randomUUID().toString().replace("-", "")}"
        prefs.edit().putString("device_push_token", created).apply()
        return created
    }

    @JavascriptInterface
    fun getDevicePushToken(): String = getOrCreateDeviceToken()

    @JavascriptInterface
    fun registerPushToken(
        actorId: String,
        role: String,
        storeId: String,
        authToken: String,
        customPushToken: String?
    ): String {
        val token = if (!customPushToken.isNullOrBlank()) {
            prefs.edit().putString("device_push_token", customPushToken).apply()
            customPushToken
        } else {
            getOrCreateDeviceToken()
        }

        prefs.edit()
            .putString("actor_id", actorId)
            .putString("actor_role", role)
            .putString("store_id", storeId)
            .putString("auth_token", authToken)
            .apply()

        executor.execute {
            postTokenToCoreEngine(token, actorId, role, storeId, authToken)
        }

        return JSONObject().apply {
            put("queued", true)
            put("token", token)
            put("platform", "android")
        }.toString()
    }

    @JavascriptInterface
    fun getSessionHandoff(): String {
        val json = JSONObject().apply {
            put("actorId", prefs.getString("actor_id", ""))
            put("role", prefs.getString("actor_role", ""))
            put("storeId", prefs.getString("store_id", ""))
            put("authToken", prefs.getString("auth_token", ""))
            put("pendingApprovalId", pendingApprovalId ?: "")
            put("pushToken", getOrCreateDeviceToken())
        }
        return json.toString()
    }

    @JavascriptInterface
    fun consumePendingApprovalId(): String {
        val current = pendingApprovalId ?: ""
        pendingApprovalId = null
        return current
    }

    @JavascriptInterface
    fun notifyPendingApproval(proposalId: String, title: String, body: String) {
        ApprovalNotificationManager.showPendingApprovalAlert(context, proposalId, title, body)
    }

    fun dispatchDeepLinkToWeb(proposalId: String) {
        pendingApprovalId = proposalId
        onSessionHandoffReady(proposalId)
    }

    private fun postTokenToCoreEngine(
        pushToken: String,
        actorId: String,
        role: String,
        storeId: String,
        authToken: String
    ) {
        try {
            val endpoint = "${BuildConfig.CORE_ENGINE_API_URL.trimEnd('/')}/api/v1/devices/push-token"
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 5000
                readTimeout = 5000
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("X-Actor-Id", actorId)
                setRequestProperty("X-Actor-Role", role)
                setRequestProperty("X-Client-Source", "ANDROID")
                if (storeId.isNotBlank()) setRequestProperty("X-Store-Id", storeId)
                if (authToken.isNotBlank()) setRequestProperty("Authorization", "Bearer $authToken")
            }

            val body = JSONObject().apply {
                put("token", pushToken)
                put("platform", "android")
                put("storeId", storeId)
            }.toString()

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body) }
            conn.responseCode
            conn.disconnect()
        } catch (_: Exception) {
            // Network errors are retried on next app foreground/session sync
        }
    }
}
