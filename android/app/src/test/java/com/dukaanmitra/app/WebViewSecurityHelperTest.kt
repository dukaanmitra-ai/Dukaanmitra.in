package com.dukaanmitra.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebViewSecurityHelperTest {

    private val prodTarget = "https://dukaanmitra.in/"
    private val stagingTarget = "https://staging.dukaanmitra.in/"

    @Test
    fun isTrustedOrigin_acceptsMatchingHttpsOrigin() {
        assertTrue(WebViewSecurityHelper.isTrustedOrigin("https://dukaanmitra.in", prodTarget))
        assertTrue(WebViewSecurityHelper.isTrustedOrigin("https://dukaanmitra.in/", prodTarget))
        assertTrue(WebViewSecurityHelper.isTrustedOrigin("HTTPS://DUKAANMITRA.IN:443", prodTarget))
        assertTrue(WebViewSecurityHelper.isTrustedOrigin("https://staging.dukaanmitra.in/", stagingTarget))
    }

    @Test
    fun isTrustedOrigin_rejectsUntrustedOrNonHttpsOrigins() {
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("http://dukaanmitra.in/", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("https://evil.example.com/", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("https://dukaanmitra.in.evil.com/", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("https://sub.dukaanmitra.in/", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("https://dukaanmitra.in:8443/", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("https://dukaanmitra.in/", stagingTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin(null, prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("", prodTarget))
        assertFalse(WebViewSecurityHelper.isTrustedOrigin("not a valid uri", prodTarget))
    }

    @Test
    fun resolveGrantableResources_handlesPartialAndFullGrants() {
        val requested = arrayOf(
            WebViewSecurityHelper.RESOURCE_VIDEO_CAPTURE,
            WebViewSecurityHelper.RESOURCE_AUDIO_CAPTURE
        )

        val cameraOnly = WebViewSecurityHelper.resolveGrantableResources(
            requested,
            mapOf(
                WebViewSecurityHelper.PERMISSION_CAMERA to true,
                WebViewSecurityHelper.PERMISSION_RECORD_AUDIO to false
            )
        )
        assertArrayEquals(arrayOf(WebViewSecurityHelper.RESOURCE_VIDEO_CAPTURE), cameraOnly)

        val audioOnly = WebViewSecurityHelper.resolveGrantableResources(
            requested,
            mapOf(
                WebViewSecurityHelper.PERMISSION_CAMERA to false,
                WebViewSecurityHelper.PERMISSION_RECORD_AUDIO to true
            )
        )
        assertArrayEquals(arrayOf(WebViewSecurityHelper.RESOURCE_AUDIO_CAPTURE), audioOnly)

        val bothGranted = WebViewSecurityHelper.resolveGrantableResources(
            requested,
            mapOf(
                WebViewSecurityHelper.PERMISSION_CAMERA to true,
                WebViewSecurityHelper.PERMISSION_RECORD_AUDIO to true
            )
        )
        assertArrayEquals(requested, bothGranted)

        val noneGranted = WebViewSecurityHelper.resolveGrantableResources(
            requested,
            mapOf(
                WebViewSecurityHelper.PERMISSION_CAMERA to false,
                WebViewSecurityHelper.PERMISSION_RECORD_AUDIO to false
            )
        )
        assertEquals(0, noneGranted.size)
    }

    @Test
    fun resolveGrantableResources_ignoresUnknownResources() {
        val requested = arrayOf(
            WebViewSecurityHelper.RESOURCE_VIDEO_CAPTURE,
            "android.webkit.resource.PROTECTED_MEDIA_ID"
        )
        val granted = WebViewSecurityHelper.resolveGrantableResources(
            requested,
            mapOf(WebViewSecurityHelper.PERMISSION_CAMERA to true)
        )
        assertArrayEquals(arrayOf(WebViewSecurityHelper.RESOURCE_VIDEO_CAPTURE), granted)
    }

    @Test
    fun requiredAndroidPermissions_requestsOnlyMissingPermissions() {
        val requested = arrayOf(
            WebViewSecurityHelper.RESOURCE_VIDEO_CAPTURE,
            WebViewSecurityHelper.RESOURCE_AUDIO_CAPTURE
        )
        val needed = WebViewSecurityHelper.requiredAndroidPermissions(requested) { perm ->
            perm == WebViewSecurityHelper.PERMISSION_CAMERA
        }
        assertEquals(listOf(WebViewSecurityHelper.PERMISSION_RECORD_AUDIO), needed)
    }

    @Test
    fun shouldOpenExternalUri_keepsTargetHostAndFileInternal() {
        assertFalse(WebViewSecurityHelper.shouldOpenExternalUri("https://dukaanmitra.in/orders", prodTarget))
        assertFalse(WebViewSecurityHelper.shouldOpenExternalUri("https://www.dukaanmitra.in/billing", prodTarget))
        assertFalse(WebViewSecurityHelper.shouldOpenExternalUri("https://staging.dukaanmitra.in/orders", stagingTarget))
        assertFalse(WebViewSecurityHelper.shouldOpenExternalUri("file:///android_asset/offline.html", prodTarget))
        assertFalse(WebViewSecurityHelper.shouldOpenExternalUri("https://example.com/docs", prodTarget))
    }

    @Test
    fun shouldOpenExternalUri_routesExternalSchemesAndDownloadLinks() {
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("whatsapp://send?text=hello", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("upi://pay?pa=shop@upi&pn=My Shop", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("tel:+919876543210", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("mailto:support@dukaanmitra.in", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("https://wa.me/919876543210", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("https://api.whatsapp.com/send?phone=919876543210", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("https://github.com/dukaanmitra-ai/Dukaanmitra.in/releases/latest", prodTarget))
        assertTrue(WebViewSecurityHelper.shouldOpenExternalUri("https://cdn.example.com/dukaanmitra.apk", prodTarget))
    }
}
