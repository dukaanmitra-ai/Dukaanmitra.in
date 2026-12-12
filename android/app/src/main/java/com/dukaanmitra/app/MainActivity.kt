package com.dukaanmitra.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var swipeRefresh: SwipeRefreshLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var nativeBridge: NativeBridge
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback?.onReceiveValue(uris)
    }

    private val runtimePermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val pending = pendingWebPermissionRequest
        pendingWebPermissionRequest = null
        if (pending != null) {
            if (grants.values.any { it }) {
                pending.grant(pending.resources)
            } else {
                pending.deny()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        swipeRefresh = findViewById(R.id.swipeRefresh)
        progressBar = findViewById(R.id.progressBar)
        webView = findViewById(R.id.webView)

        swipeRefresh.setColorSchemeColors(ContextCompat.getColor(this, R.color.brand_primary))
        swipeRefresh.setOnRefreshListener {
            webView.reload()
        }

        configureWebView()
        registerBackNavigation()
        ApprovalNotificationManager.ensureChannel(this)
        requestNotificationPermissionIfNeeded()

        val deepLinkProposalId = extractApprovalIdFromIntent(intent)
        if (deepLinkProposalId != null) {
            nativeBridge.pendingApprovalId = deepLinkProposalId
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            val initialUrl = if (deepLinkProposalId != null) {
                "${BuildConfig.TARGET_URL.trimEnd('/')}/approvals/${Uri.encode(deepLinkProposalId)}"
            } else {
                BuildConfig.TARGET_URL
            }
            webView.loadUrl(initialUrl)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val proposalId = extractApprovalIdFromIntent(intent) ?: return
        nativeBridge.dispatchDeepLinkToWeb(proposalId)
    }

    private fun extractApprovalIdFromIntent(intent: Intent?): String? {
        val fromExtra = intent?.getStringExtra(ApprovalNotificationManager.EXTRA_APPROVAL_ID)
        if (!fromExtra.isNullOrBlank()) return fromExtra
        val uri = intent?.data ?: return null
        if (uri.scheme == "dukaanmitra" && uri.host == "approvals") {
            return uri.lastPathSegment
        }
        if ((uri.scheme == "https" || uri.scheme == "http") && uri.pathSegments.firstOrNull() == "approvals") {
            return uri.pathSegments.getOrNull(1)
        }
        return null
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                runtimePermissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
            }
        }
    }

    private fun handoffApprovalToWebView(proposalId: String) {
        val escaped = proposalId.replace("'", "\\'")
        val js = "window.dispatchEvent(new CustomEvent('dukaanmitra:open-approval', { detail: { proposalId: '$escaped' } }));"
        runOnUiThread {
            webView.evaluateJavascript(js, null)
            val targetUrl = "${BuildConfig.TARGET_URL.trimEnd('/')}/approvals/${Uri.encode(proposalId)}"
            if (webView.url != targetUrl) {
                webView.loadUrl(targetUrl)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            userAgentString = "DukaanMitra-Native-Android/1.0 (${userAgentString})"
        }

        nativeBridge = NativeBridge(this) { proposalId ->
            handoffApprovalToWebView(proposalId)
        }
        webView.addJavascriptInterface(nativeBridge, "DukaanMitraNative")

        webView.setOnScrollChangeListener { _, _, scrollY, _, _ ->
            swipeRefresh.isEnabled = scrollY == 0
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val url = request?.url?.toString() ?: return false
                return handleExternalUri(url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                swipeRefresh.isRefreshing = false
                progressBar.visibility = View.GONE
                val pendingId = nativeBridge.pendingApprovalId
                if (!pendingId.isNullOrBlank()) {
                    val escaped = pendingId.replace("'", "\\'")
                    view?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('dukaanmitra:open-approval', { detail: { proposalId: '$escaped' } }));",
                        null
                    )
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    swipeRefresh.isRefreshing = false
                    progressBar.visibility = View.GONE
                    view?.loadUrl("file:///android_asset/offline.html")
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress < 100) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val needed = mutableListOf<String>()
                if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                ) {
                    needed.add(Manifest.permission.CAMERA)
                }
                if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                ) {
                    needed.add(Manifest.permission.RECORD_AUDIO)
                }

                if (needed.isEmpty()) {
                    runOnUiThread { request.grant(request.resources) }
                } else {
                    pendingWebPermissionRequest = request
                    runtimePermissionLauncher.launch(needed.toTypedArray())
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }
    }

    private fun handleExternalUri(url: String): Boolean {
        val uri = Uri.parse(url)
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: ""

        val isInternalWeb = (scheme == "https" || scheme == "http") &&
            (host == "dukaanmitra.in" || host == "www.dukaanmitra.in")

        if (isInternalWeb || scheme == "file") {
            return false
        }

        val shouldOpenExternal =
            scheme in setOf("whatsapp", "upi", "tez", "phonepe", "paytmmp", "tel", "mailto", "geo") ||
                host.contains("wa.me") ||
                host.contains("whatsapp.com") ||
                url.contains("/releases/") ||
                url.endsWith(".apk", ignoreCase = true)

        if (!shouldOpenExternal) {
            return false
        }

        return try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
            true
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, getString(R.string.external_app_missing), Toast.LENGTH_SHORT).show()
            true
        }
    }

    private fun registerBackNavigation() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        )
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }
}
