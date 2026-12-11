package com.dukaanmitra.app

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

data class QueuedMutation(
    val idempotencyKey: String,
    val endpoint: String,
    val method: String,
    val payloadJson: String,
    val authToken: String?,
    val createdAt: Long,
    val retryCount: Int = 0
)

data class ReplaySummary(
    val attempted: Int,
    val succeeded: Int,
    val failed: Int,
    val remaining: Int
)

/**
 * Persistent local offline mutation queue backed by SharedPreferences.
 * Stores ledger/approval actions with UUID idempotency keys while offline
 * and replays them idempotently to core-engine once connectivity recovers.
 */
class OfflineMutationQueue(context: Context) {

    private val prefs: SharedPreferences =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun enqueue(
        endpoint: String,
        payloadJson: String,
        idempotencyKey: String? = null,
        authToken: String? = null,
        method: String = "POST"
    ): String {
        val key = idempotencyKey?.takeIf { it.isNotBlank() } ?: "android_${UUID.randomUUID()}"
        val items = loadRawArray()

        // Deduplicate on idempotencyKey so repeated taps never create duplicates
        for (i in 0 until items.length()) {
            val existing = items.optJSONObject(i)
            if (existing?.optString("idempotencyKey") == key) {
                return key
            }
        }

        val entry = JSONObject().apply {
            put("idempotencyKey", key)
            put("endpoint", endpoint)
            put("method", method)
            put("payloadJson", payloadJson)
            if (!authToken.isNullOrBlank()) {
                put("authToken", authToken)
            }
            put("createdAt", System.currentTimeMillis())
            put("retryCount", 0)
        }
        items.put(entry)
        saveRawArray(items)
        return key
    }

    @Synchronized
    fun peekAll(): List<QueuedMutation> {
        val items = loadRawArray()
        val result = mutableListOf<QueuedMutation>()
        for (i in 0 until items.length()) {
            val obj = items.optJSONObject(i) ?: continue
            result.add(
                QueuedMutation(
                    idempotencyKey = obj.optString("idempotencyKey"),
                    endpoint = obj.optString("endpoint"),
                    method = obj.optString("method", "POST"),
                    payloadJson = obj.optString("payloadJson", "{}"),
                    authToken = obj.optString("authToken").takeIf { it.isNotBlank() },
                    createdAt = obj.optLong("createdAt", 0L),
                    retryCount = obj.optInt("retryCount", 0)
                )
            )
        }
        return result
    }

    @Synchronized
    fun size(): Int = loadRawArray().length()

    @Synchronized
    fun toJsonString(): String = loadRawArray().toString()

    @Synchronized
    fun remove(idempotencyKey: String) {
        val items = loadRawArray()
        val filtered = JSONArray()
        for (i in 0 until items.length()) {
            val obj = items.optJSONObject(i) ?: continue
            if (obj.optString("idempotencyKey") != idempotencyKey) {
                filtered.put(obj)
            }
        }
        saveRawArray(filtered)
    }

    /**
     * Replays all queued mutations sequentially to core-engine.
     * Must be invoked off the main thread.
     */
    fun replayAll(baseUrl: String): ReplaySummary {
        val snapshot = peekAll()
        if (snapshot.isEmpty()) {
            return ReplaySummary(attempted = 0, succeeded = 0, failed = 0, remaining = 0)
        }

        val normalizedBase = baseUrl.trimEnd('/')
        var succeeded = 0
        var failed = 0

        for (mutation in snapshot) {
            val targetUrl = if (mutation.endpoint.startsWith("http://") || mutation.endpoint.startsWith("https://")) {
                mutation.endpoint
            } else {
                "$normalizedBase/${mutation.endpoint.trimStart('/')}"
            }

            val committed = dispatchSingle(targetUrl, mutation)
            if (committed) {
                remove(mutation.idempotencyKey)
                succeeded++
            } else {
                incrementRetryCount(mutation.idempotencyKey)
                failed++
            }
        }

        return ReplaySummary(
            attempted = snapshot.size,
            succeeded = succeeded,
            failed = failed,
            remaining = size()
        )
    }

    private fun dispatchSingle(targetUrl: String, mutation: QueuedMutation): Boolean {
        var connection: HttpURLConnection? = null
        return try {
            val url = URL(targetUrl)
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = mutation.method
                connectTimeout = 10_000
                readTimeout = 15_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Idempotency-Key", mutation.idempotencyKey)
                if (!mutation.authToken.isNullOrBlank()) {
                    setRequestProperty("Authorization", "Bearer ${mutation.authToken}")
                }
            }

            OutputStreamWriter(connection.outputStream, Charsets.UTF_8).use { writer ->
                writer.write(mutation.payloadJson)
                writer.flush()
            }

            val code = connection.responseCode
            // 2xx = committed or deduplicated; 409 = already committed idempotently
            code in 200..299 || code == 409
        } catch (_: Exception) {
            false
        } finally {
            connection?.disconnect()
        }
    }

    @Synchronized
    private fun incrementRetryCount(idempotencyKey: String) {
        val items = loadRawArray()
        for (i in 0 until items.length()) {
            val obj = items.optJSONObject(i) ?: continue
            if (obj.optString("idempotencyKey") == idempotencyKey) {
                obj.put("retryCount", obj.optInt("retryCount", 0) + 1)
                break
            }
        }
        saveRawArray(items)
    }

    private fun loadRawArray(): JSONArray {
        val raw = prefs.getString(KEY_QUEUE, "[]") ?: "[]"
        return try {
            JSONArray(raw)
        } catch (_: Exception) {
            JSONArray()
        }
    }

    private fun saveRawArray(array: JSONArray) {
        prefs.edit().putString(KEY_QUEUE, array.toString()).apply()
    }

    companion object {
        private const val PREFS_NAME = "dukaanmitra_offline_queue"
        private const val KEY_QUEUE = "pending_mutations_v1"
    }
}
