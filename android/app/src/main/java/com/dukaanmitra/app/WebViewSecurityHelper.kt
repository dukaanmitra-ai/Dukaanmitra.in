package com.dukaanmitra.app

import java.net.URI
import java.net.URISyntaxException

/**
 * Pure Kotlin helpers for WebView origin validation, runtime permission scoping,
 * and external URI routing. Kept free of Android framework classes so it can be
 * exercised directly by JVM unit tests.
 */
object WebViewSecurityHelper {

    const val RESOURCE_VIDEO_CAPTURE = "android.webkit.resource.VIDEO_CAPTURE"
    const val RESOURCE_AUDIO_CAPTURE = "android.webkit.resource.AUDIO_CAPTURE"

    const val PERMISSION_CAMERA = "android.permission.CAMERA"
    const val PERMISSION_RECORD_AUDIO = "android.permission.RECORD_AUDIO"

    private val EXTERNAL_SCHEMES = setOf(
        "whatsapp",
        "upi",
        "tez",
        "phonepe",
        "paytmmp",
        "tel",
        "mailto",
        "geo"
    )

    private val SCHEME_PREFIX_REGEX = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):")

    /**
     * Validates that [originUrl] uses the HTTPS scheme and matches the host and
     * effective port of [targetUrl].
     */
    fun isTrustedOrigin(originUrl: String?, targetUrl: String): Boolean {
        if (originUrl.isNullOrBlank()) return false

        val originUri = parseUriOrNull(originUrl) ?: return false
        val targetUri = parseUriOrNull(targetUrl) ?: return false

        val originScheme = originUri.scheme?.lowercase() ?: return false
        val targetScheme = targetUri.scheme?.lowercase() ?: return false
        if (originScheme != "https" || targetScheme != "https") {
            return false
        }

        val originHost = originUri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return false
        val targetHost = targetUri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return false
        if (originHost != targetHost) {
            return false
        }

        return effectiveHttpsPort(originUri.port) == effectiveHttpsPort(targetUri.port)
    }

    /**
     * Returns the list of Android runtime permissions that still need to be requested
     * for [requestedResources].
     */
    fun requiredAndroidPermissions(
        requestedResources: Array<String>,
        hasPermission: (String) -> Boolean
    ): List<String> {
        val needed = mutableListOf<String>()
        if (requestedResources.contains(RESOURCE_VIDEO_CAPTURE) && !hasPermission(PERMISSION_CAMERA)) {
            needed.add(PERMISSION_CAMERA)
        }
        if (requestedResources.contains(RESOURCE_AUDIO_CAPTURE) && !hasPermission(PERMISSION_RECORD_AUDIO)) {
            needed.add(PERMISSION_RECORD_AUDIO)
        }
        return needed
    }

    /**
     * Filters [requestedResources] down to only the supported WebView resources
     * whose corresponding Android runtime permission is granted.
     */
    fun resolveGrantableResources(
        requestedResources: Array<String>,
        grantedPermissions: Map<String, Boolean>
    ): Array<String> {
        val grantable = mutableListOf<String>()
        for (resource in requestedResources) {
            when (resource) {
                RESOURCE_VIDEO_CAPTURE -> {
                    if (grantedPermissions[PERMISSION_CAMERA] == true) {
                        grantable.add(resource)
                    }
                }
                RESOURCE_AUDIO_CAPTURE -> {
                    if (grantedPermissions[PERMISSION_RECORD_AUDIO] == true) {
                        grantable.add(resource)
                    }
                }
            }
        }
        return grantable.toTypedArray()
    }

    /**
     * Determines whether [url] should be handed off to an external Android Activity
     * rather than loaded inside the WebView.
     *
     * Internal navigation is allowed for the host parsed from [targetUrl] (plus its
     * `www.` counterpart when [targetUrl] uses a bare domain) and `file://` URLs.
     */
    fun shouldOpenExternalUri(url: String, targetUrl: String): Boolean {
        val scheme = extractScheme(url) ?: return false
        val host = extractHost(url) ?: ""
        val targetHost = parseUriOrNull(targetUrl)?.host?.lowercase()?.takeIf { it.isNotBlank() }

        val isInternalHost = targetHost != null && (
            host == targetHost ||
                (!targetHost.startsWith("www.") && host == "www.$targetHost")
            )
        val isInternalWeb = (scheme == "https" || scheme == "http") && isInternalHost

        if (isInternalWeb || scheme == "file") {
            return false
        }

        val isWhatsAppHost = host == "wa.me" ||
            host.endsWith(".wa.me") ||
            host == "whatsapp.com" ||
            host.endsWith(".whatsapp.com")

        return scheme in EXTERNAL_SCHEMES ||
            isWhatsAppHost ||
            url.contains("/releases/") ||
            url.endsWith(".apk", ignoreCase = true)
    }

    private fun parseUriOrNull(value: String): URI? {
        return try {
            URI(value.trim())
        } catch (_: URISyntaxException) {
            null
        }
    }

    private fun extractScheme(url: String): String? {
        val trimmed = url.trim()
        parseUriOrNull(trimmed)?.scheme?.lowercase()?.let { return it }
        return SCHEME_PREFIX_REGEX.find(trimmed)?.groupValues?.getOrNull(1)?.lowercase()
    }

    private fun extractHost(url: String): String? {
        val trimmed = url.trim()
        parseUriOrNull(trimmed)?.host?.lowercase()?.takeIf { it.isNotBlank() }?.let { return it }
        val afterScheme = trimmed.substringAfter("://", missingDelimiterValue = "")
        if (afterScheme.isEmpty()) return null
        val authority = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
        val hostPort = authority.substringAfterLast('@')
        val host = hostPort.substringBefore(':').lowercase()
        return host.takeIf { it.isNotBlank() }
    }

    private fun effectiveHttpsPort(port: Int): Int = if (port == -1) 443 else port
}
