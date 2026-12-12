package com.dukaanmitra.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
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
import androidx.webkit.WebViewAssetLoader
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var swipeRefresh: SwipeRefreshLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var offlineQueue: OfflineMutationQueue
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private val syncExecutor = Executors.newSingleThreadExecutor()
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null

    private val assetLoader: WebViewAssetLoader by lazy {
        WebViewAssetLoader.Builder()
            .setDomain(WebViewSecurityPolicy.ASSET_LOADER_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
    }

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
            if (!WebViewSecurityPolicy.isTrustedMediaOrigin(pending.origin?.toString())) {
                pending.deny()
                return@registerForActivityResult
            }
            val cameraGranted = grants[Manifest.permission.CAMERA]
                ?: (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
            val audioGranted = grants[Manifest.permission.RECORD_AUDIO]
                ?: (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)

            val grantedResources = WebViewSecurityPolicy.filterGrantedResources(
                requestedResources = pending.resources.toList(),
                cameraGranted = cameraGranted,
                audioGranted = audioGranted
            )
            if (grantedResources.isNotEmpty()) {
                pending.grant(grantedResources.toTypedArray())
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
        offlineQueue = OfflineMutationQueue(applicationContext)

        swipeRefresh.setColorSchemeColors(ContextCompat.getColor(this, R.color.brand_primary))
        swipeRefresh.setOnRefreshListener {
            triggerOfflineQueueSync()
            webView.reload()
        }

        configureWebView()
        registerBackNavigation()
        registerNetworkReconnectMonitor()

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(BuildConfig.TARGET_URL)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            useWideViewPort = true
            loadWithOverviewMode = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "DukaanMitra-Native-Android/1.0 (${userAgentString})"
        }

        webView.addJavascriptInterface(DukaanMitraOfflineBridge(), "DukaanMitraOffline")

        webView.setOnScrollChangeListener { _, _, scrollY, _, _ ->
            swipeRefresh.isEnabled = scrollY == 0
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url ?: return null
                return assetLoader.shouldInterceptRequest(uri)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val url = request?.url?.toString() ?: return true
                return handleExternalUri(url)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                swipeRefresh.isRefreshing = false
                progressBar.visibility = View.GONE
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    swipeRefresh.isRefreshing = false
                    progressBar.visibility = View.GONE
                    view?.loadUrl(WebViewSecurityPolicy.OFFLINE_PAGE_URL)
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
                if (!WebViewSecurityPolicy.isTrustedMediaOrigin(request.origin?.toString())) {
                    runOnUiThread { request.deny() }
                    return
                }

                val requestedResources = request.resources.toList()
                val supportedResources = WebViewSecurityPolicy.supportedMediaResources(requestedResources)
                if (supportedResources.isEmpty()) {
                    runOnUiThread { request.deny() }
                    return
                }

                val cameraGranted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                val audioGranted = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED

                val needed = WebViewSecurityPolicy.requiredRuntimePermissions(
                    requestedResources = supportedResources,
                    cameraGranted = cameraGranted,
                    audioGranted = audioGranted
                )

                if (needed.isEmpty()) {
                    val grantable = WebViewSecurityPolicy.filterGrantedResources(
                        requestedResources = supportedResources,
                        cameraGranted = cameraGranted,
                        audioGranted = audioGranted
                    )
                    runOnUiThread {
                        if (grantable.isNotEmpty()) {
                            request.grant(grantable.toTypedArray())
                        } else {
                            request.deny()
                        }
                    }
                } else {
                    pendingWebPermissionRequest?.let { stale ->
                        runOnUiThread { stale.deny() }
                    }
                    pendingWebPermissionRequest = request
                    runtimePermissionLauncher.launch(needed.toTypedArray())
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                if (request != null && pendingWebPermissionRequest == request) {
                    pendingWebPermissionRequest = null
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
        return when (WebViewSecurityPolicy.classifyNavigationUrl(url)) {
            UrlNavigationDecision.ALLOW_IN_WEBVIEW -> false
            UrlNavigationDecision.BLOCK -> true
            UrlNavigationDecision.OPEN_EXTERNAL -> {
                val uri = Uri.parse(url)
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                    true
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(this, getString(R.string.external_app_missing), Toast.LENGTH_SHORT).show()
                    true
                }
            }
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

    private inner class DukaanMitraOfflineBridge {
        @JavascriptInterface
        fun enqueueMutation(
            endpoint: String,
            payloadJson: String,
            idempotencyKey: String?,
            authToken: String?
        ): String {
            val key = offlineQueue.enqueue(
                endpoint = endpoint,
                payloadJson = payloadJson,
                idempotencyKey = idempotencyKey,
                authToken = authToken
            )
            if (isNetworkAvailable()) {
                triggerOfflineQueueSync()
            }
            return key
        }

        @JavascriptInterface
        fun getPendingCount(): Int = offlineQueue.size()

        @JavascriptInterface
        fun getPendingMutationsJson(): String = offlineQueue.toJsonString()

        @JavascriptInterface
        fun triggerSync() {
            triggerOfflineQueueSync()
        }
    }

    private fun isNetworkAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun registerNetworkReconnectMonitor() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        connectivityManager = cm
        val request = NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .build()
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                triggerOfflineQueueSync()
            }
        }
        networkCallback = callback
        cm.registerNetworkCallback(request, callback)
    }

    private fun triggerOfflineQueueSync() {
        if (offlineQueue.size() == 0) return
        syncExecutor.execute {
            val summary = offlineQueue.replayAll(BuildConfig.TARGET_URL)
            runOnUiThread {
                if (summary.succeeded > 0) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('dukaanmitra:offline-synced', { detail: { succeeded: ${summary.succeeded}, remaining: ${summary.remaining} } }));",
                        null
                    )
                    if (webView.url == WebViewSecurityPolicy.OFFLINE_PAGE_URL || webView.url == "file:///android_asset/offline.html") {
                        webView.loadUrl(BuildConfig.TARGET_URL)
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        networkCallback?.let { cb ->
            try {
                connectivityManager?.unregisterNetworkCallback(cb)
            } catch (_: Exception) {
            }
        }
        syncExecutor.shutdownNow()
        super.onDestroy()
    }
}
